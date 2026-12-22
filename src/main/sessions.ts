import {
  BrowserWindow,
  dialog,
  session,
  type Session,
  type WebContents,
  type WebPreferences
} from 'electron'
import { join } from 'node:path'
import {
  DEFAULT_ACCEPT_LANGUAGE,
  buildBrowserUserAgent,
  createSessionHeaderApplier
} from '@shared/browser-identity'

const hardened = new Set<string>()

const SAFE_PERMISSIONS = new Set([
  'clipboard-sanitized-write',
  'notifications',
  'fullscreen',
  'pointerLock'
])

const PROMPT_PERMISSIONS = new Set([
  'media',
  'audioCapture',
  'videoCapture',
  'clipboard-read'
])

const PERMISSION_LABELS: Record<string, string> = {
  media: 'camera and microphone',
  audioCapture: 'microphone',
  videoCapture: 'camera',
  'clipboard-read': 'clipboard'
}

function trustedPermissionOrigin(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'https:') return parsed.origin
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]' ||
        parsed.hostname === '::1')
    ) {
      return parsed.origin
    }
    return null
  } catch {
    return null
  }
}

function topLevelOrigin(contents: WebContents | null | undefined): string | null {
  if (!contents || contents.isDestroyed()) return null
  return trustedPermissionOrigin(contents.getURL())
}

/**
 * A genuine desktop Chrome UA matching the bundled Chromium version. Embedded
 * sign-in pages (notably Google) reject UAs containing `Electron`, and some
 * reject the raw Electron fallback even after token stripping.
 */
export function browserUserAgent(): string {
  return buildBrowserUserAgent(process.platform, process.versions['chrome'])
}

export function browserCompatPreloadPath(): string {
  return join(__dirname, '../preload/browser-compat.js')
}

export function browserWebPreferences(partition: string): WebPreferences {
  return {
    partition,
    preload: browserCompatPreloadPath(),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: true,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: true,
    backgroundThrottling: true
  }
}

export function partitionFor(workspaceId: string, isolated: readonly string[]): string {
  return isolated.includes(workspaceId)
    ? `persist:antigravity-ws-${workspaceId.replace(/[^a-z0-9-]/gi, '')}`
    : 'persist:antigravity-main'
}

/** Shared persistent session by default; per-workspace partitions are opt-in. */
export function workspaceSession(partition: string): Session {
  const ses = session.fromPartition(partition)
  if (!hardened.has(partition)) {
    hardened.add(partition)
    const identity = {
      platform: process.platform,
      arch: process.arch,
      chromeVersion: process.versions['chrome']
    }
    const applyHeaders = createSessionHeaderApplier(identity)
    const decisions = new Map<string, boolean>()
    const pendingPrompts = new Map<string, Promise<boolean>>()

    ses.setUserAgent(browserUserAgent(), DEFAULT_ACCEPT_LANGUAGE)
    ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      callback({
        requestHeaders: applyHeaders(details.requestHeaders, details.url)
      })
    })

    ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      if (SAFE_PERMISSIONS.has(permission)) return true
      if (!PROMPT_PERMISSIONS.has(permission)) return false
      const reqOrigin = trustedPermissionOrigin(requestingOrigin || webContents?.getURL())
      if (!reqOrigin) return false
      const topOrigin = topLevelOrigin(webContents)
      if (topOrigin && topOrigin !== reqOrigin) return false
      return decisions.get(`${reqOrigin}|${permission}`) === true
    })

    ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
      if (SAFE_PERMISSIONS.has(permission)) {
        callback(true)
        return
      }
      if (!PROMPT_PERMISSIONS.has(permission)) {
        callback(false)
        return
      }
      const reqUrl = details?.requestingUrl || webContents.getURL()
      const reqOrigin = trustedPermissionOrigin(reqUrl)
      const topOrigin = topLevelOrigin(webContents)
      if (!reqOrigin || !topOrigin || reqOrigin !== topOrigin) {
        callback(false)
        return
      }

      const key = `${topOrigin}|${permission}`
      const cached = decisions.get(key)
      if (cached !== undefined) {
        callback(cached)
        return
      }

      let promptPromise = pendingPrompts.get(key)
      if (!promptPromise) {
        const label = PERMISSION_LABELS[permission] ?? permission
        const parent =
          BrowserWindow.fromWebContents(webContents) ??
          BrowserWindow.getFocusedWindow() ??
          BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())
        const messageOptions = {
          type: 'question' as const,
          buttons: ['Deny', 'Allow'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          title: 'Permission request',
          message: `${topOrigin} wants to access your ${label}.`,
          detail: 'This choice will be remembered for this session.'
        }
        promptPromise = (parent
          ? dialog.showMessageBox(parent, messageOptions)
          : dialog.showMessageBox(messageOptions)
        )
          .then((result) => {
            const allowed = result.response === 1
            decisions.set(key, allowed)
            return allowed
          })
          .catch(() => false)
          .finally(() => {
            pendingPrompts.delete(key)
          })
        pendingPrompts.set(key, promptPromise)
      }

      void promptPromise.then(callback, () => callback(false))
    })

    ses.setSpellCheckerEnabled(true)
    ses.on('will-download', (_event, item) => {
      item.once('done', (_doneEvent, state) => {
        if (state === 'completed') {
          console.info('[download] completed', item.getFilename())
        }
      })
    })
  }
  return ses
}

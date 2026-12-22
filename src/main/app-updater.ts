import type { PulseEvent, UpdateStatus } from '@shared/ipc'
import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater'

/**
 * Shared GitHub feed. Keeping this explicit means dev and packaged builds use
 * the same update source instead of relying on electron-builder's injected
 * `app-update.yml`.
 */
export const UPDATE_FEED = {
  provider: 'github' as const,
  owner: 'IceCool30',
  repo: 'Antigravity-Pulse-Desktop'
}

/* ── Pure helpers ──────────────────────────────────────────────────────────────
 * These are exported for unit tests and deliberately import no Electron
 * runtime. The electron-updater module is only loaded lazily (see below), so
 * importing this file in Vitest is safe.
 * ────────────────────────────────────────────────────────────────────────────── */

export function parseVersionParts(version: string): number[] {
  return version
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0))
}

interface ParsedSemver {
  core: number[]
  prerelease: string[]
}

function parseSemver(version: string): ParsedSemver {
  const withoutPrefix = version.trim().replace(/^v/i, '')
  const withoutBuild = withoutPrefix.split('+')[0] ?? ''
  const dashIndex = withoutBuild.indexOf('-')
  const coreStr = dashIndex >= 0 ? withoutBuild.slice(0, dashIndex) : withoutBuild
  const preStr = dashIndex >= 0 ? withoutBuild.slice(dashIndex + 1) : ''

  const core = coreStr
    .split('.')
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0))
  const prerelease = preStr ? preStr.split('.').filter((part) => part.length > 0) : []
  return { core, prerelease }
}

/**
 * SemVer 2.0.0 comparison returning -1, 0, or 1.
 * Handles pre-release precedence: `1.0.5-beta.1 < 1.0.5` and `1.0.5-beta.2 > 1.0.5-beta.1`.
 */
export function compareSemver(left: string, right: string): -1 | 0 | 1 {
  const a = parseSemver(left)
  const b = parseSemver(right)
  const coreLength = Math.max(a.core.length, b.core.length)
  for (let index = 0; index < coreLength; index += 1) {
    const x = a.core[index] ?? 0
    const y = b.core[index] ?? 0
    if (x > y) return 1
    if (x < y) return -1
  }

  const aPre = a.prerelease
  const bPre = b.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1

  const preLength = Math.max(aPre.length, bPre.length)
  for (let index = 0; index < preLength; index += 1) {
    const x = aPre[index]
    const y = bPre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const diff = Number.parseInt(x, 10) - Number.parseInt(y, 10)
      if (diff !== 0) return diff > 0 ? 1 : -1
      continue
    }
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1
    return x > y ? 1 : -1
  }
  return 0
}

/** SemVer comparison returning true when `latest` is strictly newer than `current`. */
export function isNewerVersion(latest: string, current: string): boolean {
  return compareSemver(latest, current) > 0
}

/** electron-updater allows string, array, or null release notes. */
export function normalizeReleaseNotes(notes: unknown): string | undefined {
  if (typeof notes === 'string') {
    const trimmed = notes.trim()
    return trimmed ? trimmed : undefined
  }
  if (Array.isArray(notes)) {
    const lines = notes
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim()
        if (typeof entry === 'object' && entry !== null && 'note' in entry) {
          const note = (entry as { note?: unknown }).note
          return typeof note === 'string' ? note.trim() : ''
        }
        return ''
      })
      .filter((line) => line.trim().length > 0)
    return lines.length ? lines.join('\n') : undefined
  }
  return undefined
}

/** Coerce any reported progress value into a 0–100 integer. */
export function clampProgress(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

/** Turn raw updater exceptions into short, non-secret user-facing messages. */
export function friendlyUpdateError(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  if (!raw.trim()) return 'The update could not be completed. Please try again.'
  const text = raw.toLowerCase()
  if (
    text.includes('no update') ||
    text.includes('not found') ||
    text.includes('404') ||
    text.includes('no published')
  ) {
    return 'No published update was found yet.'
  }
  if (
    text.includes('enotfound') ||
    text.includes('econn') ||
    text.includes('network') ||
    text.includes('timeout') ||
    text.includes('offline') ||
    text.includes('failed to fetch') ||
    text.includes('getaddrinfo')
  ) {
    return 'Could not reach the update server. Check your connection and try again.'
  }
  if (
    text.includes('sha512') ||
    text.includes('hash') ||
    text.includes('signature') ||
    text.includes('verification') ||
    text.includes('integrity')
  ) {
    return 'The update file could not be verified. Please try again later.'
  }
  // Never forward absolute paths or token-bearing URLs to the renderer.
  const safe = raw.replace(/(?:[A-Za-z]:)?[\\/][^\s"']+/g, '').trim()
  return (safe || 'The update could not be completed.').slice(0, 240)
}

export type UpdaterEventName =
  | 'checking-for-update'
  | 'update-available'
  | 'update-not-available'
  | 'download-progress'
  | 'update-downloaded'
  | 'error'

export interface UpdateEventContext {
  version?: string
  releaseNotes?: unknown
  url?: string
  message?: unknown
  progress?: unknown
  checkedAt?: number
}

/** Map a single electron-updater event onto the shared UpdateStatus shape. */
export function mapUpdaterEvent(
  event: UpdaterEventName,
  context: UpdateEventContext = {}
): UpdateStatus {
  const withChecked = <T extends UpdateStatus>(status: T): T =>
    context.checkedAt === undefined ? status : { ...status, checkedAt: context.checkedAt }

  switch (event) {
    case 'checking-for-update':
      return withChecked({ state: 'checking' })

    case 'update-available': {
      const notes = normalizeReleaseNotes(context.releaseNotes)
      return withChecked({
        state: 'available',
        ...(context.version ? { latestVersion: context.version } : {}),
        ...(notes ? { releaseNotes: notes } : {}),
        ...(context.url ? { url: context.url } : {})
      })
    }

    case 'update-not-available':
      return withChecked({
        state: 'current',
        ...(context.version ? { latestVersion: context.version } : {}),
        ...(context.url ? { url: context.url } : {})
      })

    case 'download-progress':
      return withChecked({
        state: 'downloading',
        progress: clampProgress(context.progress),
        ...(context.version ? { latestVersion: context.version } : {})
      })

    case 'update-downloaded': {
      const notes = normalizeReleaseNotes(context.releaseNotes)
      return withChecked({
        state: 'downloaded',
        downloaded: true,
        progress: 100,
        ...(context.version ? { latestVersion: context.version } : {}),
        ...(notes ? { releaseNotes: notes } : {})
      })
    }

    case 'error':
      return withChecked({ state: 'error', message: friendlyUpdateError(context.message) })

    default:
      return withChecked({ state: 'idle' })
  }
}

/* ── Runtime wrapper ─────────────────────────────────────────────────────────── */

export interface AppUpdaterHandle {
  getStatus(): UpdateStatus
  check(): Promise<UpdateStatus>
  download(): Promise<void>
  install(): Promise<void>
  dispose(): void
}

export interface AppUpdaterOptions {
  currentVersion: string
  publish: (event: PulseEvent) => void
  isPackaged?: boolean
  onBeforeInstall?: () => void | Promise<void>
}

/** Create the in-app updater. electron-updater is imported only on demand. */
export function createAppUpdater(options: AppUpdaterOptions): AppUpdaterHandle {
  let status: UpdateStatus = { state: 'idle' }
  let instance: AppUpdater | null = null
  let disposed = false
  let downloading = false
  let installing = false

  function setStatus(next: UpdateStatus): void {
    if (disposed) return
    status = next
    options.publish({ type: 'update', payload: next })
  }

  function infoContext(info?: UpdateInfo | null): UpdateEventContext {
    return {
      version: info?.version,
      releaseNotes: info?.releaseNotes,
      checkedAt: Date.now()
    }
  }

  const onChecking = (): void => {
    setStatus(mapUpdaterEvent('checking-for-update', { checkedAt: Date.now() }))
  }
  const onAvailable = (info: UpdateInfo): void => {
    setStatus(mapUpdaterEvent('update-available', infoContext(info)))
  }
  const onNotAvailable = (info: UpdateInfo): void => {
    setStatus(mapUpdaterEvent('update-not-available', infoContext(info)))
  }
  const onProgress = (progress: ProgressInfo): void => {
    setStatus(
      mapUpdaterEvent('download-progress', {
        progress: progress.percent,
        version: status.latestVersion,
        checkedAt: Date.now()
      })
    )
  }
  const onDownloaded = (info: UpdateInfo): void => {
    setStatus(mapUpdaterEvent('update-downloaded', infoContext(info)))
  }
  const onError = (error: Error): void => {
    setStatus(mapUpdaterEvent('error', { message: error?.message, checkedAt: Date.now() }))
  }

  async function resolveIsPackaged(): Promise<boolean> {
    if (typeof options.isPackaged === 'boolean') return options.isPackaged
    try {
      const electron = await import('electron')
      return Boolean(electron.app?.isPackaged)
    } catch {
      return false
    }
  }

  async function ensureInstance(): Promise<AppUpdater | null> {
    if (disposed) return null
    if (instance) return instance
    try {
      const { autoUpdater } = await import('electron-updater')
      if (disposed) return null
      autoUpdater.setFeedURL(UPDATE_FEED)
      autoUpdater.autoDownload = false
      autoUpdater.autoInstallOnAppQuit = false

      autoUpdater.on('checking-for-update', onChecking)
      autoUpdater.on('update-available', onAvailable)
      autoUpdater.on('update-not-available', onNotAvailable)
      autoUpdater.on('download-progress', onProgress)
      autoUpdater.on('update-downloaded', onDownloaded)
      autoUpdater.on('error', onError)

      instance = autoUpdater
      return instance
    } catch {
      // electron-updater is unavailable (e.g. plain browser/dev harness).
      return null
    }
  }

  async function legacyCheck(): Promise<UpdateStatus> {
    try {
      const { checkForUpdates } = await import('./update-checker')
      const result = await checkForUpdates(options.currentVersion)
      setStatus(result)
      return result
    } catch {
      const result: UpdateStatus = {
        state: 'error',
        message: 'Could not check for updates.',
        checkedAt: Date.now()
      }
      setStatus(result)
      return result
    }
  }

  async function check(): Promise<UpdateStatus> {
    if (disposed) return status
    setStatus(mapUpdaterEvent('checking-for-update', { checkedAt: Date.now() }))
    const isPackaged = await resolveIsPackaged()
    const updater = await ensureInstance()
    if (!updater) {
      if (!isPackaged) return legacyCheck()
      const result: UpdateStatus = {
        state: 'error',
        message: 'Automatic updates are unavailable in this build.',
        checkedAt: Date.now()
      }
      setStatus(result)
      return result
    }
    try {
      await updater.checkForUpdates()
      // Events normally settle the status; derive a terminal state if they did not.
      if (status.state === 'checking') {
        const result: UpdateStatus = {
          state: 'current',
          checkedAt: Date.now()
        }
        setStatus(result)
      }
      return status
    } catch (error) {
      // Only dev (unpackaged) builds fall back to the GitHub API checker.
      if (!isPackaged) {
        return legacyCheck().catch(() => {
          const result: UpdateStatus = {
            state: 'error',
            message: friendlyUpdateError(error),
            checkedAt: Date.now()
          }
          setStatus(result)
          return result
        })
      }
      const result: UpdateStatus = {
        state: 'error',
        message: friendlyUpdateError(error),
        checkedAt: Date.now()
      }
      setStatus(result)
      return result
    }
  }

  async function download(): Promise<void> {
    if (disposed || downloading) return
    if (status.state !== 'available' && status.state !== 'error') {
      throw new Error('No update is available to download.')
    }
    const updater = await ensureInstance()
    if (!updater) throw new Error('Automatic updates are unavailable in this build.')
    downloading = true
    setStatus(
      mapUpdaterEvent('download-progress', {
        progress: 0,
        version: status.latestVersion,
        checkedAt: Date.now()
      })
    )
    try {
      await updater.downloadUpdate()
    } catch (error) {
      setStatus(mapUpdaterEvent('error', { message: error, checkedAt: Date.now() }))
      throw error
    } finally {
      downloading = false
    }
  }

  async function install(): Promise<void> {
    if (disposed || installing || !instance || status.state !== 'downloaded') return
    installing = true
    setStatus({ state: 'installing', checkedAt: Date.now() })
    try {
      await options.onBeforeInstall?.()
      instance.quitAndInstall(false, true)
    } catch (error) {
      installing = false
      setStatus(mapUpdaterEvent('error', { message: error, checkedAt: Date.now() }))
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (instance) {
      instance.off('checking-for-update', onChecking)
      instance.off('update-available', onAvailable)
      instance.off('update-not-available', onNotAvailable)
      instance.off('download-progress', onProgress)
      instance.off('update-downloaded', onDownloaded)
      instance.off('error', onError)
    }
    instance = null
  }

  return {
    getStatus: () => status,
    check,
    download,
    install,
    dispose
  }
}

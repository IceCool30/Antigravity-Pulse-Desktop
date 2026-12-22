import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron'
import { isAllowedAuthPopup } from '@shared/validation'
import { browserCompatPreloadPath, browserUserAgent } from './sessions'

export const MAX_AUTH_POPUPS = 4

const activeAuthPopups = new Set<BrowserWindow>()

export function canOpenAuthPopup(): boolean {
  for (const win of [...activeAuthPopups]) {
    if (win.isDestroyed()) activeAuthPopups.delete(win)
  }
  return activeAuthPopups.size < MAX_AUTH_POPUPS
}

export function authPopupOptions(
  partition: string,
  parent: BrowserWindow
): BrowserWindowConstructorOptions {
  return {
    width: 540,
    height: 760,
    minWidth: 420,
    minHeight: 560,
    parent,
    autoHideMenuBar: true,
    backgroundColor: '#0B0E14',
    title: 'Sign in · Antigravity Pulse',
    webPreferences: {
      partition,
      preload: browserCompatPreloadPath(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false
    }
  }
}

export function isAuthPopupUrl(url: string): boolean {
  return isAllowedAuthPopup(url)
}

/**
 * Ensures OAuth popup windows (including nested redirects/popups) inherit the
 * clean Chrome identity, preload, and safe HTTPS-only navigation restrictions.
 */
export function bindAuthPopupWindow(
  child: BrowserWindow,
  partition: string,
  parent: BrowserWindow,
  openExternalLink: (url: string) => void
): void {
  if (!activeAuthPopups.has(child) && !canOpenAuthPopup()) {
    try {
      child.destroy()
    } catch {
      /* already closed */
    }
    return
  }

  activeAuthPopups.add(child)
  child.once('closed', () => {
    activeAuthPopups.delete(child)
  })

  child.setMenuBarVisibility(false)
  child.webContents.userAgent = browserUserAgent()
  child.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl)
      if (parsed.protocol !== 'https:') {
        event.preventDefault()
      }
    } catch {
      event.preventDefault()
    }
  })
  child.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
  child.webContents.setWindowOpenHandler(({ url: nestedUrl }) => {
    if (isAuthPopupUrl(nestedUrl)) {
      if (!canOpenAuthPopup()) return { action: 'deny' }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: authPopupOptions(partition, parent)
      }
    }
    openExternalLink(nestedUrl)
    return { action: 'deny' }
  })
  child.webContents.on('did-create-window', (grandChild) => {
    bindAuthPopupWindow(grandChild, partition, parent, openExternalLink)
  })
}

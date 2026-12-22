import {
  app,
  BrowserWindow,
  clipboard,
  session,
  shell,
  type WebContents
} from 'electron'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  BootstrapInfo,
  BridgeStatus,
  BrowserSnapshot,
  PulseEvent,
  RuntimeSnapshot,
  UpdateStatus
} from '@shared/ipc'
import { isAllowedExternalUrl, normalizePairingUrl } from '@shared/validation'
import { WORKSPACE_ACTIONS, type WorkspaceId } from '@shared/workspaces'
import { createAppUpdater, type AppUpdaterHandle } from './app-updater'
import { PhoneBridge } from './bridge'
import {
  setEventTarget,
  setNativeViewActive,
  setOverlayVisibleForEvents,
  publish,
  toast
} from './events'
import { GoogleAuthBroker } from './google-auth'
import { installIpcRouter } from './ipc-router'
import { setNotificationsEnabled, showNotification } from './notifications'
import { installApplicationMenu, bindShortcuts, type ShortcutOptions } from './shortcuts'
import { SettingsStore } from './settings-store'
import { browserUserAgent } from './sessions'
import {
  destroyZenDock,
  flushZenDock,
  getZenDockWebContents,
  installZenDock,
  setZenDockActive,
  setZenDockOverlayVisible,
  syncZenDockState
} from './zen-dock'
import { destroyNativeToast } from './toast-window'
import { PulseTray } from './tray'
import { WorkspaceHost } from './workspace-host'

/**
 * Remove blink automation markers and use a genuine desktop Chrome fallback
 * before any session/webContents exist so Google and other OAuth providers
 * do not treat embedded views as unverified or automated browsers.
 */
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
app.userAgentFallback = browserUserAgent()

const PROTOCOL = 'antigravity-pulse'

let mainWindow: BrowserWindow | null = null
let settingsStore: SettingsStore
let host: WorkspaceHost | null = null
let bridge: PhoneBridge | null = null
let auth: GoogleAuthBroker | null = null
let tray: PulseTray | null = null
let updater: AppUpdaterHandle | null = null
let quitting = false
let cleanupDone = false
let preFlushed = false
let shellReady = false
let shellReloaded = false
let trayNoticeShown = false
let updateStatus: UpdateStatus = { state: 'idle' }
let updateTimer: NodeJS.Timeout | null = null
let lastRuntime: RuntimeSnapshot | null = null
let lastBridge: BridgeStatus | null = null
let lastBrowser: BrowserSnapshot | null = null
let pendingDeepLink: string | null = null
let shareInfo: { id: WorkspaceId | null; title: string; url: string | null } = {
  id: null,
  title: 'Home',
  url: null
}

function log(phase: string): void {
  console.info(`[pulse] ${phase}`)
}

function buildShellCsp(devMode: boolean): string {
  if (devMode) {
    return (
      "default-src 'self' http://localhost:*; " +
      "script-src 'self' 'unsafe-inline' http://localhost:*; " +
      "style-src 'self' 'unsafe-inline' http://localhost:*; " +
      "img-src 'self' data: http://localhost:* https://*.googleusercontent.com; " +
      "font-src 'self' data: http://localhost:*; " +
      "connect-src 'self' http://localhost:* ws://localhost:* https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://api.github.com; " +
      "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    )
  }
  return (
    "default-src 'self'; " +
    "script-src 'self'; " +
    "style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: https://*.googleusercontent.com; " +
    "font-src 'self' data:; " +
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://api.github.com; " +
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  )
}

function isAllowedShellNavigation(targetUrl: string, devUrl: string | undefined, indexPath: string): boolean {
  try {
    const parsed = new URL(targetUrl)
    if (devUrl) {
      return parsed.origin === new URL(devUrl).origin
    }
    const expected = pathToFileURL(indexPath)
    return parsed.protocol === 'file:' && parsed.pathname === expected.pathname
  } catch {
    return false
  }
}

function emptyRuntime(): RuntimeSnapshot {
  return {
    activeId: null,
    secondaryId: null,
    states: {},
    appMemoryBytes: 0,
    split: false,
    zen: false,
    pinnedCount: 0,
    startedAt: Date.now()
  }
}

function emptyBridgeStatus(): BridgeStatus {
  return {
    enabled: false,
    running: false,
    starting: false,
    port: 3847,
    addresses: [],
    deepLink: null,
    fallbackUrl: null,
    qrDataUrl: null,
    tokenPreview: '',
    fingerprint: '',
    devices: [],
    error: null,
    startedAt: null
  }
}

function emptyBrowserSnapshot(): BrowserSnapshot {
  return { tabs: [], activeId: null, visible: false }
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function toggleWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide()
  else showWindow()
}

function requestQuit(): void {
  quitting = true
  app.quit()
}

function publishWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  publish({
    type: 'window',
    payload: { maximized: mainWindow.isMaximized(), focused: mainWindow.isFocused() }
  })
}

function findDeepLink(argv: readonly string[]): string | null {
  return argv.find((argument) => argument.toLowerCase().startsWith(`${PROTOCOL}://`)) ?? null
}

function handleDeepLink(raw: string | null): void {
  if (!raw) return
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== `${PROTOCOL}:`) return
    if (parsed.hostname !== 'open' && parsed.hostname !== 'pair') return
    const target = parsed.searchParams.get('url')
    if (!target) {
      toast('Pairing link', 'The link did not include a URL.', 'error')
      return
    }
    const normalized = normalizePairingUrl(target)
    if (!normalized.ok) {
      toast('Pairing link', normalized.error, 'error')
      return
    }
    host?.openT3Pairing(normalized.value)
    showWindow()
  } catch {
    toast('Pairing link', 'The link could not be opened.', 'error')
  }
}

function handleWorkspaceAction(id: WorkspaceId): void {
  if (id === 'cloud') {
    host?.activate('cloud')
    publish({ type: 'shell', payload: { action: 'phone' } })
    return
  }
  if (id === 't3') {
    host?.activate('t3')
    publish({ type: 'shell', payload: { action: 't3-pairing' } })
    return
  }
  if (id === 'browser') {
    host?.activate('browser')
    host?.newBrowserTab()
    return
  }
  host?.activate(id)
  const target = WORKSPACE_ACTIONS[id].url
  if (target) host?.navigate(id, target)
}

function handleExternalLink(url: string): void {
  if (!isAllowedExternalUrl(url)) return
  const isMailto = url.trim().toLowerCase().startsWith('mailto:')
  if (!isMailto && settingsStore.get().externalLinkBehavior === 'pulse-browser') {
    showWindow()
    host?.activate('browser')
    host?.newBrowserTab(url)
    return
  }
  void shell.openExternal(url).catch(() => {
    toast('Could not open link', 'No system browser is available.', 'error')
  })
}

/** Every updater event reaches the renderer here, with toasts for key states. */
function onUpdaterEvent(event: PulseEvent): void {
  if (event.type === 'update') updateStatus = event.payload
  publish(event)
  if (event.type !== 'update') return
  if (event.payload.state === 'available') {
    toast(
      'Update available',
      `Version ${event.payload.latestVersion ?? 'new'} is ready to download.`,
      'info'
    )
  } else if (event.payload.state === 'downloaded') {
    toast('Update ready', 'Install and restart to finish the update.', 'success')
  }
}

async function runUpdateCheck(_manual: boolean): Promise<UpdateStatus> {
  if (!updater) {
    updateStatus = { state: 'error', message: 'Updater is not ready.', checkedAt: Date.now() }
    publish({ type: 'update', payload: updateStatus })
    return updateStatus
  }
  const result = await updater.check()
  updateStatus = result
  return result
}

function scheduleUpdates(): void {
  if (!settingsStore.get().updateChecks) return
  void runUpdateCheck(false)
  if (updateTimer) clearInterval(updateTimer)
  updateTimer = setInterval(() => {
    void runUpdateCheck(false)
  }, 6 * 60 * 60 * 1000)
  updateTimer.unref?.()
}

function buildBootstrap(): BootstrapInfo {
  return {
    appVersion: app.getVersion(),
    electronVersion: process.versions['electron'] ?? '',
    chromeVersion: process.versions['chrome'] ?? '',
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    settings: settingsStore.get(),
    runtime: host?.getRuntime() ?? emptyRuntime(),
    bridge: bridge?.status() ?? emptyBridgeStatus(),
    browser: lastBrowser ?? emptyBrowserSnapshot(),
    update: updater?.getStatus() ?? updateStatus,
    paths: { userData: app.getPath('userData'), downloads: app.getPath('downloads') },
    googleConfigured: auth?.isConfigured() ?? false,
    vaultEncrypted: settingsStore.isVaultEncrypted(),
    hostName: hostname(),
    maximized: mainWindow?.isMaximized() ?? false
  }
}

async function flushAndCleanupForExit(): Promise<void> {
  if (updateTimer) clearInterval(updateTimer)
  updateTimer = null
  auth?.cancel('Application is quitting.')
  try {
    await settingsStore.flush()
    await bridge?.stop()
    await flushZenDock()
  } finally {
    destroyZenDock()
    host?.destroy()
    tray?.destroy()
    destroyNativeToast()
    setEventTarget(null)
  }
}

async function bootstrap(): Promise<void> {
  log('boot: single-instance lock')
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }

  app.setName('Antigravity Pulse')
  app.setAppUserModelId('com.antigravitypulse.desktop')
  if (app.isPackaged) app.setAsDefaultProtocolClient(PROTOCOL)

  log('boot: settings')
  settingsStore = new SettingsStore(app.getPath('userData'))
  await settingsStore.load()
  setNotificationsEnabled(settingsStore.get().notificationsEnabled)
  auth = new GoogleAuthBroker()

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const rendererIndexPath = join(__dirname, '../renderer/index.html')

  log('boot: window')
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    frame: false,
    show: false,
    backgroundColor: '#000000',
    roundedCorners: true,
    autoHideMenuBar: true,
    title: 'Antigravity Pulse',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true
    }
  })
  mainWindow.setMenuBarVisibility(false)
  setEventTarget(mainWindow)

  const shellCsp = buildShellCsp(Boolean(devUrl))
  const shellWebContentsId = mainWindow.webContents.id
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    if (details.webContentsId !== shellWebContentsId) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }
    const headers: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(details.responseHeaders ?? {})) {
      if (key.toLowerCase() !== 'content-security-policy') {
        headers[key] = value
      }
    }
    headers['Content-Security-Policy'] = [shellCsp]
    callback({ responseHeaders: headers })
  })

  log('boot: updater')
  updater = createAppUpdater({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    publish: onUpdaterEvent,
    onBeforeInstall: async () => {
      quitting = true
      await flushAndCleanupForExit()
      preFlushed = true
      cleanupDone = true
    }
  })

  const shellSession = session.defaultSession
  shellSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  shellSession.setPermissionCheckHandler(() => false)

  const shortcutOptions: ShortcutOptions = {
    activate: (id) => {
      showWindow()
      host?.activate(id)
    },
    workspaceAction: (id) => {
      showWindow()
      handleWorkspaceAction(id)
    },
    shellAction: (action) => {
      showWindow()
      publish({ type: 'shell', payload: { action } })
    },
    newTab: () => {
      showWindow()
      host?.activate('browser')
      host?.newBrowserTab()
    },
    closeTab: () => {
      if (!host?.isBrowserActive()) return
      const activeTab = lastBrowser?.activeId
      if (activeTab) host.closeBrowserTab(activeTab)
    },
    reload: () => {
      if (host?.isBrowserActive()) host.browserReload()
      else host?.reload()
    },
    back: () => {
      if (host?.isBrowserActive()) host.browserBack()
      else host?.goBack()
    },
    forward: () => {
      if (host?.isBrowserActive()) host.browserForward()
      else host?.goForward()
    },
    zoom: (direction) => {
      host?.zoom(undefined, direction)
    },
    devtools: () => host?.devtools(),
    clearSplit: () => host?.clearSplit(),
    isBrowserActive: () => host?.isBrowserActive() ?? false,
    quit: () => requestQuit()
  }

  installApplicationMenu(shortcutOptions)
  bindShortcuts(mainWindow.webContents, shortcutOptions)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedShellNavigation(url, devUrl, rendererIndexPath)) return
    event.preventDefault()
  })
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.warn('[pulse] shell renderer stopped', details.reason)
    setOverlayVisibleForEvents(false)
    host?.setOverlayVisible(false)
    if (shellReloaded || quitting) return
    shellReloaded = true
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload()
    }, 600)
  })

  log('boot: workspace host')
  host = new WorkspaceHost({
    window: mainWindow,
    getSettings: () => settingsStore.get(),
    saveSettings: (patch) => {
      void settingsStore.update(patch).then((settings) => {
        // Resume URLs, zoom, and the active pane change without a renderer
        // settings:update call; keep the Home dashboard in sync.
        publish({ type: 'settings', payload: settings })
      })
    },
    bindShortcuts: (contents: WebContents) => bindShortcuts(contents, shortcutOptions),
    onRuntime: (runtime) => {
      lastRuntime = runtime
      publish({ type: 'runtime', payload: runtime })
      tray?.update(runtime, bridge?.status() ?? lastBridge ?? emptyBridgeStatus())
    },
    onActive: (info) => {
      shareInfo = info
      const id = info.id
      // Browser tabs are native views too; their page area covers DOM toasts.
      setNativeViewActive(id !== null && id !== 'cloud')
      syncZenDockState(id)
    },
    onBrowser: (snapshot) => {
      lastBrowser = snapshot
      publish({ type: 'browser', payload: snapshot })
    },
    onCrash: (title, body) => {
      showNotification(title, body, showWindow)
      toast(title, body, 'error')
    },
    onExternalLink: (url) => handleExternalLink(url),
    onZenChanged: (zen) => setZenDockActive(zen),
    onOverlayChanged: (visible) => setZenDockOverlayVisible(visible)
  })
  host.setFindResultHandler((result) => publish({ type: 'find', payload: result }))

  log('boot: phone bridge')
  bridge = new PhoneBridge({
    settings: settingsStore,
    hostName: hostname(),
    appVersion: app.getVersion(),
    getRuntime: () => host?.getRuntime() ?? lastRuntime ?? emptyRuntime(),
    getShareInfo: () => shareInfo,
    onActivate: (id) => {
      showWindow()
      host?.activate(id)
    },
    onShare: ({ title, text }) => {
      clipboard.writeText(text)
      const label = title?.trim() ? title : 'Shared from your phone'
      toast(label, text.slice(0, 140), 'success')
      showNotification(label, text.slice(0, 180), showWindow)
    },
    onStatus: (status) => {
      lastBridge = status
      publish({ type: 'bridge', payload: status })
      tray?.update(lastRuntime ?? emptyRuntime(), status)
    }
  })

  log('boot: tray')
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray.png')
    : join(__dirname, '../../build/tray.png')
  tray = new PulseTray({
    iconPath,
    showWindow: () => showWindow(),
    toggleWindow: () => toggleWindow(),
    quit: () => requestQuit(),
    activate: (id) => {
      showWindow()
      host?.activate(id)
    },
    openCloud: () => {
      showWindow()
      host?.activate('cloud')
    },
    openPhone: () => {
      showWindow()
      host?.activate('cloud')
      publish({ type: 'shell', payload: { action: 'phone' } })
    },
    toggleBridge: () => {
      if (!bridge) return
      const nextEnabled = !bridge.status().running
      void settingsStore.update({ bridgeEnabled: nextEnabled }).then(async (next) => {
        publish({ type: 'settings', payload: next })
        if (next.bridgeEnabled) await bridge?.start(next.bridgePort)
        else await bridge?.stop()
      })
    },
    checkUpdates: () => {
      void runUpdateCheck(true)
    }
  })

  installIpcRouter({
    settings: settingsStore,
    bridge,
    host,
    auth,
    getWindow: () => mainWindow,
    getZenDockWebContents,
    getBootstrap: buildBootstrap,
    checkUpdates: () => runUpdateCheck(true),
    downloadUpdate: () => {
      if (!updater) throw new Error('Updater is not ready.')
      return updater.download()
    },
    installUpdate: () => updater?.install(),
    requestQuit: () => requestQuit()
  })

  void installZenDock({
    getMainWindow: () => mainWindow,
    userDataPath: app.getPath('userData'),
    isQuitting: () => quitting
  })

  mainWindow.on('maximize', publishWindowState)
  mainWindow.on('unmaximize', publishWindowState)
  mainWindow.on('focus', publishWindowState)
  mainWindow.on('blur', publishWindowState)
  mainWindow.on('close', (event) => {
    if (quitting || !settingsStore.get().closeToTray) return
    event.preventDefault()
    mainWindow?.hide()
    if (trayNoticeShown) return
    trayNoticeShown = true
    showNotification(
      'Still running in the tray',
      'Antigravity Pulse keeps your workspaces warm. Click the tray icon to reopen it.',
      showWindow
    )
    toast('Still running in the tray', 'Click the tray icon to reopen Antigravity Pulse.', 'info')
  })

  app.on('second-instance', (_event, argv) => {
    showWindow()
    handleDeepLink(findDeepLink(argv))
  })
  app.on('activate', () => showWindow())
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', (event) => {
    quitting = true
    if (cleanupDone || preFlushed) return
    // Block until settings are flushed and the bridge is closed, otherwise the
    // process can exit before the debounced writes land.
    event.preventDefault()
    void (async () => {
      try {
        await flushAndCleanupForExit()
      } finally {
        updater?.dispose()
        cleanupDone = true
        app.quit()
      }
    })()
  })

  mainWindow.once('ready-to-show', () => {
    const settings = settingsStore.get()
    if (!(settings.launchMinimized && settings.closeToTray)) showWindow()
  })

  mainWindow.webContents.once('did-finish-load', () => {
    shellReady = true
    const settings = settingsStore.get()
    if (settings.seenWelcome) {
      if (settings.lastWorkspaceId) host?.activate(settings.lastWorkspaceId)
      if (settings.lastSecondaryId) host?.activate(settings.lastSecondaryId, true)
    }
    handleDeepLink(findDeepLink(process.argv) ?? pendingDeepLink)
    pendingDeepLink = null
  })

  if (devUrl) void mainWindow.loadURL(devUrl)
  else void mainWindow.loadFile(rendererIndexPath)

  if (settingsStore.get().bridgeEnabled) void bridge.start()
  scheduleUpdates()
  publishWindowState()
  log('boot: ready')
}

// macOS can deliver a protocol URL before app.whenReady() or while running.
app.on('open-url', (event, url) => {
  event.preventDefault()
  if (shellReady) handleDeepLink(url)
  else pendingDeepLink = url
})

void app.whenReady().then(bootstrap).catch((error: unknown) => {
  console.error('[pulse] startup failed', error instanceof Error ? error.message : 'unknown error')
})

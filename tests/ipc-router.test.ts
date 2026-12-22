import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import type { BootstrapInfo, BridgeStatus, CommandChannel, UpdateStatus } from '../src/shared/ipc'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

type IpcHandler = (event: { sender: unknown }, payload: unknown) => Promise<unknown>

const registeredHandlers = new Map<string, IpcHandler>()
const clipboardWriteText = vi.fn()
const openExternal = vi.fn()
const openPath = vi.fn()
const toastMock = vi.fn()
const publishMock = vi.fn()

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => `/mock/${name}`)
  },
  clipboard: {
    writeText: (...args: unknown[]) => clipboardWriteText(...args)
  },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      registeredHandlers.set(channel, handler)
    }
  },
  shell: {
    openExternal: (...args: unknown[]) => openExternal(...args),
    openPath: (...args: unknown[]) => openPath(...args)
  },
  Notification: Object.assign(vi.fn(), { isSupported: () => false })
}))

vi.mock('../src/main/events', () => ({
  publish: (...args: unknown[]) => publishMock(...args),
  setOverlayVisibleForEvents: vi.fn(),
  toast: (...args: unknown[]) => toastMock(...args)
}))

import { installIpcRouter, type RouterDeps } from '../src/main/ipc-router'

function createFakeWebContents(): WebContents {
  return {
    isDestroyed: () => false
  } as unknown as WebContents
}

function createDeps(
  mainWebContents: WebContents,
  zenDockWebContents: WebContents
): {
  deps: RouterDeps
  secrets: Map<string, string>
  browserNavigate: ReturnType<typeof vi.fn>
  activateWorkspace: ReturnType<typeof vi.fn>
  reloadWorkspace: ReturnType<typeof vi.fn>
  bridgeRestart: ReturnType<typeof vi.fn>
  settingsUpdate: ReturnType<typeof vi.fn>
} {
  const secrets = new Map<string, string>()
  let currentSettings = { ...DEFAULT_SETTINGS }
  const browserNavigate = vi.fn()
  const activateWorkspace = vi.fn()
  const reloadWorkspace = vi.fn()

  const bridgeStatus: BridgeStatus = {
    enabled: true,
    running: true,
    starting: false,
    port: 3847,
    addresses: [{ address: '192.168.1.50', label: 'LAN' }],
    deepLink: 'antigravity://pair?url=http://192.168.1.50:3847&token=••••••••abcd&name=HOST',
    fallbackUrl: 'http://192.168.1.50:3847/#token=••••••••abcd',
    qrDataUrl: null,
    tokenPreview: '••••••••abcd',
    fingerprint: 'ABCD-1234',
    devices: [],
    error: null,
    startedAt: Date.now()
  }

  const bridgeRestart = vi.fn(async (port?: number) => ({
    ...bridgeStatus,
    port: port ?? bridgeStatus.port
  }))

  const settingsUpdate = vi.fn(async (patch: Partial<typeof DEFAULT_SETTINGS>) => {
    currentSettings = { ...currentSettings, ...patch }
    return currentSettings
  })

  const mainWindow = {
    isDestroyed: () => false,
    webContents: mainWebContents
  } as unknown as BrowserWindow

  const deps: RouterDeps = {
    settings: {
      get: () => currentSettings,
      update: settingsUpdate,
      reset: vi.fn(async () => DEFAULT_SETTINGS),
      setSecret: vi.fn(async (key: string, value: string) => {
        if (!value) secrets.delete(key)
        else secrets.set(key, value)
      }),
      getSecret: vi.fn((key: string) => secrets.get(key) ?? null),
      deleteSecret: vi.fn(async (key: string) => {
        secrets.delete(key)
      })
    } as unknown as RouterDeps['settings'],
    bridge: {
      start: vi.fn(async () => bridgeStatus),
      stop: vi.fn(async () => ({ ...bridgeStatus, running: false })),
      restart: bridgeRestart,
      regenerateToken: vi.fn(async () => bridgeStatus),
      status: vi.fn(() => bridgeStatus),
      shareActive: vi.fn(async () => undefined),
      getRawDeepLink: vi.fn(
        () => 'antigravity://pair?url=http://192.168.1.50:3847&token=RAW_SECRET_TOKEN&name=HOST'
      ),
      getRawFallbackUrl: vi.fn(() => 'http://192.168.1.50:3847/#token=RAW_SECRET_TOKEN')
    } as unknown as RouterDeps['bridge'],
    host: {
      activate: activateWorkspace,
      clearSplit: vi.fn(),
      reload: reloadWorkspace,
      goBack: vi.fn(),
      goForward: vi.fn(),
      stop: vi.fn(),
      devtools: vi.fn(),
      navigate: vi.fn(),
      zoom: vi.fn(() => 0),
      unload: vi.fn(),
      openT3Pairing: vi.fn(),
      setLayout: vi.fn(),
      setOverlayVisible: vi.fn(),
      newBrowserTab: vi.fn(),
      closeBrowserTab: vi.fn(),
      activateBrowserTab: vi.fn(),
      browserNavigate,
      browserBack: vi.fn(),
      browserForward: vi.fn(),
      browserReload: vi.fn(),
      browserStop: vi.fn(),
      browserFind: vi.fn(),
      browserFindStop: vi.fn()
    } as unknown as RouterDeps['host'],
    auth: {
      signIn: vi.fn(),
      cancel: vi.fn()
    } as unknown as RouterDeps['auth'],
    getWindow: () => mainWindow,
    getZenDockWebContents: () => zenDockWebContents,
    getBootstrap: () => ({}) as BootstrapInfo,
    checkUpdates: vi.fn(async () => ({ state: 'current' }) as UpdateStatus),
    downloadUpdate: vi.fn(async () => undefined),
    installUpdate: vi.fn(),
    requestQuit: vi.fn()
  }

  return {
    deps,
    secrets,
    browserNavigate,
    activateWorkspace,
    reloadWorkspace,
    bridgeRestart,
    settingsUpdate
  }
}

async function invoke(
  channel: CommandChannel,
  sender: unknown,
  payload?: unknown
): Promise<unknown> {
  const handler = registeredHandlers.get(channel)
  if (!handler) throw new Error(`Handler not registered: ${channel}`)
  return handler({ sender }, payload)
}

describe('IPC router hardening and commands', () => {
  let mainSender: WebContents
  let dockSender: WebContents
  let rogueSender: WebContents
  let env: ReturnType<typeof createDeps>

  beforeEach(() => {
    registeredHandlers.clear()
    clipboardWriteText.mockReset()
    openExternal.mockReset()
    openPath.mockReset()
    toastMock.mockReset()
    publishMock.mockReset()

    mainSender = createFakeWebContents()
    dockSender = createFakeWebContents()
    rogueSender = createFakeWebContents()
    env = createDeps(mainSender, dockSender)
    installIpcRouter(env.deps)
  })

  it('accepts app:toast with omitted body', async () => {
    await invoke('app:toast', mainSender, { title: 'Saved', kind: 'success' })
    expect(toastMock).toHaveBeenCalledWith('Saved', '', 'success')
  })

  it('normalizes bare domains in browser:navigate and rejects invalid addresses', async () => {
    await invoke('browser:navigate', mainSender, { url: 'github.com' })
    expect(env.browserNavigate).toHaveBeenCalledWith('https://github.com/')

    await expect(
      invoke('browser:navigate', mainSender, { url: 'javascript:alert(1)' })
    ).rejects.toThrow('Enter a valid web address.')
  })

  it('copies raw deep link and fallback URL via main process clipboard', async () => {
    await invoke('bridge:copyDeepLink', mainSender)
    expect(clipboardWriteText).toHaveBeenCalledWith(
      'antigravity://pair?url=http://192.168.1.50:3847&token=RAW_SECRET_TOKEN&name=HOST'
    )

    await invoke('bridge:copyFallbackUrl', mainSender)
    expect(clipboardWriteText).toHaveBeenCalledWith(
      'http://192.168.1.50:3847/#token=RAW_SECRET_TOKEN'
    )
  })

  it('reports token presence via vault:hasProfileToken without leaking the secret', async () => {
    expect(await invoke('vault:hasProfileToken', mainSender, { profileId: 'prof_1' })).toBe(false)
    env.secrets.set('profile:prof_1', 'super-secret')
    expect(await invoke('vault:hasProfileToken', mainSender, { profileId: 'prof_1' })).toBe(true)
  })

  it('persists bridgePort on bridge:restart without triggering a duplicate restart', async () => {
    await invoke('bridge:restart', mainSender, { port: 4123 })
    expect(env.bridgeRestart).toHaveBeenCalledTimes(1)
    expect(env.bridgeRestart).toHaveBeenCalledWith(4123)
    expect(env.settingsUpdate).toHaveBeenCalledWith({ bridgePort: 4123 })
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'settings',
        payload: expect.objectContaining({ bridgePort: 4123 })
      })
    )
  })

  it('rejects unauthorized senders and scopes Zen dock to workspace activate/reload only', async () => {
    await expect(invoke('app:copy', rogueSender, { text: 'steal' })).rejects.toThrow(
      'Unauthorized IPC sender.'
    )
    await expect(
      invoke('vault:getProfileToken', rogueSender, { profileId: 'prof_1' })
    ).rejects.toThrow('Unauthorized IPC sender.')

    // Zen dock is permitted to activate and reload workspaces
    await invoke('workspace:activate', dockSender, { id: 'github', secondary: false })
    expect(env.activateWorkspace).toHaveBeenCalledWith('github', false)
    await invoke('workspace:reload', dockSender, { id: 'github' })
    expect(env.reloadWorkspace).toHaveBeenCalledWith('github')

    // Zen dock is denied sensitive or unrelated channels
    await expect(
      invoke('vault:getProfileToken', dockSender, { profileId: 'prof_1' })
    ).rejects.toThrow('Unauthorized IPC sender.')
    await expect(invoke('bridge:copyDeepLink', dockSender)).rejects.toThrow(
      'Unauthorized IPC sender.'
    )
  })
})

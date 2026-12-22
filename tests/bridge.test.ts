import { createServer } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { PhoneBridge } from '../src/main/bridge'
import type { SettingsStore } from '../src/main/settings-store'
import type { RuntimeSnapshot } from '../src/shared/ipc'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

const TOKEN = 'a1'.repeat(32)
const TOKEN_2 = 'b2'.repeat(32)
const HOST = 'QA-DESKTOP'

interface FakeSettingsOptions {
  port: number
  enabled: boolean
  regeneratedToken?: string
}

function fakeSettings(options: FakeSettingsOptions): SettingsStore {
  return {
    get: () => ({ ...DEFAULT_SETTINGS, bridgePort: options.port, bridgeEnabled: options.enabled }),
    ensureBridgeToken: async () => TOKEN,
    regenerateBridgeToken: async () => options.regeneratedToken ?? TOKEN_2,
    setSecret: async () => undefined,
    getSecret: () => null,
    deleteSecret: async () => undefined
  } as unknown as SettingsStore
}

function runtime(): RuntimeSnapshot {
  return {
    activeId: 't3',
    secondaryId: null,
    states: {
      t3: {
        id: 't3',
        mounted: true,
        loading: false,
        crashed: false,
        title: 'T3 Code Web',
        url: 'https://app.t3.codes/session#token=RAW',
        canGoBack: false,
        canGoForward: false,
        memoryBytes: 1024,
        lastActiveAt: Date.now(),
        zoom: 0,
        error: null
      }
    },
    appMemoryBytes: 2048,
    split: false,
    zen: false,
    pinnedCount: 1,
    startedAt: Date.now()
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

function waitForMessage(socket: WebSocket, predicate: (value: Record<string, unknown>) => boolean) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket message timeout')), 3000)
    socket.once('message', (raw) => {
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(raw.toString()) as Record<string, unknown>
        if (!predicate(parsed)) {
          reject(new Error(`Unexpected message: ${raw.toString()}`))
          return
        }
        resolve(parsed)
      } catch (error) {
        reject(error)
      }
    })
  })
}

const bridges: PhoneBridge[] = []

afterEach(async () => {
  await Promise.all(bridges.splice(0).map((bridge) => bridge.destroy()))
})

describe('phone bridge integration', () => {
  it('generates a bearer-protected pairing endpoint with masked status URLs and QR code', async () => {
    const port = await freePort()
    const onActivate = vi.fn()
    const onShare = vi.fn()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'T3 Code Web', url: 'https://app.t3.codes/#token=RAW' }),
      onActivate,
      onShare,
      onStatus: () => undefined
    })
    bridges.push(bridge)

    const status = await bridge.start(port)
    const preview = `••••••••${TOKEN.slice(-4)}`
    expect(status.running).toBe(true)
    expect(status.error).toBeNull()
    expect(status.port).toBe(port)
    expect(status.tokenPreview).toBe(preview)
    expect(status.fingerprint).toMatch(/^[A-F0-9]{4}-[A-F0-9]{4}$/)

    // Status exposes only masked URLs (never raw bearer tokens)
    expect(status.deepLink).not.toContain(TOKEN)
    expect(status.fallbackUrl).not.toContain(TOKEN)
    expect(status.deepLink).toMatch(
      new RegExp(`^antigravity://pair\\?url=http://\\d+\\.\\d+\\.\\d+\\.\\d+:${port}&token=${preview}&name=${HOST}`)
    )
    expect(status.fallbackUrl).toMatch(
      new RegExp(`^http://\\d+\\.\\d+\\.\\d+\\.\\d+:${port}/#token=${preview}$`)
    )

    // Main-only raw getters retain the full token for clipboard copy
    expect(bridge.getRawDeepLink()).toContain(`token=${TOKEN}`)
    expect(bridge.getRawFallbackUrl()).toContain(`#token=${TOKEN}`)
    expect(status.qrDataUrl?.startsWith('data:image/png;base64,')).toBe(true)

    const base = `http://127.0.0.1:${port}`
    const health = await fetch(`${base}/api/health`)
    expect(health.status).toBe(200)
    expect((await health.json()) as object).toMatchObject({ ok: true, app: 'Antigravity Pulse', host: HOST })

    const unauthorized = await fetch(`${base}/api/status`)
    expect(unauthorized.status).toBe(401)

    // HTTP /api/* routes reject ?token= query strings
    const queryAuth = await fetch(`${base}/api/status?token=${TOKEN}`)
    expect(queryAuth.status).toBe(401)

    const headers = { Authorization: `Bearer ${TOKEN}` }
    const details = await fetch(`${base}/api/status`, { headers })
    expect(details.status).toBe(200)
    const detailsBody = (await details.json()) as {
      active: { id: string; url: string }
      workspaces: unknown[]
    }
    expect(detailsBody.active.id).toBe('t3')
    expect(detailsBody.active.url).not.toContain('RAW')
    expect(detailsBody.workspaces).toHaveLength(9)

    const activated = await fetch(`${base}/api/activate`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'gemini' })
    })
    expect(activated.status).toBe(200)
    expect(onActivate).toHaveBeenCalledWith('gemini')

    const shared = await fetch(`${base}/api/share`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Link', text: 'https://example.com' })
    })
    expect(shared.status).toBe(200)
    expect(onShare).toHaveBeenCalledWith({ title: 'Link', text: 'https://example.com' })

    const landing = await fetch(`${base}/`)
    expect(landing.status).toBe(200)
    const landingHtml = await landing.text()
    expect(landingHtml).toContain('Phone Companion')
    expect(landingHtml).toContain('session token in its fragment')
    expect(landingHtml).not.toContain('one-time token')

    const stopped = await bridge.stop()
    expect(stopped.running).toBe(false)
    expect(stopped.deepLink).toBeNull()
    expect(bridge.getRawDeepLink()).toBeNull()
  })

  it('accepts an authenticated WebSocket device and answers ping with real RTT', async () => {
    const port = await freePort()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'Home', url: null }),
      onActivate: vi.fn(),
      onShare: vi.fn(),
      onStatus: () => undefined
    })
    bridges.push(bridge)
    await bridge.start(port)

    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}&name=Test%20Phone`)
    const hello = await waitForMessage(socket, (value) => value['type'] === 'hello')
    expect(hello['host']).toBe(HOST)
    expect((hello['workspaces'] as unknown[]).length).toBe(9)
    expect(bridge.status().devices[0]?.label).toBe('Test Phone')

    const sentAt = Date.now() - 25
    const pongPromise = waitForMessage(socket, (value) => value['type'] === 'pong')
    socket.send(JSON.stringify({ type: 'ping', t: sentAt }))
    const pong = await pongPromise
    expect(pong['t']).toBe(sentAt)
    // Wait briefly for the WS-level ping/pong frame to record real RTT
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(bridge.status().devices[0]?.pingMs).toBeGreaterThanOrEqual(0)

    socket.close()
  })

  it('supports initial auth message authentication over WebSocket', async () => {
    const port = await freePort()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'Home', url: null }),
      onActivate: vi.fn(),
      onShare: vi.fn(),
      onStatus: () => undefined
    })
    bridges.push(bridge)
    await bridge.start(port)

    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { Origin: `http://127.0.0.1:${port}` }
    })
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })
    const helloPromise = waitForMessage(socket, (value) => value['type'] === 'hello')
    socket.send(JSON.stringify({ type: 'auth', token: TOKEN, name: 'Browser Client' }))
    const hello = await helloPromise
    expect(hello['host']).toBe(HOST)
    expect(bridge.status().devices[0]?.label).toBe('Browser Client')
    socket.close()
  })

  it('refuses a WebSocket upgrade with the wrong token', async () => {
    const port = await freePort()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'Home', url: null }),
      onActivate: vi.fn(),
      onShare: vi.fn(),
      onStatus: () => undefined
    })
    bridges.push(bridge)
    await bridge.start(port)

    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=wrong`)
    const error = await new Promise<Error>((resolve) => socket.once('error', resolve))
    expect(error.message).toContain('401')
  })

  it('rejects WebSocket upgrades with an invalid cross-site Origin header', async () => {
    const port = await freePort()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'Home', url: null }),
      onActivate: vi.fn(),
      onShare: vi.fn(),
      onStatus: () => undefined
    })
    bridges.push(bridge)
    await bridge.start(port)

    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}`, {
      headers: { Origin: 'https://evil.example.com' }
    })
    const error = await new Promise<Error>((resolve) => socket.once('error', resolve))
    expect(error.message).toContain('403')
  })

  it('closes active WebSocket clients with code 4001 on regenerateToken()', async () => {
    const port = await freePort()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true, regeneratedToken: TOKEN_2 }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'Home', url: null }),
      onActivate: vi.fn(),
      onShare: vi.fn(),
      onStatus: () => undefined
    })
    bridges.push(bridge)
    await bridge.start(port)

    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}&name=OldPhone`)
    await waitForMessage(socket, (value) => value['type'] === 'hello')
    expect(bridge.status().devices).toHaveLength(1)

    const closeEvent = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }))
    })

    const nextStatus = await bridge.regenerateToken()
    expect(nextStatus.devices).toHaveLength(0)
    expect(nextStatus.tokenPreview).toBe(`••••••••${TOKEN_2.slice(-4)}`)

    const closed = await closeEvent
    expect(closed.code).toBe(4001)
    expect(closed.reason).toBe('Token regenerated')
  })

  it('responds 413 Payload Too Large for oversize HTTP request bodies', async () => {
    const port = await freePort()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'Home', url: null }),
      onActivate: vi.fn(),
      onShare: vi.fn(),
      onStatus: () => undefined
    })
    bridges.push(bridge)
    await bridge.start(port)

    const oversize = JSON.stringify({ text: 'x'.repeat(20_000) })
    const response = await fetch(`http://127.0.0.1:${port}/api/share`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: oversize
    })
    expect(response.status).toBe(413)
  })

  it('rate limits repeated failed authentication attempts with 429', async () => {
    const port = await freePort()
    const bridge = new PhoneBridge({
      settings: fakeSettings({ port, enabled: true }),
      hostName: HOST,
      appVersion: '1.0.0',
      getRuntime: runtime,
      getShareInfo: () => ({ title: 'Home', url: null }),
      onActivate: vi.fn(),
      onShare: vi.fn(),
      onStatus: () => undefined
    })
    bridges.push(bridge)
    await bridge.start(port)

    const base = `http://127.0.0.1:${port}`
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const res = await fetch(`${base}/api/status`, {
        headers: { Authorization: 'Bearer wrong-token' }
      })
      expect(res.status).toBe(401)
    }

    const limited = await fetch(`${base}/api/status`, {
      headers: { Authorization: `Bearer ${TOKEN}` }
    })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
  })
})

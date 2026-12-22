import { GOOGLE_ACCOUNTS_HOST_PATTERN } from './validation'

/**
 * Genuine desktop Chrome identity helpers shared by Electron sessions,
 * sandboxed browser-compat preloads, and unit tests.
 */

export const DEFAULT_ACCEPT_LANGUAGE = 'en-US,en;q=0.9'

export interface PlatformIdentity {
  uaPlatform: string
  chPlatform: string
  chPlatformName: string
  chPlatformVersion: string
  chArch: string
  chBitness: string
}

export interface IdentityOptions {
  platform?: string
  arch?: string
  chromeVersion?: string
}

export function resolveChromeVersion(raw?: string): string {
  const cleaned = typeof raw === 'string' ? raw.trim() : ''
  return /^\d+(?:\.\d+){1,3}$/.test(cleaned) ? cleaned : '156.0.0.0'
}

export function browserPlatformInfo(
  platform: string = 'win32',
  arch: string = 'x64'
): PlatformIdentity {
  const chArch = arch === 'arm64' || arch === 'arm' ? 'arm' : 'x86'
  const chBitness = arch === 'ia32' ? '32' : '64'

  if (platform === 'darwin') {
    return {
      uaPlatform: 'Macintosh; Intel Mac OS X 10_15_7',
      chPlatform: '"macOS"',
      chPlatformName: 'macOS',
      chPlatformVersion: '15.0.0',
      chArch,
      chBitness
    }
  }
  if (platform === 'linux') {
    return {
      uaPlatform: 'X11; Linux x86_64',
      chPlatform: '"Linux"',
      chPlatformName: 'Linux',
      chPlatformVersion: '6.8.0',
      chArch,
      chBitness
    }
  }
  return {
    uaPlatform: 'Windows NT 10.0; Win64; x64',
    chPlatform: '"Windows"',
    chPlatformName: 'Windows',
    chPlatformVersion: '19.0.0',
    chArch,
    chBitness
  }
}

export function buildBrowserUserAgent(
  platform: string = 'win32',
  chromeVersion?: string
): string {
  const { uaPlatform } = browserPlatformInfo(platform)
  const version = resolveChromeVersion(chromeVersion)
  return `Mozilla/5.0 (${uaPlatform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`
}

export function buildClientHintHeaders(options: IdentityOptions = {}): Record<string, string> {
  const version = resolveChromeVersion(options.chromeVersion)
  const major = version.split('.')[0] ?? '156'
  const info = browserPlatformInfo(options.platform, options.arch)

  return {
    'Sec-CH-UA': `"Not_A Brand";v="24", "Chromium";v="${major}", "Google Chrome";v="${major}"`,
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': info.chPlatform
  }
}

export function buildHighEntropyClientHintHeaders(options: IdentityOptions = {}): Record<string, string> {
  const version = resolveChromeVersion(options.chromeVersion)
  const info = browserPlatformInfo(options.platform, options.arch)

  return {
    'Sec-CH-UA-Full-Version-List': `"Not_A Brand";v="24.0.0.0", "Chromium";v="${version}", "Google Chrome";v="${version}"`,
    'Sec-CH-UA-Full-Version': `"${version}"`,
    'Sec-CH-UA-Platform-Version': `"${info.chPlatformVersion}"`,
    'Sec-CH-UA-Arch': `"${info.chArch}"`,
    'Sec-CH-UA-Bitness': `"${info.chBitness}"`,
    'Sec-CH-UA-Model': '""'
  }
}

export function isGoogleIdentityUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return (
      host === 'google.com' ||
      host.endsWith('.google.com') ||
      GOOGLE_ACCOUNTS_HOST_PATTERN.test(host) ||
      host === 'googleapis.com' ||
      host.endsWith('.googleapis.com') ||
      host === 'gstatic.com' ||
      host.endsWith('.gstatic.com') ||
      host === 'accounts.youtube.com'
    )
  } catch {
    return false
  }
}

export type SessionHeaderApplier = (
  requestHeaders: Record<string, string>,
  url: string
) => Record<string, string>

/**
 * Precomputes static Chrome identity and Client Hint header tables once per
 * session and mutates outgoing `requestHeaders` in a single O(N) pass.
 */
export function createSessionHeaderApplier(options: IdentityOptions = {}): SessionHeaderApplier {
  const ua = buildBrowserUserAgent(options.platform, options.chromeVersion)
  const lowEntropyEntries = Object.entries(buildClientHintHeaders(options))
  const highEntropyEntries = Object.entries(buildHighEntropyClientHintHeaders(options))

  const lowCanonicalByLower = new Map<string, string>()
  for (const [name] of lowEntropyEntries) {
    lowCanonicalByLower.set(name.toLowerCase(), name)
  }

  const highCanonicalByLower = new Map<string, string>()
  const highEntriesWithLower: Array<[string, string, string]> = []
  for (const [name, value] of highEntropyEntries) {
    const lower = name.toLowerCase()
    highCanonicalByLower.set(lower, name)
    highEntriesWithLower.push([lower, name, value])
  }

  return (requestHeaders: Record<string, string>, url: string): Record<string, string> => {
    const isHttps = /^https:\/\//i.test(url)
    const isGoogle = isHttps && isGoogleIdentityUrl(url)

    let acceptLangKey: string | undefined
    let acceptLangValue: string | undefined
    const seenHighEntropy = new Set<string>()

    for (const key of Object.keys(requestHeaders)) {
      const lower = key.toLowerCase()
      if (lower === 'user-agent') {
        if (key !== 'User-Agent') delete requestHeaders[key]
        continue
      }
      if (lower === 'accept-language') {
        if (acceptLangKey === undefined) {
          acceptLangKey = key
          acceptLangValue = requestHeaders[key]
        } else {
          delete requestHeaders[key]
        }
        continue
      }
      const lowCanonical = lowCanonicalByLower.get(lower)
      if (lowCanonical !== undefined) {
        if (key !== lowCanonical) delete requestHeaders[key]
        continue
      }
      const highCanonical = highCanonicalByLower.get(lower)
      if (highCanonical !== undefined) {
        seenHighEntropy.add(lower)
        if (isHttps && key !== highCanonical) delete requestHeaders[key]
      }
    }

    requestHeaders['User-Agent'] = ua

    if (!acceptLangKey || acceptLangValue?.trim() === 'en-US') {
      if (acceptLangKey && acceptLangKey !== 'Accept-Language') delete requestHeaders[acceptLangKey]
      requestHeaders['Accept-Language'] = DEFAULT_ACCEPT_LANGUAGE
    }

    for (const [headerName, headerValue] of lowEntropyEntries) {
      requestHeaders[headerName] = headerValue
    }

    if (isHttps) {
      for (const [lower, headerName, headerValue] of highEntriesWithLower) {
        if (isGoogle || seenHighEntropy.has(lower)) {
          requestHeaders[headerName] = headerValue
        }
      }
    }

    return requestHeaders
  }
}

/**
 * Rewrites outgoing HTTP(S) headers so embedded Electron views never advertise
 * Chromium-only or mismatched Client Hints to identity providers like Google.
 */
export function applyBrowserRequestHeaders(
  requestHeaders: Record<string, string>,
  url: string,
  options: IdentityOptions = {}
): Record<string, string> {
  return createSessionHeaderApplier(options)({ ...requestHeaders }, url)
}

/**
 * Builds the main-world preload script that aligns `navigator.userAgentData`,
 * `window.chrome`, and `navigator.webdriver` with desktop Google Chrome.
 */
export function buildBrowserCompatScript(options: IdentityOptions = {}): string {
  const version = resolveChromeVersion(options.chromeVersion)
  const major = version.split('.')[0] ?? '156'
  const info = browserPlatformInfo(options.platform, options.arch)

  const config = JSON.stringify({
    version,
    major,
    platform: info.chPlatformName,
    platformVersion: info.chPlatformVersion,
    architecture: info.chArch,
    bitness: info.chBitness
  })

  return `(() => {
  if (globalThis.__pulseBrowserCompatApplied) return;
  try {
    Object.defineProperty(globalThis, '__pulseBrowserCompatApplied', { value: true, configurable: false });
  } catch {}
  const cfg = ${config};
  const brands = [
    { brand: 'Not_A Brand', version: '24' },
    { brand: 'Chromium', version: cfg.major },
    { brand: 'Google Chrome', version: cfg.major }
  ];
  const fullVersionList = [
    { brand: 'Not_A Brand', version: '24.0.0.0' },
    { brand: 'Chromium', version: cfg.version },
    { brand: 'Google Chrome', version: cfg.version }
  ];
  const highEntropyMap = {
    architecture: cfg.architecture,
    bitness: cfg.bitness,
    brands: brands.map((b) => ({ ...b })),
    fullVersionList: fullVersionList.map((b) => ({ ...b })),
    mobile: false,
    model: '',
    platform: cfg.platform,
    platformVersion: cfg.platformVersion,
    uaFullVersion: cfg.version,
    wow64: false
  };
  const uaData = {
    brands: brands.map((b) => ({ ...b })),
    mobile: false,
    platform: cfg.platform,
    toJSON() {
      return {
        brands: brands.map((b) => ({ ...b })),
        mobile: false,
        platform: cfg.platform
      };
    },
    async getHighEntropyValues(hints) {
      const out = {
        brands: brands.map((b) => ({ ...b })),
        mobile: false,
        platform: cfg.platform
      };
      if (Array.isArray(hints)) {
        for (const hint of hints) {
          if (Object.prototype.hasOwnProperty.call(highEntropyMap, hint)) {
            out[hint] = highEntropyMap[hint];
          }
        }
      }
      return out;
    }
  };
  try {
    if (typeof Navigator !== 'undefined' && Navigator.prototype) {
      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        get: () => uaData,
        configurable: true
      });
    }
  } catch {}
  try {
    if (typeof Navigator !== 'undefined' && Navigator.prototype && navigator.webdriver !== false) {
      Object.defineProperty(Navigator.prototype, 'webdriver', {
        get: () => false,
        configurable: true
      });
    }
  } catch {}
  try {
    const g = globalThis;
    if (!g.chrome || typeof g.chrome !== 'object') {
      Object.defineProperty(g, 'chrome', { value: {}, writable: true, configurable: true });
    }
    const c = g.chrome;
    if (!c.runtime) c.runtime = {};
    if (!c.app) c.app = { isInstalled: false };
    if (!c.csi) c.csi = () => ({});
    if (!c.loadTimes) c.loadTimes = () => ({});
  } catch {}
})();`
}

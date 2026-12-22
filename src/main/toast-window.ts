import { BrowserWindow, screen } from 'electron'

/**
 * Native-view workspaces are composited above the shell's DOM, so a DOM toast
 * would be invisible while a web workspace is active. This tiny, non-focusable
 * overlay window only appears in that case; the renderer's own toast stack is
 * used when Home / Cloud Sync / an overlay owns the stage.
 */

interface ToastContent {
  title: string
  body?: string
  kind?: 'info' | 'success' | 'error'
}

let toastWindow: BrowserWindow | null = null
let hideTimer: NodeJS.Timeout | null = null
let shellLoaded = false
let pendingPayload: { title: string; body: string; kind: 'info' | 'success' | 'error' } | null =
  null

const TOAST_SHELL_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; }
  body { font-family: "Segoe UI", system-ui, -apple-system, sans-serif; color: #fff; padding: 8px; }
  .card { display: flex; gap: 11px; align-items: flex-start; padding: 13px 14px;
    background: linear-gradient(180deg, rgba(22,22,24,.97), rgba(8,8,9,.97));
    border: 1px solid rgba(255,255,255,.16); border-radius: 14px;
    box-shadow: 0 18px 48px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.08); }
  .dot { width: 8px; height: 8px; margin-top: 6px; border-radius: 50%; flex: none;
    background: #FFC799; box-shadow: 0 0 14px #FFC79999; }
  .dot.success { background: #10B981; box-shadow: 0 0 14px #10B98199; }
  .dot.error { background: #EF4444; box-shadow: 0 0 14px #EF444499; }
  .title { font-size: 13px; font-weight: 600; letter-spacing: -.01em; line-height: 1.35; }
  .body { margin: 4px 0 0; font-size: 11.5px; line-height: 1.45; color: rgba(255,255,255,.7);
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .body:empty { display: none; }
</style></head><body><div class="card"><span id="dot" class="dot"></span><div>
<div id="title" class="title"></div><p id="body" class="body"></p>
</div></div>
<script>
window.__pulseSetToast = function (data) {
  var dot = document.getElementById('dot');
  var title = document.getElementById('title');
  var body = document.getElementById('body');
  if (dot) dot.className = 'dot ' + (data.kind === 'success' || data.kind === 'error' ? data.kind : 'info');
  if (title) title.textContent = data.title || '';
  if (body) body.textContent = data.body || '';
};
</script></body></html>`

function applyToastContent(
  win: BrowserWindow,
  payload: { title: string; body: string; kind: 'info' | 'success' | 'error' }
): void {
  if (win.isDestroyed()) return
  void win.webContents
    .executeJavaScript(`window.__pulseSetToast(${JSON.stringify(payload)})`, false)
    .then(() => {
      if (!win.isDestroyed()) win.showInactive()
    })
    .catch(() => undefined)
}

function ensureWindow(): BrowserWindow {
  if (toastWindow && !toastWindow.isDestroyed()) return toastWindow
  shellLoaded = false
  toastWindow = new BrowserWindow({
    width: 360,
    height: 96,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false
    }
  })
  toastWindow.setIgnoreMouseEvents(true)
  toastWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  toastWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  toastWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  toastWindow.webContents.once('did-finish-load', () => {
    shellLoaded = true
    if (toastWindow && !toastWindow.isDestroyed() && pendingPayload) {
      const next = pendingPayload
      pendingPayload = null
      applyToastContent(toastWindow, next)
    }
  })
  toastWindow.on('closed', () => {
    toastWindow = null
    shellLoaded = false
    pendingPayload = null
  })
  void toastWindow
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(TOAST_SHELL_HTML)}`)
    .catch(() => undefined)
  return toastWindow
}

export function showNativeToast(
  content: ToastContent,
  parentWindow?: BrowserWindow | null
): void {
  const window = ensureWindow()
  if (window.isDestroyed()) return
  const payload = {
    title: content.title.slice(0, 120),
    body: content.body ? content.body.slice(0, 240) : '',
    kind: content.kind ?? ('info' as const)
  }
  const height = payload.body ? 112 : 84
  const parent =
    parentWindow && !parentWindow.isDestroyed()
      ? parentWindow
      : BrowserWindow.getAllWindows().find(
          (candidate) => !candidate.isDestroyed() && candidate.isVisible() && candidate !== window
        )
  const display = parent ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay()
  const area = display.workArea
  window.setResizable(true)
  window.setBounds({
    x: area.x + area.width - 376,
    y: area.y + area.height - height - 20,
    width: 360,
    height
  })
  window.setResizable(false)

  if (shellLoaded) {
    applyToastContent(window, payload)
  } else {
    pendingPayload = payload
  }

  if (hideTimer) clearTimeout(hideTimer)
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (!window.isDestroyed()) window.hide()
  }, 4200)
}

export function destroyNativeToast(): void {
  if (hideTimer) clearTimeout(hideTimer)
  hideTimer = null
  pendingPayload = null
  shellLoaded = false
  if (toastWindow && !toastWindow.isDestroyed()) toastWindow.destroy()
  toastWindow = null
}

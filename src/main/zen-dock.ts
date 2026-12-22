import {
  BrowserWindow,
  ipcMain,
  screen,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle,
  type WebContents
} from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { escapeHtml } from '@shared/html'
import { WORKSPACES, type WorkspaceId } from '@shared/workspaces'
import {
  DEFAULT_ZEN_DOCK_POSITION,
  ZEN_DOCK_COLLAPSED,
  ZEN_DOCK_EXPANDED,
  sanitizeDockPosition,
  zenDockFractions,
  zenDockRect,
  type ZenDockPosition,
  type ZenDockRect
} from '@shared/zen-dock'
import { publish } from './events'

export interface ZenDockOptions {
  getMainWindow: () => BrowserWindow | null
  userDataPath: string
  isQuitting?: () => boolean
}

const POSITION_FILE = 'zen-dock.json'
const HTML_FILE = 'zen-dock.html'

let options: ZenDockOptions | null = null
let dock: BrowserWindow | null = null
let installed = false
let pendingZen: boolean | null = null
let zenActive = false
let overlayVisible = false
let expanded = false
let activeId: WorkspaceId | null = null
let position: ZenDockPosition = { ...DEFAULT_ZEN_DOCK_POSITION }
let dragOrigin: ZenDockPosition | null = null
let saveTimer: NodeJS.Timeout | null = null
let hideTimer: NodeJS.Timeout | null = null

export function getZenDockWebContents(): WebContents | null {
  return dock && !dock.isDestroyed() ? dock.webContents : null
}

function workspaceMarkup(): string {
  return WORKSPACES.map(
    (workspace) =>
      '<button class="tab" data-id="' +
      workspace.id +
      '" title="' +
      escapeHtml(workspace.name) +
      '"><span class="glyph">' +
      escapeHtml(workspace.shortName.slice(0, 2)) +
      '</span><span class="tab-label">' +
      escapeHtml(workspace.shortName) +
      '</span></button>'
  ).join('')
}

function dockHtml(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" />
<style>
  :root { color-scheme: dark; --accent:#FFC799; --fg:#F5F3F0; --muted:#9A968F; --line:rgba(255,255,255,.12); }
  * { box-sizing:border-box; }
  html,body { margin:0; padding:0; width:100%; height:100%; background:transparent; color:var(--fg);
    font-family:"Segoe UI",system-ui,-apple-system,sans-serif; overflow:hidden; user-select:none; }
  button { font:inherit; color:inherit; border:0; background:none; cursor:pointer; }
  .glass { background:linear-gradient(180deg,rgba(24,24,27,.94),rgba(9,9,11,.96));
    border:1px solid rgba(255,199,153,.38); box-shadow:0 14px 44px rgba(0,0,0,.62),inset 0 1px 0 rgba(255,255,255,.08); }
  .handle { position:absolute; left:0; top:0; width:46px; height:46px; border-radius:15px;
    display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px; cursor:grab; }
  .handle.edge { border-radius:0 15px 15px 0; border-left:0; }
  .handle:active { cursor:grabbing; }
  .grip { display:grid; place-items:center; color:var(--muted); }
  .grip svg { width:14px; height:14px; }
  .arrow { display:grid; place-items:center; color:var(--accent); }
  .arrow svg { width:17px; height:17px; }
  .panel { position:absolute; left:0; top:0; width:236px; height:412px; border-radius:20px; display:none;
    flex-direction:column; padding:6px; }
  .panel.open { display:flex; animation:pop 150ms cubic-bezier(.22,1,.36,1); }
  @keyframes pop { from { opacity:0; transform:scale(.94); } to { opacity:1; transform:none; } }
  .head { display:flex; align-items:center; gap:7px; padding:7px 8px; border-bottom:1px solid var(--line); cursor:grab; }
  .head:active { cursor:grabbing; }
  .head .grip { color:var(--accent); }
  .title { flex:1; min-width:0; font-size:12px; font-weight:650; letter-spacing:.01em;
    white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .close { width:24px; height:24px; border-radius:8px; display:grid; place-items:center; color:var(--muted); }
  .close:hover { background:rgba(255,255,255,.1); color:var(--fg); }
  .body { flex:1; min-height:0; overflow-y:auto; padding:8px 4px 4px; }
  .label { font-size:9px; text-transform:uppercase; letter-spacing:.1em; color:var(--muted); margin:2px 5px 7px; }
  .grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:5px; }
  .tab { display:flex; align-items:center; gap:6px; padding:6px; border-radius:10px; text-align:left;
    border:1px solid transparent; background:rgba(255,255,255,.045); font-size:11px; }
  .tab:hover { background:rgba(255,255,255,.1); }
  .tab.active { background:rgba(255,199,153,.16); border-color:rgba(255,199,153,.5); color:var(--accent); }
  .glyph { width:22px; height:22px; flex:none; display:grid; place-items:center; border-radius:7px;
    background:rgba(255,255,255,.09); font-size:9px; font-weight:700; letter-spacing:-.02em; }
  .tab.active .glyph { background:rgba(255,199,153,.2); }
  .tab-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .tools { display:grid; grid-template-columns:1fr 1fr; gap:5px; margin-top:12px; }
  .tool { padding:8px 6px; border-radius:10px; background:rgba(255,255,255,.06); text-align:center; font-size:11px; }
  .tool:hover { background:rgba(255,255,255,.12); }
  .foot { padding:6px 4px 2px; border-top:1px solid var(--line); }
  .exit { width:100%; padding:10px; border-radius:11px; font-size:12px; font-weight:650;
    background:var(--accent); color:#16100B; }
  .exit:hover { filter:brightness(1.08); }
  @media (prefers-reduced-motion:reduce) { .panel.open { animation:none; } }
</style></head><body>
<div id="handle" class="handle glass" data-drag>
  <span class="grip"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>
  <button class="arrow" id="open" title="Open Zen controls"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 6 6 6-6 6"/></svg></button>
</div>
<div id="panel" class="panel glass">
  <div class="head" data-drag>
    <span class="grip"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>
    <span class="title">Zen controls</span>
    <button class="close" id="close" title="Close controls">&#10005;</button>
  </div>
  <div class="body">
    <p class="label">Workspaces</p>
    <div class="grid" id="tabs">${workspaceMarkup()}</div>
    <div class="tools">
      <button class="tool" id="reload">Reload</button>
      <button class="tool" id="settings">Settings</button>
    </div>
  </div>
  <div class="foot"><button class="exit" id="exit">Exit Zen</button></div>
</div>
<script>
(function () {
  var api = window.zenDock;
  var handle = document.getElementById('handle');
  var panel = document.getElementById('panel');
  var state = { activeId: null, zen: true, edge: true, expanded: false };
  var drag = null;

  function setExpanded(next) {
    panel.classList.toggle('open', next);
    handle.style.display = next ? 'none' : 'flex';
    if (state.expanded !== next) api.setExpanded(next);
    state.expanded = next;
  }

  function highlight() {
    document.querySelectorAll('.tab').forEach(function (button) {
      button.classList.toggle('active', button.dataset.id === state.activeId);
    });
  }

  function applyState(next) {
    state = next;
    handle.classList.toggle('edge', next.edge);
    highlight();
  }

  document.getElementById('open').addEventListener('click', function () { setExpanded(true); });
  document.getElementById('close').addEventListener('click', function () { setExpanded(false); });
  document.querySelectorAll('.tab').forEach(function (button) {
    button.addEventListener('click', function () { api.activate(button.dataset.id); setExpanded(false); });
  });
  document.getElementById('reload').addEventListener('click', function () { api.reload(state.activeId); });
  document.getElementById('settings').addEventListener('click', function () { api.openSettings(); });
  document.getElementById('exit').addEventListener('click', function () { setExpanded(false); api.exit(); });

  document.querySelectorAll('[data-drag]').forEach(function (el) {
    el.addEventListener('pointerdown', function (event) {
      if (event.button !== 0 || (event.target.closest && event.target.closest('button'))) return;
      event.preventDefault();
      el.setPointerCapture(event.pointerId);
      drag = { id:event.pointerId, x:event.screenX, y:event.screenY, pending:null, raf:0 };
      api.dragStart();
      var move = function (e) {
        if (!drag || e.pointerId !== drag.id) return;
        drag.pending = { dx:e.screenX - drag.x, dy:e.screenY - drag.y };
        if (!drag.raf) {
          drag.raf = requestAnimationFrame(function () {
            drag.raf = 0;
            if (drag && drag.pending) { api.dragMove(drag.pending.dx, drag.pending.dy); drag.pending = null; }
          });
        }
      };
      var end = function (e) {
        if (!drag || (e && e.pointerId !== drag.id)) return;
        if (drag.raf) cancelAnimationFrame(drag.raf);
        // Flush the final movement so the dock never lags behind the cursor.
        if (drag.pending) api.dragMove(drag.pending.dx, drag.pending.dy);
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', end);
        el.removeEventListener('pointercancel', end);
        el.removeEventListener('lostpointercapture', end);
        try { el.releasePointerCapture(drag.id); } catch (_) {}
        drag = null;
        api.endDrag();
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
      el.addEventListener('lostpointercapture', end);
    });
  });

  api.onState(applyState);
  api.onReset(function () { setExpanded(false); });
  api.getState().then(applyState);
})();
</script></body></html>`
}

function intersectRects(a: ZenDockRect, b: ZenDockRect): ZenDockRect {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= left || bottom <= top) return b
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function availableBounds(): ZenDockRect {
  const main = options?.getMainWindow()
  if (main && !main.isDestroyed()) {
    const content = main.getContentBounds()
    const work = screen.getDisplayMatching(main.getBounds()).workArea
    return intersectRects(
      { x: content.x, y: content.y, width: content.width, height: content.height },
      { x: work.x, y: work.y, width: work.width, height: work.height }
    )
  }
  const work = screen.getPrimaryDisplay().workArea
  return { x: work.x, y: work.y, width: work.width, height: work.height }
}

function currentBounds(): ZenDockRect {
  const rect = dock?.getBounds()
  return rect ? { ...rect } : availableBounds()
}

function clampToArea(rect: ZenDockRect, area: ZenDockRect): ZenDockRect {
  return {
    ...rect,
    x: Math.min(Math.max(rect.x, area.x), Math.max(area.x, area.x + area.width - rect.width)),
    y: Math.min(Math.max(rect.y, area.y), Math.max(area.y, area.y + area.height - rect.height))
  }
}

function setDockBoundsSafe(target: ZenDockRect): void {
  if (!dock || dock.isDestroyed()) return
  const rounded: Rectangle = {
    x: Math.round(target.x),
    y: Math.round(target.y),
    width: Math.round(target.width),
    height: Math.round(target.height)
  }
  try {
    // On Windows with fractional DPI scaling, toggling resizable around
    // intentional setBounds calls avoids Chromium drifting the window size.
    dock.setResizable(true)
    dock.setBounds(rounded)
    dock.setResizable(false)
  } catch {
    /* window may be closing */
  }
}

function applyBounds(): void {
  // Never fight a live drag by re-applying the persisted position/size.
  if (!dock || dock.isDestroyed() || dragOrigin) return
  const area = availableBounds()
  const target = clampToArea(zenDockRect(area, expanded, position), area)
  setDockBoundsSafe(target)
}

function canShowDock(): boolean {
  const main = options?.getMainWindow()
  return Boolean(main && !main.isDestroyed() && !main.isMinimized() && main.isVisible())
}

function persistPosition(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void writePosition()
  }, 120)
}

let writeChain: Promise<void> = Promise.resolve()

function writePosition(): Promise<void> {
  if (!options) return Promise.resolve()
  const snapshot = JSON.stringify(position)
  const target = join(options.userDataPath, POSITION_FILE)
  writeChain = writeChain
    .then(() => fs.writeFile(target, snapshot, 'utf8'))
    .catch(() => undefined)
  return writeChain
}

/** Called before quitting so a just-finished drag is not lost. */
export async function flushZenDock(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    await writePosition()
  }
  await writeChain
}

function sendState(): void {
  if (!dock || dock.isDestroyed()) return
  const rect = currentBounds()
  const area = availableBounds()
  dock.webContents.send('zen-dock:state', {
    activeId,
    zen: zenActive,
    edge: rect.x <= area.x + 2,
    expanded
  })
}

function showDock(): void {
  if (!zenActive || overlayVisible || !canShowDock()) return
  if (!dock || dock.isDestroyed()) ensureDock()
  if (!dock || dock.isDestroyed()) return
  applyBounds()
  dock.showInactive()
  sendState()
}

function hideDock(): void {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
  dragOrigin = null
  if (dock && !dock.isDestroyed()) dock.hide()
}

function ensureDock(): BrowserWindow {
  if (dock && !dock.isDestroyed()) return dock
  const main = options?.getMainWindow() ?? null
  dock = new BrowserWindow({
    width: ZEN_DOCK_COLLAPSED.width,
    height: ZEN_DOCK_COLLAPSED.height,
    x: 0,
    y: 0,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    skipTaskbar: true,
    // Above the main window's native views, but explicitly hidden whenever the
    // app is minimized, hidden to tray, or another app has focus.
    alwaysOnTop: true,
    parent: main ?? undefined,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/zen-dock.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false
    }
  })
  dock.on('closed', () => {
    dock = null
  })
  dock.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  dock.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  dock.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
  dock.webContents.on('did-finish-load', () => sendState())
  dock.on('blur', () => {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (!zenActive) return
      const mainWin = options?.getMainWindow()
      const mainFocused = Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isFocused())
      const dockFocused = Boolean(dock && !dock.isDestroyed() && dock.isFocused())
      if (!mainFocused && !dockFocused) hideDock()
    }, 80)
  })
  if (options) {
    void dock.loadFile(join(options.userDataPath, HTML_FILE)).catch(() => undefined)
  }
  return dock
}

function shellAction(action: 'zen' | 'settings'): void {
  publish({ type: 'shell', payload: { action } })
}

function fromDock(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(dock && !dock.isDestroyed() && event.sender === dock.webContents)
}

function attachWindowListeners(main: BrowserWindow): void {
  main.on('minimize', hideDock)
  main.on('hide', hideDock)
  main.on('moved', () => {
    if (zenActive) applyBounds()
  })
  main.on('resized', () => {
    if (zenActive) applyBounds()
  })
  main.on('blur', () => {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (!zenActive) return
      const mainFocused = !main.isDestroyed() && main.isFocused()
      const dockFocused = Boolean(dock && !dock.isDestroyed() && dock.isFocused())
      if (!mainFocused && !dockFocused) hideDock()
    }, 80)
  })
  const restore = (): void => {
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    if (!zenActive || overlayVisible) return
    showDock()
  }
  main.on('restore', restore)
  main.on('show', restore)
  main.on('focus', restore)
}

export async function installZenDock(opts: ZenDockOptions): Promise<void> {
  if (opts.isQuitting?.()) return
  options = opts
  try {
    const text = await fs.readFile(join(opts.userDataPath, POSITION_FILE), 'utf8')
    position = sanitizeDockPosition(JSON.parse(text))
  } catch {
    position = { ...DEFAULT_ZEN_DOCK_POSITION }
  }
  if (opts.isQuitting?.() || options !== opts) return

  try {
    await fs.writeFile(join(opts.userDataPath, HTML_FILE), dockHtml(), 'utf8')
  } catch {
    /* dock will stay hidden if the file cannot be written */
  }
  if (opts.isQuitting?.() || options !== opts) return

  ipcMain.handle('zen-dock:state', (event) => {
    if (!fromDock(event)) throw new Error('Unauthorized Zen dock request.')
    const rect = currentBounds()
    const area = availableBounds()
    return { activeId, zen: zenActive, edge: rect.x <= area.x + 2, expanded }
  })
  ipcMain.handle('zen-dock:exit', (event) => {
    if (!fromDock(event)) throw new Error('Unauthorized Zen dock request.')
    shellAction('zen')
  })
  ipcMain.handle('zen-dock:settings', (event) => {
    if (!fromDock(event)) throw new Error('Unauthorized Zen dock request.')
    shellAction('settings')
  })
  ipcMain.on('zen-dock:expanded', (event, next: unknown) => {
    if (!fromDock(event)) return
    expanded = next === true
    applyBounds()
  })
  ipcMain.on('zen-dock:drag-start', (event) => {
    if (!fromDock(event)) return
    const rect = currentBounds()
    dragOrigin = { x: rect.x, y: rect.y }
  })
  ipcMain.on('zen-dock:drag-move', (event, dx: unknown, dy: unknown) => {
    if (!fromDock(event) || !dragOrigin || !dock || dock.isDestroyed()) return
    if (typeof dx !== 'number' || typeof dy !== 'number' || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    const size = expanded ? ZEN_DOCK_EXPANDED : ZEN_DOCK_COLLAPSED
    const area = availableBounds()
    const next = clampToArea(
      {
        x: dragOrigin.x + Math.round(dx),
        y: dragOrigin.y + Math.round(dy),
        width: size.width,
        height: size.height
      },
      area
    )
    setDockBoundsSafe(next)
  })
  ipcMain.on('zen-dock:end-drag', (event) => {
    if (!fromDock(event)) return
    dragOrigin = null
    const rect = currentBounds()
    const area = availableBounds()
    // Normalize against the collapsed handle size so a drag performed while
    // the panel was expanded still restores to the same spot.
    const collapsed = { ...rect, width: ZEN_DOCK_COLLAPSED.width, height: ZEN_DOCK_COLLAPSED.height }
    position = zenDockFractions(area, collapsed)
    persistPosition()
  })

  const main = opts.getMainWindow()
  if (main && !main.isDestroyed()) attachWindowListeners(main)

  installed = true
  if (pendingZen !== null) {
    const next = pendingZen
    pendingZen = null
    setZenDockActive(next)
  }
}

export function setZenDockActive(zen: boolean): void {
  zenActive = zen
  if (!installed) {
    pendingZen = zen
    return
  }
  if (!zen || overlayVisible || !canShowDock()) {
    hideDock()
    return
  }
  const window = ensureDock()
  expanded = false
  if (!window.isDestroyed()) window.webContents.send('zen-dock:reset')
  showDock()
}

export function setZenDockOverlayVisible(visible: boolean): void {
  overlayVisible = visible
  if (visible || !zenActive) {
    hideDock()
    return
  }
  showDock()
}

export function syncZenDockState(id: WorkspaceId | null): void {
  activeId = id
  sendState()
}

export function destroyZenDock(): void {
  if (saveTimer) clearTimeout(saveTimer)
  if (hideTimer) clearTimeout(hideTimer)
  for (const channel of ['zen-dock:state', 'zen-dock:exit', 'zen-dock:settings']) {
    ipcMain.removeHandler(channel)
  }
  for (const channel of [
    'zen-dock:expanded',
    'zen-dock:drag-start',
    'zen-dock:drag-move',
    'zen-dock:end-drag'
  ]) {
    ipcMain.removeAllListeners(channel)
  }
  if (dock && !dock.isDestroyed()) dock.destroy()
  dock = null
  options = null
  installed = false
  pendingZen = null
  zenActive = false
  overlayVisible = false
  expanded = false
  activeId = null
  dragOrigin = null
}

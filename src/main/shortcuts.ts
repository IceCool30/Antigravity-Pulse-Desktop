import { Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'
import type { ShellAction } from '@shared/ipc'
import { WORKSPACE_ACTIONS, WORKSPACES, type WorkspaceId } from '@shared/workspaces'

/** Every shortcut is a callback: the menu never reaches into the host itself. */
export interface ShortcutOptions {
  activate: (id: WorkspaceId | null) => void
  workspaceAction: (id: WorkspaceId) => void
  shellAction: (action: ShellAction) => void
  newTab: () => void
  closeTab: () => void
  reload: () => void
  back: () => void
  forward: () => void
  zoom: (direction: 'in' | 'out' | 'reset') => void
  devtools: () => void
  clearSplit: () => void
  isBrowserActive: () => boolean
  quit: () => void
}

const FAST_ACTION_IDS: readonly WorkspaceId[] = [
  'antigravity',
  't3',
  'aistudio',
  'gemini',
  'github',
  'vercel',
  'supabase'
]

function action(
  label: string,
  accelerator: string,
  click: () => void
): MenuItemConstructorOptions {
  return { label, accelerator, click: () => click() }
}

function toCommandOrControl(shortcut: string): string {
  return shortcut.replace(/^Ctrl\+/i, 'CommandOrControl+')
}

/**
 * Builds the application menu whose accelerators are authoritative for the
 * whole app. The menu bar itself stays hidden on frameless windows; Electron
 * still dispatches accelerators when the bar is invisible.
 */
export function installApplicationMenu(options: ShortcutOptions): void {
  const template: MenuItemConstructorOptions[] = []
  const isMac = process.platform === 'darwin'

  if (isMac) {
    template.push({
      label: 'Antigravity Pulse',
      submenu: [
        { label: 'About Antigravity Pulse', role: 'about' },
        { type: 'separator' },
        { label: 'Hide Antigravity Pulse', role: 'hide' },
        { label: 'Hide Others', role: 'hideOthers' },
        { label: 'Unhide', role: 'unhide' },
        { type: 'separator' },
        { label: 'Quit Antigravity Pulse', role: 'quit' }
      ]
    })
    template.push({
      label: 'Edit',
      submenu: [
        { label: 'Undo', role: 'undo' },
        { label: 'Redo', role: 'redo' },
        { type: 'separator' },
        { label: 'Cut', role: 'cut' },
        { label: 'Copy', role: 'copy' },
        { label: 'Paste', role: 'paste' },
        { label: 'Select All', role: 'selectAll' }
      ]
    })
  }

  template.push({
    label: 'Workspace',
    submenu: [
      ...WORKSPACES.map((workspace, index) =>
        action(workspace.name, `CommandOrControl+${index + 1}`, () => options.activate(workspace.id))
      ),
      { type: 'separator' },
      action('Command palette', 'CommandOrControl+K', () => options.shellAction('palette')),
      action('Toggle zen', 'CommandOrControl+\\', () => options.shellAction('zen')),
      action('Toggle zen (F11)', 'F11', () => options.shellAction('zen')),
      action('Close split', 'CommandOrControl+Shift+W', () => options.clearSplit())
    ]
  })

  template.push({
    label: 'Actions',
    submenu: [
      ...FAST_ACTION_IDS.map((id) => {
        const shortcut = WORKSPACE_ACTIONS[id]
        return action(shortcut.label, toCommandOrControl(shortcut.shortcut), () =>
          options.workspaceAction(id)
        )
      }),
      { type: 'separator' },
      action('New Pulse Browser tab', 'CommandOrControl+T', () => options.newTab()),
      action('Close browser tab', 'CommandOrControl+W', () => options.closeTab()),
      action('Focus address bar', 'CommandOrControl+L', () => options.shellAction('address'))
    ]
  })

  template.push({
    label: 'View',
    submenu: [
      action('Settings', 'CommandOrControl+,', () => options.shellAction('settings')),
      action('Phone Companion', 'CommandOrControl+Shift+P', () => options.shellAction('phone')),
      { type: 'separator' },
      action('Reload workspace', 'CommandOrControl+R', () => options.reload()),
      action('Reload workspace (F5)', 'F5', () => options.reload()),
      action('Back', 'Alt+Left', () => options.back()),
      action('Forward', 'Alt+Right', () => options.forward()),
      { type: 'separator' },
      action('Zoom in', 'CommandOrControl+=', () => options.zoom('in')),
      action('Zoom in (numpad)', 'CommandOrControl+numadd', () => options.zoom('in')),
      action('Zoom out', 'CommandOrControl+-', () => options.zoom('out')),
      action('Zoom reset', 'CommandOrControl+0', () => options.zoom('reset')),
      { type: 'separator' },
      action('Developer tools', 'CommandOrControl+Shift+I', () => options.devtools())
    ]
  })

  template.push({
    label: 'Help',
    submenu: [
      {
        label: 'Keyboard shortcuts',
        click: () => options.shellAction('shortcuts')
      }
    ]
  })

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * Per-webContents shortcut guard:
 * - Stops a web page from using Ctrl/Cmd+W to close the host window outside Pulse Browser.
 * - Routes Ctrl/Cmd+F to Pulse Browser's find bar ONLY when Pulse Browser is active,
 *   so other web workspaces keep their native/in-page search (e.g. GitHub, editors).
 */
export function bindShortcuts(contents: WebContents, options: ShortcutOptions): void {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (!input.control && !input.meta) return
    if (input.shift || input.alt) return
    const key = input.key.toLowerCase()
    if (key === 'w') {
      if (!options.isBrowserActive()) event.preventDefault()
      return
    }
    if (key === 'f' && options.isBrowserActive()) {
      event.preventDefault()
      options.shellAction('find')
    }
  })
}

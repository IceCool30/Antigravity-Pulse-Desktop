import { contextBridge, ipcRenderer } from 'electron'
import type { WorkspaceId } from '@shared/workspaces'

export interface ZenDockState {
  activeId: WorkspaceId | null
  zen: boolean
  edge: boolean
  expanded: boolean
}

/**
 * Minimal bridge for the frameless Zen dock overlay. It reuses the shell's
 * workspace channels and adds dock-only commands handled in the main process.
 */
const api = {
  activate: (id: WorkspaceId): Promise<void> =>
    ipcRenderer.invoke('workspace:activate', { id, secondary: false }),
  reload: (id: WorkspaceId | null): Promise<void> =>
    ipcRenderer.invoke('workspace:reload', id ? { id } : {}),
  exit: (): Promise<void> => ipcRenderer.invoke('zen-dock:exit'),
  openSettings: (): Promise<void> => ipcRenderer.invoke('zen-dock:settings'),
  dragStart: (): void => ipcRenderer.send('zen-dock:drag-start'),
  dragMove: (dx: number, dy: number): void => ipcRenderer.send('zen-dock:drag-move', dx, dy),
  endDrag: (): void => ipcRenderer.send('zen-dock:end-drag'),
  setExpanded: (expanded: boolean): void => ipcRenderer.send('zen-dock:expanded', expanded),
  getState: (): Promise<ZenDockState> => ipcRenderer.invoke('zen-dock:state'),
  onState: (listener: (state: ZenDockState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ZenDockState): void => listener(state)
    ipcRenderer.on('zen-dock:state', handler)
    return () => ipcRenderer.removeListener('zen-dock:state', handler)
  },
  onReset: (listener: () => void): (() => void) => {
    const handler = (): void => listener()
    ipcRenderer.on('zen-dock:reset', handler)
    return () => ipcRenderer.removeListener('zen-dock:reset', handler)
  }
}

contextBridge.exposeInMainWorld('zenDock', api)

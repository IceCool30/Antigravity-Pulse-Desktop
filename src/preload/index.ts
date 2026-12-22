import { contextBridge, ipcRenderer } from 'electron'
import { COMMAND_CHANNELS, type CommandChannel, type CommandMap, type PreloadApi, type PulseEvent } from '@shared/ipc'

const COMMAND_CHANNEL_SET = new Set<string>(COMMAND_CHANNELS)

const api: PreloadApi = {
  invoke<K extends CommandChannel>(
    channel: K,
    payload: CommandMap[K]['req']
  ): Promise<CommandMap[K]['res']> {
    if (!COMMAND_CHANNEL_SET.has(channel)) {
      throw new Error(`Disallowed IPC channel: ${String(channel)}`)
    }
    return ipcRenderer.invoke(channel, payload) as Promise<CommandMap[K]['res']>
  },
  onEvent(listener: (event: PulseEvent) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, event: PulseEvent): void => {
      listener(event)
    }
    ipcRenderer.on('pulse:event', handler)
    return () => {
      ipcRenderer.removeListener('pulse:event', handler)
    }
  },
  platform: process.platform
}

contextBridge.exposeInMainWorld('pulse', api)

import { contextBridge, ipcRenderer } from 'electron'
import { createDesktopApi } from './desktopApi'

contextBridge.exposeInMainWorld(
  'api',
  createDesktopApi({
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    send: (channel, ...args) => ipcRenderer.send(channel, ...args),
    subscribe(channel, listener) {
      const handle = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0]
      ): void => listener(value)
      ipcRenderer.on(channel, handle)
      return () => ipcRenderer.removeListener(channel, handle)
    }
  })
)

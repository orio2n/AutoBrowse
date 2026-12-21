import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type AutoBrowseApi, type BrowserState } from '../shared/ipc';

const api: AutoBrowseApi = {
  navigate: (url) => ipcRenderer.invoke(IPC.navigate, url),
  goBack: () => ipcRenderer.invoke(IPC.goBack),
  goForward: () => ipcRenderer.invoke(IPC.goForward),
  reload: () => ipcRenderer.invoke(IPC.reload),
  snapshot: () => ipcRenderer.invoke(IPC.snapshot),
  act: (action, options) => ipcRenderer.invoke(IPC.act, action, options),
  setBrowserBounds: (rect) => ipcRenderer.send(IPC.setBounds, rect),
  detectModelServers: () => ipcRenderer.invoke(IPC.detectModelServers),
  onBrowserState: (listener) => {
    const handler = (_event: IpcRendererEvent, state: BrowserState) => listener(state);
    ipcRenderer.on(IPC.browserState, handler);
    return () => ipcRenderer.off(IPC.browserState, handler);
  },
};

contextBridge.exposeInMainWorld('autobrowse', api);

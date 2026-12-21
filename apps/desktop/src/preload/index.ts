import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type AgentEventView,
  type AutoBrowseApi,
  type BrowserState,
  type DexterView,
  type ModelsState,
} from '../shared/ipc';

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const api: AutoBrowseApi = {
  navigate: (url) => ipcRenderer.invoke(IPC.navigate, url),
  goBack: () => ipcRenderer.invoke(IPC.goBack),
  goForward: () => ipcRenderer.invoke(IPC.goForward),
  reload: () => ipcRenderer.invoke(IPC.reload),
  snapshot: () => ipcRenderer.invoke(IPC.snapshot),
  act: (action, options) => ipcRenderer.invoke(IPC.act, action, options),
  setBrowserBounds: (rect) => ipcRenderer.send(IPC.setBounds, rect),
  onBrowserState: (listener) => subscribe<BrowserState>(IPC.browserState, listener),

  modelsState: (options) => ipcRenderer.invoke(IPC.modelsState, options),
  onModelsChanged: (listener) => subscribe<ModelsState>(IPC.modelsChanged, listener),
  downloadModel: (source) => ipcRenderer.send(IPC.downloadModel, source),
  cancelDownload: (id) => ipcRenderer.send(IPC.cancelDownload, id),
  removeModel: (id) => ipcRenderer.invoke(IPC.removeModel, id),
  useModel: (choice) => ipcRenderer.invoke(IPC.useModel, choice),
  searchHub: (query) => ipcRenderer.invoke(IPC.searchHub, query),
  listHubFiles: (repo) => ipcRenderer.invoke(IPC.listHubFiles, repo),

  dexterState: () => ipcRenderer.invoke(IPC.dexterState),
  onDexterChanged: (listener) => subscribe<DexterView>(IPC.dexterChanged, listener),
  installDexter: () => ipcRenderer.invoke(IPC.dexterInstall),
  setDexterEnabled: (enabled) => ipcRenderer.invoke(IPC.dexterSetEnabled, enabled),

  runGoal: (goal) => ipcRenderer.invoke(IPC.runGoal, goal),
  stopGoal: () => ipcRenderer.send(IPC.stopGoal),
  answerAgent: (id, value) => ipcRenderer.send(IPC.answerAgent, id, value),
  onAgentEvent: (listener) => subscribe<AgentEventView>(IPC.agentEvent, listener),
};

contextBridge.exposeInMainWorld('autobrowse', api);

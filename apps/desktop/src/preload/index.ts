import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type AccountView,
  type ConnectorView,
  type AgentEventView,
  type AutoBrowseApi,
  type AutomationView,
  type BrowserState,
  type DexterView,
  type McpView,
  type ModelsState,
  type Preferences,
  type RecorderView,
  type SessionSummaryView,
} from '../shared/ipc';

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const api: AutoBrowseApi = {
  navigate: (url) => ipcRenderer.invoke(IPC.navigate, url),
  goHome: () => ipcRenderer.invoke(IPC.goHome),
  goBack: () => ipcRenderer.invoke(IPC.goBack),
  goForward: () => ipcRenderer.invoke(IPC.goForward),
  reload: () => ipcRenderer.invoke(IPC.reload),
  snapshot: () => ipcRenderer.invoke(IPC.snapshot),
  act: (action, options) => ipcRenderer.invoke(IPC.act, action, options),
  setBrowserBounds: (rect) => ipcRenderer.send(IPC.setBounds, rect),
  highlight: (ref) => ipcRenderer.send(IPC.highlight, ref),
  onBrowserState: (listener) => subscribe<BrowserState>(IPC.browserState, listener),

  preferences: () => ipcRenderer.invoke(IPC.preferencesGet),
  setPreferences: (patch) => ipcRenderer.invoke(IPC.preferencesSet, patch),
  onPreferencesChanged: (listener) => subscribe<Preferences>(IPC.preferencesChanged, listener),
  appInfo: () => ipcRenderer.invoke(IPC.appInfo),
  secrets: () => ipcRenderer.invoke(IPC.secretsList),
  saveSecret: (input) => ipcRenderer.invoke(IPC.secretsSave, input),
  deleteSecret: (name) => ipcRenderer.invoke(IPC.secretsDelete, name),

  accounts: () => ipcRenderer.invoke(IPC.accountsList),
  saveAccount: (input) => ipcRenderer.invoke(IPC.accountsSave, input),
  deleteAccount: (id) => ipcRenderer.invoke(IPC.accountsDelete, id),
  signInAccount: (id) => ipcRenderer.invoke(IPC.accountsSignIn, id),
  onAccountsChanged: (listener) => subscribe<AccountView[]>(IPC.accountsChanged, listener),

  modelsState: () => ipcRenderer.invoke(IPC.modelsState),
  onModelsChanged: (listener) => subscribe<ModelsState>(IPC.modelsChanged, listener),
  downloadModel: (source) => ipcRenderer.send(IPC.downloadModel, source),
  cancelDownload: (id) => ipcRenderer.send(IPC.cancelDownload, id),
  removeModel: (id) => ipcRenderer.invoke(IPC.removeModel, id),
  useModel: (choice) => ipcRenderer.invoke(IPC.useModel, choice),
  loadModel: () => ipcRenderer.invoke(IPC.loadModel),
  unloadModel: () => ipcRenderer.invoke(IPC.unloadModel),
  setDevice: (device) => ipcRenderer.invoke(IPC.setDevice, device),
  probeServer: (input) => ipcRenderer.invoke(IPC.probeServer, input),
  saveProvider: (input) => ipcRenderer.invoke(IPC.saveProvider, input),
  removeProvider: (id) => ipcRenderer.invoke(IPC.removeProvider, id),
  refreshProvider: (id) => ipcRenderer.invoke(IPC.refreshProvider, id),
  searchHub: (query) => ipcRenderer.invoke(IPC.searchHub, query),
  listHubFiles: (repo) => ipcRenderer.invoke(IPC.listHubFiles, repo),

  dexterState: () => ipcRenderer.invoke(IPC.dexterState),
  onDexterChanged: (listener) => subscribe<DexterView>(IPC.dexterChanged, listener),
  installDexter: () => ipcRenderer.invoke(IPC.dexterInstall),
  setDexterEnabled: (enabled) => ipcRenderer.invoke(IPC.dexterSetEnabled, enabled),

  sessions: () => ipcRenderer.invoke(IPC.sessionsList),
  session: (id) => ipcRenderer.invoke(IPC.sessionsGet, id),
  deleteSession: (id) => ipcRenderer.invoke(IPC.sessionsDelete, id),
  clearSessions: () => ipcRenderer.invoke(IPC.sessionsClear),
  onSessionsChanged: (listener) => subscribe<SessionSummaryView[]>(IPC.sessionsChanged, listener),

  automations: () => ipcRenderer.invoke(IPC.automationsList),
  draftAutomation: (description) => ipcRenderer.invoke(IPC.automationsDraft, description),
  recorderState: () => ipcRenderer.invoke(IPC.recorderState),
  onRecorderChanged: (listener) => subscribe<RecorderView>(IPC.recorderChanged, listener),
  startRecording: () => ipcRenderer.invoke(IPC.recorderStart),
  finishRecording: () => ipcRenderer.invoke(IPC.recorderFinish),
  cancelRecording: () => ipcRenderer.invoke(IPC.recorderCancel),
  saveAutomation: (input) => ipcRenderer.invoke(IPC.automationsSave, input),
  saveSessionAsAutomation: (sessionId) => ipcRenderer.invoke(IPC.automationsSaveSession, sessionId),
  deleteAutomation: (id) => ipcRenderer.invoke(IPC.automationsDelete, id),
  runAutomation: (id, rows) => ipcRenderer.invoke(IPC.automationsRun, id, rows),
  parseTable: (fileName, bytes) => ipcRenderer.invoke(IPC.parseTable, fileName, bytes),
  automationTable: (id) => ipcRenderer.invoke(IPC.automationsTable, id),
  answerProposal: (id, accept) => ipcRenderer.invoke(IPC.automationsAnswer, id, accept),
  exportResults: (id, format) => ipcRenderer.invoke(IPC.automationsExport, id, format),
  stopAutomation: (id) => ipcRenderer.send(IPC.automationsStop, id),
  onAutomationsChanged: (listener) => subscribe<AutomationView[]>(IPC.automationsChanged, listener),

  connectors: () => ipcRenderer.invoke(IPC.connectorsList),
  addFolder: (path) => ipcRenderer.invoke(IPC.connectorsAddFolder, path),
  browseFolder: (path) => ipcRenderer.invoke(IPC.connectorsBrowse, path),
  fileThumbnail: (path) => ipcRenderer.invoke(IPC.connectorsThumbnail, path),
  updateConnector: (id, patch) => ipcRenderer.invoke(IPC.connectorsUpdate, id, patch),
  deleteConnector: (id) => ipcRenderer.invoke(IPC.connectorsDelete, id),
  onConnectorsChanged: (listener) => subscribe<ConnectorView[]>(IPC.connectorsChanged, listener),

  mcpState: () => ipcRenderer.invoke(IPC.mcpState),
  onMcpChanged: (listener) => subscribe<McpView>(IPC.mcpChanged, listener),
  copyMcpSetup: (setup) => ipcRenderer.invoke(IPC.mcpCopySetup, setup),
  renewMcpToken: () => ipcRenderer.invoke(IPC.mcpRenewToken),

  runGoal: (goal, options) => ipcRenderer.invoke(IPC.runGoal, goal, options),
  planGoal: (goal) => ipcRenderer.invoke(IPC.planGoal, goal),
  pauseGoal: (paused) => ipcRenderer.send(IPC.pauseGoal, paused),
  stopGoal: () => ipcRenderer.send(IPC.stopGoal),
  answerAgent: (id, value) => ipcRenderer.send(IPC.answerAgent, id, value),
  onAgentEvent: (listener) => subscribe<AgentEventView>(IPC.agentEvent, listener),
};

contextBridge.exposeInMainWorld('autobrowse', api);

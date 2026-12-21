import type { Action, AgentEvent, Gate } from '@autobrowse/agent';

/** IPC contract between the main process and the UI renderer. */

export const IPC = {
  navigate: 'browser:navigate',
  goBack: 'browser:go-back',
  goForward: 'browser:go-forward',
  reload: 'browser:reload',
  snapshot: 'browser:snapshot',
  act: 'browser:act',
  setBounds: 'browser:set-bounds',
  browserState: 'browser:state',
  modelsState: 'models:state',
  modelsChanged: 'models:changed',
  downloadModel: 'models:download',
  cancelDownload: 'models:cancel',
  removeModel: 'models:remove',
  useModel: 'models:use',
  searchHub: 'models:search-hub',
  listHubFiles: 'models:list-hub-files',
  dexterState: 'dexter:state',
  dexterChanged: 'dexter:changed',
  dexterInstall: 'dexter:install',
  dexterSetEnabled: 'dexter:set-enabled',
  runGoal: 'agent:run',
  stopGoal: 'agent:stop',
  answerAgent: 'agent:answer',
  agentEvent: 'agent:event',
} as const;

export interface BrowserState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface SnapshotView {
  url: string;
  title: string;
  text: string;
  tokens: number;
  elementCount: number;
}

export type ActResult =
  | { status: 'done'; ok: boolean; message: string }
  | { status: 'needs-confirmation'; gate: Gate; description: string };

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ── models ─────────────────────────────────────────────────────────────────

export type Fit = 'gpu' | 'cpu' | 'too-large';

export interface HardwareView {
  ramBytes: number;
  gpu: string | false;
  gpuName: string | undefined;
  vramBytes: number;
}

/** A model file the user can download, from the catalog or from a Hugging Face search. */
export interface ModelSourceView {
  repo: string;
  file: string;
  name: string;
  sizeBytes: number;
  sha256?: string;
  catalogId?: string;
}

export type DownloadView =
  | { status: 'downloading'; receivedBytes: number; totalBytes: number }
  | { status: 'failed'; error: string };

export interface ModelCardView {
  /** `<repo>/<file>`. */
  id: string;
  source: ModelSourceView;
  description: string;
  parameters?: string;
  quantization?: string;
  license?: string;
  fit: Fit;
  recommended: boolean;
  installed: boolean;
  download?: DownloadView;
}

export interface ModelServerView {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
}

export type ActiveModelChoice =
  { kind: 'built-in'; id: string } | { kind: 'server'; serverId: string; model: string };

export interface ActiveModelView {
  choice: ActiveModelChoice;
  label: string;
  status: 'loading' | 'ready' | 'error';
  detail?: string;
}

export interface ModelsState {
  hardware: HardwareView | null;
  catalog: ModelCardView[];
  /** Installed models that are not in the catalog (downloaded from a search). */
  others: ModelCardView[];
  servers: ModelServerView[];
  active: ActiveModelView | null;
  modelsDir: string;
}

export interface HubResultView {
  repo: string;
  downloads: number;
  likes: number;
}

export interface HubFileView {
  source: ModelSourceView;
  quantization?: string;
  fit: Fit;
}

// ── mouse model (Dexter-1) ─────────────────────────────────────────────────

export type DexterStatus = 'off' | 'installing' | 'starting' | 'ready' | 'error';

export interface DexterView {
  /** The model folder, found or expected. */
  modelDir: string;
  modelFound: boolean;
  modelSizeBytes: number;
  /** Files the server needs that the folder lacks. */
  missingFiles: string[];
  /** The Python server from github.com/Steelman-Labs/dexter. */
  serverDir: string;
  serverInstalled: boolean;
  /** The user wants the agent to use Dexter (remembered between launches). */
  enabled: boolean;
  status: DexterStatus;
  detail?: string;
  /** Last lines of the server or installer output. */
  log: string[];
}

// ── agent ──────────────────────────────────────────────────────────────────

export type AgentRequest =
  | { id: number; kind: 'confirm'; gate: Gate; description: string; action: Action }
  | { id: number; kind: 'ask'; question: string };

export type AgentEventView =
  | AgentEvent
  | { type: 'started'; goal: string; model: string }
  | { type: 'request'; request: AgentRequest }
  | { type: 'request-closed'; id: number };

/** What the preload script exposes to the UI as `window.autobrowse`. */
export interface AutoBrowseApi {
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  snapshot(): Promise<SnapshotView>;
  /** Run one action. Gated actions come back as `needs-confirmation` until sent with `confirmed`. */
  act(action: Action, options?: { confirmed?: boolean }): Promise<ActResult>;
  setBrowserBounds(rect: Rect): void;
  onBrowserState(listener: (state: BrowserState) => void): () => void;

  modelsState(options?: { refreshServers?: boolean }): Promise<ModelsState>;
  onModelsChanged(listener: (state: ModelsState) => void): () => void;
  downloadModel(source: ModelSourceView): void;
  cancelDownload(id: string): void;
  removeModel(id: string): Promise<void>;
  useModel(choice: ActiveModelChoice): Promise<void>;
  searchHub(query: string): Promise<HubResultView[]>;
  listHubFiles(repo: string): Promise<HubFileView[]>;

  dexterState(): Promise<DexterView>;
  onDexterChanged(listener: (state: DexterView) => void): () => void;
  /** Clone and install the Dexter server (downloads several GB). */
  installDexter(): Promise<void>;
  /** Start (true) or stop (false) Dexter for the agent. */
  setDexterEnabled(enabled: boolean): Promise<void>;

  runGoal(goal: string): Promise<void>;
  stopGoal(): void;
  answerAgent(id: number, value: boolean | string | null): void;
  onAgentEvent(listener: (event: AgentEventView) => void): () => void;
}

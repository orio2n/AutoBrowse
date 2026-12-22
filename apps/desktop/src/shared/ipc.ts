import type {
  Action,
  AgentEvent,
  Gate,
  Plan,
  RunStatus,
  StepDecision,
  StepStatus,
} from '@autobrowse/agent';
import type { CloudProviderId } from '@autobrowse/inference';

/** IPC contract between the main process and the UI renderer. */

export const IPC = {
  navigate: 'browser:navigate',
  goBack: 'browser:go-back',
  goForward: 'browser:go-forward',
  reload: 'browser:reload',
  snapshot: 'browser:snapshot',
  act: 'browser:act',
  setBounds: 'browser:set-bounds',
  highlight: 'browser:highlight',
  browserState: 'browser:state',
  modelsState: 'models:state',
  modelsChanged: 'models:changed',
  downloadModel: 'models:download',
  cancelDownload: 'models:cancel',
  removeModel: 'models:remove',
  useModel: 'models:use',
  loadModel: 'models:load',
  unloadModel: 'models:unload',
  setDevice: 'models:set-device',
  saveProvider: 'models:save-provider',
  removeProvider: 'models:remove-provider',
  refreshProvider: 'models:refresh-provider',
  searchHub: 'models:search-hub',
  listHubFiles: 'models:list-hub-files',
  dexterState: 'dexter:state',
  dexterChanged: 'dexter:changed',
  dexterInstall: 'dexter:install',
  dexterSetEnabled: 'dexter:set-enabled',
  sessionsList: 'sessions:list',
  sessionsGet: 'sessions:get',
  sessionsDelete: 'sessions:delete',
  sessionsClear: 'sessions:clear',
  sessionsChanged: 'sessions:changed',
  automationsList: 'automations:list',
  automationsSave: 'automations:save',
  automationsSaveSession: 'automations:save-session',
  automationsDelete: 'automations:delete',
  automationsRun: 'automations:run',
  automationsStop: 'automations:stop',
  automationsChanged: 'automations:changed',
  preferencesGet: 'preferences:get',
  preferencesSet: 'preferences:set',
  preferencesChanged: 'preferences:changed',
  appInfo: 'app:info',
  secretsList: 'secrets:list',
  secretsSave: 'secrets:save',
  secretsDelete: 'secrets:delete',
  secretsChanged: 'secrets:changed',
  runGoal: 'agent:run',
  planGoal: 'agent:plan',
  pauseGoal: 'agent:pause',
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
  | { kind: 'built-in'; id: string }
  | { kind: 'server'; serverId: string; model: string }
  | { kind: 'remote'; providerId: string; model: string };

/** A cloud provider or another server the user added, with their own key. */
export interface RemoteProviderView {
  id: string;
  preset: CloudProviderId;
  label: string;
  baseUrl: string;
  /** An API key is stored (encrypted); its value never reaches the UI. */
  hasKey: boolean;
  /** Models the provider listed, or suggestions when it cannot list them. */
  models: string[];
  lastModel?: string;
  /** Why the models could not be listed, if they could not. */
  error?: string;
  keyUrl?: string;
}

export interface RemoteProviderInput {
  /** Set to update an existing provider. */
  id?: string;
  preset: CloudProviderId;
  label?: string;
  baseUrl?: string;
  /** Left empty when updating keeps the stored key. */
  apiKey?: string;
}

export interface CloudPresetView {
  id: CloudProviderId;
  label: string;
  baseUrl: string;
  keyUrl?: string;
}

export interface ActiveModelView {
  choice: ActiveModelChoice;
  label: string;
  /** `idle`: chosen but not loaded yet; it loads on the next goal. */
  status: 'idle' | 'loading' | 'ready' | 'error';
  detail?: string;
  /** Who receives goals and page contents when the model is not on this PC. */
  sentTo?: string;
}

/** Where built-in models run. */
export type ModelDevice = 'gpu' | 'cpu';

export interface ModelsState {
  hardware: HardwareView | null;
  catalog: ModelCardView[];
  /** Installed models that are not in the catalog (downloaded from a search). */
  others: ModelCardView[];
  servers: ModelServerView[];
  active: ActiveModelView | null;
  device: ModelDevice;
  providers: RemoteProviderView[];
  cloudPresets: CloudPresetView[];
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

// ── settings ───────────────────────────────────────────────────────────────

export type ThemeChoice = 'system' | 'light' | 'dark';

export interface Preferences {
  theme: ThemeChoice;
  /** The interface language. English only for now. */
  language: 'en';
  /** Closing the window keeps AutoBrowse in the tray while automations are scheduled. */
  runInBackground: boolean;
}

/** A stored secret as the UI sees it: never its value. */
export interface SecretView {
  name: string;
  /** The site it may be typed on; none means the agent asks each time. */
  site?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SecretInput {
  name: string;
  site?: string;
  /** Required for a new secret; left empty to keep the stored value. */
  value?: string;
}

export interface AppInfo {
  version: string;
  electron: string;
  chromium: string;
  node: string;
  platform: string;
  dataDir: string;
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

// ── sessions and automations ───────────────────────────────────────────────

/** One step of a past run, as the run log showed it. */
export interface SessionStepView {
  step: number;
  action?: string;
  thought?: string;
  ok?: boolean;
  outcome?: string;
  /** What the browser did by itself before the step, such as refusing cookies. */
  notes?: string[];
  /** The plan step (0-based) this action belonged to, when the run followed a plan. */
  planStep?: number;
}

/** A plan step as kept in a session: what it said, how it ended and what it found. */
export interface SessionPlanStepView {
  instruction: string;
  expect: string;
  status: StepStatus;
  result?: string;
}

/** A goal the agent ran: when, with which model, how it ended, and every step. */
export interface SessionView {
  id: string;
  goal: string;
  model: string;
  /** Page the run started on, when an automation set one. */
  startUrl?: string;
  /** Page the run ended on. */
  endUrl?: string;
  automationId?: string;
  startedAt: string;
  endedAt?: string;
  status: RunStatus | 'running';
  message?: string;
  steps: SessionStepView[];
  tokens: number;
  /** The plan the run followed, with how each step ended. */
  plan?: { steps: SessionPlanStepView[]; domains: string[] };
}

export type SessionSummaryView = Omit<SessionView, 'steps' | 'plan'> & {
  stepCount: number;
  planSteps?: number;
};

// ── automations: workflows with a trigger and a chain of blocks ──────────────

/** A plan saved from a run that worked: the steps and the allowed sites. */
export interface AutomationPlan {
  steps: { instruction: string; expect: string }[];
  domains: string[];
}

/**
 * When a workflow runs by itself. Times are local ("08:30"); days use JavaScript numbering
 * (0 = Sunday) and an empty list means every day.
 */
export type Schedule =
  | { every: 'day'; times: string[]; days: number[] }
  | { every: 'hours'; interval: number; minute: number }
  | { every: 'minutes'; interval: number }
  | { every: 'once'; at: string };

export type Trigger = { kind: 'manual' } | { kind: 'schedule'; schedule: Schedule };

/** One block of a workflow. `{{previous}}` in a goal or message is the previous run's result. */
export type WorkflowNode =
  | {
      id: string;
      kind: 'run';
      goal: string;
      startUrl?: string;
      /** saved: replay `plan`; plan: plan the goal on each run; direct: no plan. */
      mode: 'saved' | 'plan' | 'direct';
      plan?: AutomationPlan;
      /** What to do when this run does not succeed. */
      onFailure: 'stop' | 'continue';
    }
  | { id: string; kind: 'wait'; minutes: number }
  | { id: string; kind: 'condition'; check: 'succeeded' | 'failed' | 'contains'; text?: string }
  | { id: string; kind: 'notify'; message: string };

export type WorkflowNodeKind = WorkflowNode['kind'];

export interface Workflow {
  trigger: Trigger;
  nodes: WorkflowNode[];
}

/** What the user edits. */
export interface AutomationInput {
  name: string;
  workflow: Workflow;
  /** A scheduled workflow runs by itself only while enabled. */
  enabled: boolean;
  /** Run once when the app opens if AutoBrowse was closed at the planned time (within 12 h). */
  catchUp: boolean;
}

export interface WorkflowRunView {
  at: string;
  trigger: 'manual' | 'schedule';
  status: RunStatus | 'skipped';
  message: string;
  sessionIds: string[];
}

export interface AutomationView extends AutomationInput {
  id: string;
  createdAt: string;
  updatedAt: string;
  /** The session it was saved from. */
  fromSessionId?: string;
  runs: number;
  lastRun?: WorkflowRunView;
  /** Last runs, newest first (at most 20). */
  history: WorkflowRunView[];
  /** When the schedule runs it next, if it is enabled. */
  nextRunAt?: string;
  /** While it runs: the block (0-based) in progress. Not stored. */
  runningNode?: number;
  /** Waiting for another run to end. Not stored. */
  queued?: boolean;
}

export interface RunGoalOptions {
  startUrl?: string;
  automationId?: string;
  /** Run this plan step by step instead of the goal in one go. */
  plan?: Plan;
  /** With a plan: start from this step (0-based), the earlier ones counting as done. */
  fromStep?: number;
  /** With `fromStep`: what the earlier steps found, for the later ones. */
  earlierResults?: (string | null)[];
}

// ── agent ──────────────────────────────────────────────────────────────────

export type AgentRequest =
  | { id: number; kind: 'confirm'; gate: Gate; description: string; action: Action }
  | { id: number; kind: 'ask'; question: string }
  /** A plan step failed: the answer is a `StepDecision`. */
  | { id: number; kind: 'step-failed'; index: number; message: string };

export type { Plan, StepDecision, StepStatus };

export type AgentEventView =
  /** `planStep`: the plan step (0-based) an event belongs to, when running a plan. */
  | (AgentEvent & { planStep?: number })
  | { type: 'plan-step'; index: number; status: StepStatus; message?: string }
  | {
      type: 'started';
      goal: string;
      model: string;
      sessionId: string;
      sentTo?: string;
      plan?: Plan;
      fromStep?: number;
    }
  | { type: 'paused'; paused: boolean }
  | { type: 'request'; request: AgentRequest }
  | { type: 'request-closed'; id: number };

/** What the preload script exposes to the UI as `window.autobrowse`. */
export interface AutoBrowseApi {
  /** Names and sites of stored secrets, never their values. */
  secrets(): Promise<{ available: boolean; secrets: SecretView[] }>;
  saveSecret(input: SecretInput): Promise<SecretView[]>;
  deleteSecret(name: string): Promise<SecretView[]>;
  preferences(): Promise<Preferences>;
  setPreferences(patch: Partial<Preferences>): Promise<Preferences>;
  onPreferencesChanged(listener: (value: Preferences) => void): () => void;
  appInfo(): Promise<AppInfo>;
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  snapshot(): Promise<SnapshotView>;
  /** Run one action. Gated actions come back as `needs-confirmation` until sent with `confirmed`. */
  act(action: Action, options?: { confirmed?: boolean }): Promise<ActResult>;
  setBrowserBounds(rect: Rect): void;
  /** Outline element [ref] of the latest snapshot in the page; null clears it. */
  highlight(ref: number | null): void;
  onBrowserState(listener: (state: BrowserState) => void): () => void;

  modelsState(options?: { refreshServers?: boolean }): Promise<ModelsState>;
  onModelsChanged(listener: (state: ModelsState) => void): () => void;
  downloadModel(source: ModelSourceView): void;
  cancelDownload(id: string): void;
  removeModel(id: string): Promise<void>;
  useModel(choice: ActiveModelChoice): Promise<void>;
  /** Load the chosen model now instead of on the next goal. */
  loadModel(): Promise<void>;
  /** Free the memory of the loaded built-in model; it stays chosen. */
  unloadModel(): Promise<void>;
  setDevice(device: ModelDevice): Promise<void>;
  /** Add or update a cloud provider or server; rejects with a readable error. */
  saveProvider(input: RemoteProviderInput): Promise<RemoteProviderView>;
  removeProvider(id: string): Promise<void>;
  refreshProvider(id: string): Promise<void>;
  searchHub(query: string): Promise<HubResultView[]>;
  listHubFiles(repo: string): Promise<HubFileView[]>;

  dexterState(): Promise<DexterView>;
  onDexterChanged(listener: (state: DexterView) => void): () => void;
  /** Clone and install the Dexter server (downloads several GB). */
  installDexter(): Promise<void>;
  /** Start (true) or stop (false) Dexter for the agent. */
  setDexterEnabled(enabled: boolean): Promise<void>;

  sessions(): Promise<SessionSummaryView[]>;
  session(id: string): Promise<SessionView | null>;
  deleteSession(id: string): Promise<void>;
  clearSessions(): Promise<void>;
  onSessionsChanged(listener: (sessions: SessionSummaryView[]) => void): () => void;

  automations(): Promise<AutomationView[]>;
  /** Create (no id) or update an automation; rejects with a readable error. */
  saveAutomation(input: AutomationInput & { id?: string }): Promise<AutomationView>;
  /** A one-block automation from a past run: its goal, start page and plan. */
  saveSessionAsAutomation(sessionId: string): Promise<AutomationView>;
  deleteAutomation(id: string): Promise<void>;
  /** Run it now (queued behind a run in progress). */
  runAutomation(id: string): Promise<void>;
  /** Stop it if it runs, or take it out of the queue. */
  stopAutomation(id: string): void;
  onAutomationsChanged(listener: (automations: AutomationView[]) => void): () => void;

  runGoal(goal: string, options?: RunGoalOptions): Promise<void>;
  /** Ask the model for a plan of the goal; rejects with a readable error. */
  planGoal(goal: string): Promise<Plan>;
  /** Pause (true) or resume (false) the run between two actions. */
  pauseGoal(paused: boolean): void;
  stopGoal(): void;
  answerAgent(id: number, value: boolean | string | null): void;
  onAgentEvent(listener: (event: AgentEventView) => void): () => void;
}

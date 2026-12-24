import type {
  AccountSignInStatus,
  Action,
  AgentEvent,
  Gate,
  Plan,
  PlanCheck,
  RecordedTarget,
  Recording,
  RunStatus,
  StepDecision,
  StepStatus,
  Task,
} from '@autobrowse/agent';
import type { CloudProviderId } from '@autobrowse/inference';

/** IPC contract between the main process and the UI renderer. */

export const IPC = {
  navigate: 'browser:navigate',
  goHome: 'browser:go-home',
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
  probeServer: 'models:probe-server',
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
  automationsDraft: 'automations:draft',
  automationsSaveSession: 'automations:save-session',
  automationsDelete: 'automations:delete',
  automationsRun: 'automations:run',
  automationsStop: 'automations:stop',
  automationsTable: 'automations:table',
  automationsAnswer: 'automations:answer',
  automationsExport: 'automations:export',
  parseTable: 'tables:parse',
  automationsChanged: 'automations:changed',
  recorderState: 'recorder:state',
  recorderChanged: 'recorder:changed',
  recorderStart: 'recorder:start',
  recorderFinish: 'recorder:finish',
  recorderCancel: 'recorder:cancel',
  preferencesGet: 'preferences:get',
  preferencesSet: 'preferences:set',
  preferencesChanged: 'preferences:changed',
  appInfo: 'app:info',
  secretsList: 'secrets:list',
  secretsSave: 'secrets:save',
  secretsDelete: 'secrets:delete',
  secretsChanged: 'secrets:changed',
  accountsList: 'accounts:list',
  accountsSave: 'accounts:save',
  accountsDelete: 'accounts:delete',
  accountsSignIn: 'accounts:sign-in',
  accountsChanged: 'accounts:changed',
  connectorsList: 'connectors:list',
  connectorsAddFolder: 'connectors:add-folder',
  connectorsBrowse: 'connectors:browse',
  connectorsThumbnail: 'connectors:thumbnail',
  connectorsUpdate: 'connectors:update',
  connectorsDelete: 'connectors:delete',
  connectorsChanged: 'connectors:changed',
  mcpState: 'mcp:state',
  mcpChanged: 'mcp:changed',
  mcpCopySetup: 'mcp:copy-setup',
  mcpRenewToken: 'mcp:renew-token',
  runGoal: 'agent:run',
  planGoal: 'agent:plan',
  pauseGoal: 'agent:pause',
  stopGoal: 'agent:stop',
  answerAgent: 'agent:answer',
  agentEvent: 'agent:event',
} as const;

/** Something the agent may use besides web pages. */
export interface ConnectorView {
  id: string;
  kind: 'folder';
  name: string;
  path: string;
  /** Off: kept in the list, but the agent does not see it. */
  enabled: boolean;
  /** False when the folder can no longer be opened. */
  available: boolean;
  files: number;
  images: number;
}

/** The MCP server that lets other apps of this PC, such as Claude Code, start runs. */
export interface McpView {
  running: boolean;
  url: string;
  /** Why it could not start. */
  error?: string;
  /** When an app last called it, since AutoBrowse opened. */
  lastCallAt?: string;
}

/** What to give the other app: a command for Claude Code, or a `.mcp.json` file. */
export type McpSetup = 'command' | 'json';

export interface FolderPlace {
  name: string;
  path: string;
}

/** A folder as the folder picker shows it. */
export interface FolderListing extends FolderPlace {
  /** From the drive to this folder. */
  crumbs: FolderPlace[];
  /** Pictures, Documents… and the drives. */
  places: FolderPlace[];
  /** `items`: how many things it holds; missing when it cannot be opened. */
  folders: (FolderPlace & { items?: number })[];
  /** `picture`: it may have a small picture. */
  files: (FolderPlace & { picture: boolean })[];
  /** How many there are, when too many to list. */
  folderCount: number;
  fileCount: number;
  /** Why this folder cannot be given to the agent. */
  refused?: string;
}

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
  /** The server is on this PC: nothing is sent elsewhere. */
  local: boolean;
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

/** What a server answered when the user tested its address. */
export interface ServerProbeView {
  /** The address as AutoBrowse will use it, with http:// and /v1 added when missing. */
  baseUrl: string;
  models: string[];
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
  /** Shortest time between two pages of one site during a run. 0: no pause. */
  sitePauseSeconds: number;
  /** Time between two rows of an automation's table. 0: no pause. */
  rowPauseSeconds: number;
  /** Let other apps of this PC start runs over MCP. Off unless the user turns it on. */
  mcpServer: boolean;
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

/** A saved account as the UI sees it: never its password. */
export interface AccountView {
  id: string;
  label: string;
  /** The only site the login and password may be typed on (subdomains included). */
  site: string;
  username: string;
  /** The sign-in page, for a site whose home page does not show the form. */
  loginUrl?: string;
  /** Ask before each sign-in instead of signing in automatically. */
  askFirst: boolean;
  createdAt: string;
  updatedAt: string;
  lastSignIn?: { at: string; status: AccountSignInStatus };
}

export interface AccountInput {
  /** Set to update an existing account. */
  id?: string;
  label?: string;
  site: string;
  username: string;
  /** Required for a new account; left empty to keep the stored one. */
  password?: string;
  loginUrl?: string;
  askFirst?: boolean;
}

/** How a sign-in started from the Accounts section ended. */
export interface AccountSignInView {
  ok: boolean;
  message: string;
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
  /** Another app started it over MCP. */
  startedBy?: 'mcp';
  startedAt: string;
  endedAt?: string;
  status: RunStatus | 'running';
  message?: string;
  steps: SessionStepView[];
  tokens: number;
  /** The plan the run followed, with how each step ended. */
  plan?: {
    steps: SessionPlanStepView[];
    domains: string[];
    /** Written while it ran, towards `checks`. */
    live?: boolean;
    checks?: PlanCheck[];
  };
  /** What it did, in a form that can be replayed without the model. */
  recording?: Recording;
  /** The blocks of an automation, not a goal: `goal` is its name, and `plan` its blocks. */
  blocks?: true;
}

export type SessionSummaryView = Omit<SessionView, 'steps' | 'plan' | 'recording'> & {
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

// ── tables: one run per row of a CSV file ───────────────────────────────────

/** A CSV file as read. Cells are text. */
export interface TableData {
  fileName: string;
  columns: string[];
  delimiter: string;
  rows: string[][];
}

export interface TableRowView {
  values: string[];
  /** Missing until the row has run. */
  status?: WorkflowRunView['status'];
  result?: string;
  /** What its "Get information" blocks copied, by name. */
  found?: Record<string, string>;
  at?: string;
}

export interface TableView extends Omit<TableData, 'rows'> {
  rows: TableRowView[];
}

/** A recording the user may accept: a run to repeat, or a correction after a site changed. */
export interface RecordingProposal {
  nodeId: string;
  recording: Recording;
  /** What was corrected; empty when it is a first recording. */
  changes: string[];
}

/** A block that does one small job in the page (ADR-022). */
export type TaskNode = Task & {
  id: string;
  /** What to do when it does not succeed. */
  onFailure: 'stop' | 'continue';
  /** Controls the model found on an earlier run, by the words of the block. Set by the app. */
  targets?: Record<string, RecordedTarget>;
};

/**
 * One block of a workflow. In its texts, `{{previous}}` is the last text found, `{{name}}` a value
 * copied by a "Get information" block, and `{{column}}` the value of that column when the
 * automation runs for each row of a table.
 */
export type WorkflowNode =
  | TaskNode
  /** A goal the agent carries out by itself: it improvises its actions. */
  | {
      id: string;
      kind: 'run';
      goal: string;
      startUrl?: string;
      /**
       * replay: do again what `recording` holds, without the model (the first run, with the
       * model, makes the recording); saved: follow `plan` with the model; plan: plan the goal on
       * each run; direct: no plan.
       */
      mode: 'replay' | 'saved' | 'plan' | 'direct';
      plan?: AutomationPlan;
      recording?: Recording;
      /** What to do when this run does not succeed. */
      onFailure: 'stop' | 'continue';
    }
  | { id: string; kind: 'wait'; minutes: number }
  | {
      id: string;
      kind: 'condition';
      /** `below` and `above` compare numbers. */
      check: 'succeeded' | 'failed' | 'contains' | 'below' | 'above';
      /** The value looked at, by name; missing: the last text found. */
      of?: string;
      text?: string;
    }
  | { id: string; kind: 'notify'; message: string };

export type WorkflowNodeKind = WorkflowNode['kind'];

export interface Workflow {
  trigger: Trigger;
  nodes: WorkflowNode[];
}

/** Blocks proposed by the model from a description, for the user to correct and save. */
export interface AutomationDraftView {
  name: string;
  workflow: Workflow;
  /** What to look at before saving. */
  notes: string[];
}

/** A task the user is doing by hand in the browser, to have it done again (ADR-023). */
export interface RecorderView {
  recording: boolean;
  /** What was done so far, one line per block. */
  blocks: string[];
  /** What is left out, or needs a look before running it. */
  notes: string[];
  /** It has as many blocks as an automation may have: nothing more is kept. */
  full: boolean;
}

/** The automation a recording became. It is saved already. */
export interface RecordedAutomationView {
  automation: AutomationView;
  notes: string[];
}

/** What the user edits. */
export interface AutomationInput {
  name: string;
  workflow: Workflow;
  /** A scheduled workflow runs by itself only while enabled. */
  enabled: boolean;
  /** Run once when the app opens if AutoBrowse was closed at the planned time (within 12 h). */
  catchUp: boolean;
  /** Run for each of these rows. Null removes the table; missing keeps the one there is. */
  table?: TableData | null;
}

export interface WorkflowRunView {
  at: string;
  trigger: 'manual' | 'schedule' | 'mcp';
  status: RunStatus | 'skipped';
  message: string;
  /** What its "Get information" blocks copied, by name. */
  found?: Record<string, string>;
  sessionIds: string[];
}

export interface AutomationView extends Omit<AutomationInput, 'table'> {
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
  /** While it runs for a table: the row (0-based) in progress. Not stored. */
  runningRow?: number;
  /** The table it runs for; its rows are read with `automationTable`. */
  table?: { fileName: string; columns: string[]; total: number; done: number; failed: number };
  /** Waiting for the user to accept or decline it. */
  proposal?: RecordingProposal;
  /** Blocks whose first recording the user declined: not proposed again. */
  declined?: string[];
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
  /** Replay this instead of asking the model. Set by the app's own code, never by the UI. */
  recording?: Recording;
  /** False when nobody is expected to be there: a stuck run then ends instead of asking. */
  askWhenStuck?: boolean;
  /** Without a plan: the sites the run may visit without asking. Set by the app's own code. */
  allowedDomains?: string[];
  /** Another app started it over MCP, and gets its result. Set by the app's own code. */
  startedBy?: 'mcp';
  /** The id its session must have. Set by the app's own code. */
  sessionId?: string;
}

// ── agent ──────────────────────────────────────────────────────────────────

export type AgentRequest =
  | { id: number; kind: 'confirm'; gate: Gate; description: string; action?: Action }
  /** `options`: answers offered as buttons; `handoff`: something for the user to do in the page. */
  | {
      id: number;
      kind: 'ask';
      question: string;
      options?: string[];
      handoff?: boolean;
      decline?: string;
    }
  /** A plan step failed: "retry", "skip", "stop", or what the user tells the agent. */
  | { id: number; kind: 'step-failed'; index: number; message: string };

export type { Plan, PlanCheck, StepDecision, StepStatus };

export type AgentEventView =
  /** `planStep`: the plan step (0-based) an event belongs to, when running a plan. */
  | (AgentEvent & { planStep?: number })
  | { type: 'plan-step'; index: number; status: StepStatus; message?: string }
  | { type: 'plan-add'; index: number; step: { instruction: string; expect: string } }
  | { type: 'plan-checks'; checks: PlanCheck[]; domains: string[] }
  | {
      type: 'started';
      goal: string;
      model: string;
      sessionId: string;
      sentTo?: string;
      startedBy?: 'mcp';
      plan?: Plan;
      fromStep?: number;
      /** The blocks of an automation: `plan` holds them, and is not one to edit. */
      blocks?: true;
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
  /** The user's accounts, never their passwords. */
  accounts(): Promise<{ available: boolean; accounts: AccountView[] }>;
  /** Create (no id) or update an account; rejects with a readable error. */
  saveAccount(input: AccountInput): Promise<AccountView[]>;
  deleteAccount(id: string): Promise<AccountView[]>;
  /** Open the account's sign-in page in the embedded browser and sign in. */
  signInAccount(id: string): Promise<AccountSignInView>;
  onAccountsChanged(listener: (accounts: AccountView[]) => void): () => void;
  preferences(): Promise<Preferences>;
  setPreferences(patch: Partial<Preferences>): Promise<Preferences>;
  onPreferencesChanged(listener: (value: Preferences) => void): () => void;
  appInfo(): Promise<AppInfo>;
  navigate(url: string): Promise<void>;
  /** Back to the start page, which is no website. */
  goHome(): Promise<void>;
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

  modelsState(): Promise<ModelsState>;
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
  /** Try a server address without adding it; rejects with a readable error. */
  probeServer(input: { baseUrl: string; apiKey?: string }): Promise<ServerProbeView>;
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
  /** Ask the model for the blocks that do what this text describes. Nothing is saved nor run. */
  draftAutomation(description: string): Promise<AutomationDraftView>;
  recorderState(): Promise<RecorderView>;
  onRecorderChanged(listener: (state: RecorderView) => void): () => void;
  /** Record what the user does in the browser; rejects with a readable error. */
  startRecording(): Promise<void>;
  /** Stop, and save it as an automation. Null when nothing was done. */
  finishRecording(): Promise<RecordedAutomationView | null>;
  /** Stop, and keep nothing. */
  cancelRecording(): Promise<void>;
  /** Create (no id) or update an automation; rejects with a readable error. */
  saveAutomation(input: AutomationInput & { id?: string }): Promise<AutomationView>;
  /** A one-block automation from a past run: its goal, start page and plan. */
  saveSessionAsAutomation(sessionId: string): Promise<AutomationView>;
  deleteAutomation(id: string): Promise<void>;
  /** Run it now (queued behind a run in progress); `left`: only the rows not done yet. */
  runAutomation(id: string, rows?: 'all' | 'left'): Promise<void>;
  /** Read a CSV file; rejects with a readable error. */
  parseTable(fileName: string, bytes: Uint8Array): Promise<TableData>;
  automationTable(id: string): Promise<TableView | null>;
  /** Accept or decline the recording an automation proposes. */
  answerProposal(id: string, accept: boolean): Promise<void>;
  /** Save the results to a file the user picks; resolves with its path, or null if cancelled. */
  exportResults(id: string, format: 'csv' | 'json'): Promise<string | null>;
  /** Stop it if it runs, or take it out of the queue. */
  stopAutomation(id: string): void;
  onAutomationsChanged(listener: (automations: AutomationView[]) => void): () => void;

  connectors(): Promise<ConnectorView[]>;
  /**
   * Add this folder, or the one the user picks in the system's dialog. False if they cancel it;
   * rejects with a readable error.
   */
  addFolder(path?: string): Promise<boolean>;
  /** What a folder of this PC holds, for the user to choose one. Without a path: where to start. */
  browseFolder(path?: string): Promise<FolderListing>;
  /** A small picture of a file, as a data URL, or null. */
  fileThumbnail(path: string): Promise<string | null>;
  updateConnector(id: string, patch: { name?: string; enabled?: boolean }): Promise<void>;
  deleteConnector(id: string): Promise<void>;
  onConnectorsChanged(listener: (connectors: ConnectorView[]) => void): () => void;

  mcpState(): Promise<McpView>;
  onMcpChanged(listener: (state: McpView) => void): () => void;
  /** Copy how to connect another app. It holds the access key, so the UI never receives it. */
  copyMcpSetup(setup: McpSetup): Promise<void>;
  /** Replace the access key: apps connected with the old one lose access. */
  renewMcpToken(): Promise<void>;

  runGoal(goal: string, options?: RunGoalOptions): Promise<void>;
  /** Ask the model for a plan of the goal; rejects with a readable error. */
  planGoal(goal: string): Promise<Plan>;
  /** Pause (true) or resume (false) the run between two actions. */
  pauseGoal(paused: boolean): void;
  stopGoal(): void;
  answerAgent(id: number, value: boolean | string | null): void;
  onAgentEvent(listener: (event: AgentEventView) => void): () => void;
}

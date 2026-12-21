import type { Action, Gate } from '@autobrowse/agent';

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
  detectModelServers: 'models:detect-servers',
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

export interface ModelServerView {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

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
  detectModelServers(): Promise<ModelServerView[]>;
  onBrowserState(listener: (state: BrowserState) => void): () => void;
}

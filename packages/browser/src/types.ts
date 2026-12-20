import type { KeyName } from './keys';

/** One element of a page snapshot that the agent can refer to by its `ref` number. */
export interface SnapshotElement {
  ref: number;
  role: string;
  name: string;
  /** Chrome's backend DOM node id, used to act on the element. Never shown to the model. */
  backendNodeId: number;
  value?: string;
}

/** What the agent sees of a page (ADR-004). */
export interface PageSnapshot {
  url: string;
  title: string;
  /** Compact, indented text rendering of the page with `[ref]` markers. */
  text: string;
  /** Elements by ref. Refs are valid for one snapshot only. */
  elements: Map<number, SnapshotElement>;
  /** Rough token count of `text`. */
  tokens: number;
}

export type ScrollDirection = 'up' | 'down';

export interface TypeOptions {
  /** Press Enter after typing. */
  submit?: boolean;
  /** Replace the current value instead of appending to it. Defaults to true. */
  clear?: boolean;
}

/**
 * Everything the agent needs from a browser. Implemented over the Chrome DevTools Protocol for the
 * embedded Electron view and for an external Chrome (ADR-002), and by fakes in tests.
 */
export interface BrowserDriver {
  navigate(url: string): Promise<void>;
  snapshot(): Promise<PageSnapshot>;
  click(ref: number): Promise<void>;
  type(ref: number, text: string, options?: TypeOptions): Promise<void>;
  select(ref: number, value: string): Promise<void>;
  press(key: KeyName): Promise<void>;
  scroll(direction: ScrollDirection, ref?: number): Promise<void>;
  /** Resolve true once `text` appears in the page, false after `timeoutMs`. */
  waitForText(text: string, timeoutMs: number): Promise<boolean>;
  /** Outline an element so the user sees what the agent is about to act on; `null` clears it. */
  highlight(ref: number | null): Promise<void>;
  /** The element a ref pointed to in the latest snapshot, if any. */
  element(ref: number): SnapshotElement | undefined;
  currentUrl(): Promise<string>;
}

/** Minimal CDP connection: Electron's `webContents.debugger` and Playwright's `CDPSession` both fit. */
export interface CdpTransport {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  on(event: string, listener: (params: unknown) => void): void;
  off(event: string, listener: (params: unknown) => void): void;
}

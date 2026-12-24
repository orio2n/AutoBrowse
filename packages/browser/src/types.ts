import type { CookieRefusal } from './consent';
import type { KeyName } from './keys';
import type { SignInCredentials, SignInResult } from './sign-in';

/** One element of a page snapshot that the agent can refer to by its `ref` number. */
export interface SnapshotElement {
  ref: number;
  role: string;
  name: string;
  /** Chrome's backend DOM node id, used to act on the element. Never shown to the model. */
  backendNodeId: number;
  value?: string;
  /** For a box or a switch: whether it is on. Missing when it is neither (mixed) or unknown. */
  checked?: boolean;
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
  /** Lines of the page that did not fit in `text`. */
  omittedLines?: number;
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
/** A site that does not serve a page: forbidden (403), too many requests (429), unavailable (503). */
export interface SiteRefusal {
  /** Identifies the answer: loading the page again gives another one. */
  id: string;
  status: 403 | 429 | 503;
  /** How long the site asks to wait before coming back, if it says so. */
  retryAfterMs?: number;
  /** Loading it again sends nothing twice: it was not the answer to a form. */
  reloadable: boolean;
}

export interface BrowserDriver {
  navigate(url: string): Promise<void>;
  snapshot(): Promise<PageSnapshot>;
  /** `refuseFilePicker`: fail, rather than open the system's file picker, if the click asks for one. */
  click(ref: number, options?: { refuseFilePicker?: boolean }): Promise<void>;
  type(ref: number, text: string, options?: TypeOptions): Promise<void>;
  select(ref: number, value: string): Promise<void>;
  press(key: KeyName): Promise<void>;
  /** Resolves false when nothing moved: the end was reached. */
  scroll(direction: ScrollDirection, ref?: number): Promise<boolean | void>;
  /** Resolve true once `text` appears in the page, false after `timeoutMs`. */
  waitForText(text: string, timeoutMs: number): Promise<boolean>;
  /** Outline an element so the user sees what the agent is about to act on; `null` clears it. */
  highlight(ref: number | null): Promise<void>;
  /** The element a ref pointed to in the latest snapshot, if any. */
  element(ref: number): SnapshotElement | undefined;
  currentUrl(): Promise<string>;
  /** All the visible text of the page, however long, to look something up in it. */
  pageText?(): Promise<string>;
  /**
   * Give files of this PC to the page: through the element `ref` (a file field, or the button that
   * opens a file picker), or through the page's only file field, even if it is hidden.
   */
  upload?(paths: readonly string[], ref?: number): Promise<void>;
  /** How many file fields the page has, hidden ones included. */
  fileFields?(): Promise<number>;
  /** HTTP status the current page was served with; undefined when it is not known. */
  pageStatus?(): Promise<number | undefined>;
  /** Set when the site answered the current page with a refusal instead of serving it. */
  refusal?(): Promise<SiteRefusal | null>;
  /**
   * Close a cookie banner with its most privacy-preserving button, waiting up to `waitMs` for one
   * to appear. Optional: drivers that cannot look into the page leave banners to the model.
   */
  refuseCookies?(options?: { waitMs?: number }): Promise<CookieRefusal | null>;
  /**
   * Whether the page shows a sign-in form, waiting up to `waitMs` for one to appear. With
   * `login`, only a form that takes it: a form for phone numbers does not take an email.
   */
  hasSignInForm?(options?: { waitMs?: number; login?: string }): Promise<boolean>;
  /** Whether the page itself is a sign-in page, rather than a page with a "Log in" link. */
  onSignInPage?(): Promise<boolean>;
  /**
   * On a sign-in page that first asks how to sign in ("Use email or username"), go to the form
   * that takes a login and a password. False when there is none.
   */
  openSignInForm?(options?: { login?: string }): Promise<boolean>;
  /**
   * Fill in and send the page's sign-in form. The credentials are typed only on their site, over
   * https (or on this machine). Null when the page shows no sign-in form.
   */
  signIn?(credentials: SignInCredentials): Promise<SignInResult | null>;
}

/** A rectangle in CSS pixels of the viewport. */
export interface ViewRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The pointer's buttons and position, in CSS pixels of the viewport. */
export interface PointerState {
  x: number;
  y: number;
  left: boolean;
  right: boolean;
  /** Wheel lines to turn with this state; positive scrolls up (away from the user). */
  wheelLines?: number;
}

/** What lies under a point of the page, for safety gates on pixel-level input. */
export interface PointTarget {
  role: string;
  name: string;
  /** Where a link under the point leads. */
  href?: string;
}

/**
 * Pixel-level access to a page, for a mouse model that watches frames and moves a pointer
 * (Dexter-1). Separate from `BrowserDriver` because only CDP drivers can offer it.
 */
export interface PointerSurface {
  viewportSize(): Promise<{ width: number; height: number }>;
  /** A JPEG of `rect` that is exactly `rect.w` × `rect.h` pixels, whatever the screen scale. */
  captureJpeg(rect: ViewRect, quality: number): Promise<Uint8Array>;
  /** Move the pointer and press or release buttons to match `state`. */
  pointer(state: PointerState): Promise<void>;
  /** Draw a visible pointer at `point` (null removes it). It ignores clicks and screen readers. */
  showCursor(point: { x: number; y: number } | null): Promise<void>;
  /** The control under a point, or null over empty space. */
  describePoint(x: number, y: number): Promise<PointTarget | null>;
}

export function isPointerSurface(value: unknown): value is PointerSurface {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PointerSurface).captureJpeg === 'function' &&
    typeof (value as PointerSurface).pointer === 'function'
  );
}

/** Minimal CDP connection: Electron's `webContents.debugger` and Playwright's `CDPSession` both fit. */
export interface CdpTransport {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  on(event: string, listener: (params: unknown) => void): void;
  off(event: string, listener: (params: unknown) => void): void;
}

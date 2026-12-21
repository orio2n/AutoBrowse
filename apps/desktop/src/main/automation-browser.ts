import { CdpDriver, type CdpTransport } from '@autobrowse/browser';
import { session, WebContentsView, type Debugger } from 'electron';
import type { BrowserState } from '../shared/ipc';

/** Persistent, isolated profile: never the user's everyday Chrome profile (M0 safety baseline). */
const AUTOMATION_PARTITION = 'persist:automation';

const START_PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<title>New tab</title>
<style>body{font:15px system-ui,sans-serif;color:#6b6862;display:grid;place-items:center;height:90vh;margin:0}</style>
<p>Type an address above, or drive this page with commands on the left.</p>`)}`;

/**
 * A standard Chrome user agent, so sites do not serve "unsupported browser" pages to Electron.
 * Nothing else is disguised: fingerprint spoofing is a non-goal (ADR-002).
 */
export function chromeUserAgent(): string {
  const major = process.versions.chrome.split('.')[0] ?? '0';
  const platform =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** Adapt Electron's debugger to the driver's CDP transport. */
function debuggerTransport(dbg: Debugger): CdpTransport {
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  dbg.on('message', (_event, method, params) => {
    for (const listener of listeners.get(method) ?? []) listener(params);
  });
  return {
    send: <T>(method: string, params?: Record<string, unknown>) =>
      dbg.sendCommand(method, params) as Promise<T>,
    on: (event, listener) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
    },
    off: (event, listener) => {
      listeners.get(event)?.delete(listener);
    },
  };
}

/** The embedded browser the agent drives: a WebContentsView controlled over CDP (ADR-001, ADR-002). */
export class AutomationBrowser {
  readonly view: WebContentsView;
  readonly driver: CdpDriver;

  constructor() {
    const ses = session.fromPartition(AUTOMATION_PARTITION);
    ses.setUserAgent(chromeUserAgent());
    // No camera, microphone, location or notifications for automated pages.
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

    this.view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const contents = this.view.webContents;

    // Keep everything in the one view the agent watches: pop-ups open in place.
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void contents.loadURL(url);
      return { action: 'deny' };
    });

    contents.debugger.attach('1.3');
    contents.debugger.on('detach', (_event, reason) => {
      console.warn(`[automation] debugger detached: ${reason}`);
    });
    this.driver = new CdpDriver(debuggerTransport(contents.debugger));

    // Load a page right away: until a page exists there is no renderer to answer CDP commands.
    void contents.loadURL(START_PAGE);
  }

  get contents() {
    return this.view.webContents;
  }

  state(): BrowserState {
    const contents = this.view.webContents;
    return {
      url: contents.getURL(),
      title: contents.getTitle(),
      loading: contents.isLoading(),
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
    };
  }

  /** Call `listener` whenever URL, title or loading state changes. */
  onStateChange(listener: (state: BrowserState) => void): void {
    const emit = () => listener(this.state());
    const contents = this.view.webContents;
    for (const event of [
      'did-navigate',
      'did-navigate-in-page',
      'page-title-updated',
      'did-start-loading',
      'did-stop-loading',
    ] as const) {
      contents.on(event as 'did-stop-loading', emit);
    }
  }
}

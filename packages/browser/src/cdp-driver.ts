import { KEY_DEFINITIONS, type KeyName } from './keys';
import { buildSnapshot, type AXNode, type BuildSnapshotOptions } from './snapshot';
import type {
  BrowserDriver,
  CdpTransport,
  PageSnapshot,
  ScrollDirection,
  SnapshotElement,
  TypeOptions,
} from './types';

export interface CdpDriverOptions {
  snapshot?: BuildSnapshotOptions;
  /** Longest wait for a page load after navigating or clicking. */
  loadTimeoutMs?: number;
}

interface RemoteObject {
  objectId?: string;
}

interface EvaluateResult<T> {
  result: { value?: T };
  exceptionDetails?: { text: string; exception?: { description?: string } };
}

const SETTLE_MS = 150;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * BrowserDriver over the Chrome DevTools Protocol (ADR-002). Works with any `CdpTransport`
 * attached to one page: Electron's `webContents.debugger` or a Playwright `CDPSession`.
 */
export class CdpDriver implements BrowserDriver {
  private elements = new Map<number, SnapshotElement>();
  private mainFrameId: string | undefined;
  private loading = false;
  private loadWaiters: (() => void)[] = [];
  private initialized = false;

  constructor(
    private readonly cdp: CdpTransport,
    private readonly options: CdpDriverOptions = {},
  ) {}

  /** Enable the CDP domains the driver needs. Safe to call more than once. */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.cdp.on('Page.frameStartedLoading', (params) => {
      if ((params as { frameId: string }).frameId === this.mainFrameId) this.loading = true;
    });
    this.cdp.on('Page.loadEventFired', () => this.markLoaded());
    this.cdp.on('Page.frameStoppedLoading', (params) => {
      if ((params as { frameId: string }).frameId === this.mainFrameId) this.markLoaded();
    });
    await this.cdp.send('Page.enable');
    await this.cdp.send('DOM.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('Overlay.enable');
    const { frameTree } = await this.cdp.send<{ frameTree: { frame: { id: string } } }>(
      'Page.getFrameTree',
    );
    this.mainFrameId = frameTree.frame.id;
  }

  async navigate(url: string): Promise<void> {
    await this.init();
    const target = normalizeUrl(url);
    this.loading = true;
    const result = await this.cdp.send<{ errorText?: string; loaderId?: string }>('Page.navigate', {
      url: target,
    });
    if (result.errorText) {
      this.markLoaded();
      throw new Error(`Could not open ${target}: ${result.errorText}`);
    }
    if (!result.loaderId) this.markLoaded(); // same-document navigation: no load event follows
    await this.waitForLoad();
  }

  async snapshot(): Promise<PageSnapshot> {
    await this.init();
    const { nodes } = await this.cdp.send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree');
    const built = buildSnapshot(nodes, this.options.snapshot);
    this.elements = built.elements;
    const { url, title } = await this.evaluate<{ url: string; title: string }>(
      '({ url: location.href, title: document.title })',
    );
    const header = `Page: ${title || '(untitled)'} — ${url}`;
    const text = built.text
      ? `${header}\n${built.text}`
      : `${header}\n(the page has no readable content)`;
    return { url, title, text, elements: built.elements, tokens: Math.ceil(text.length / 4) };
  }

  element(ref: number): SnapshotElement | undefined {
    return this.elements.get(ref);
  }

  async click(ref: number): Promise<void> {
    const element = this.requireElement(ref);
    const point = await this.centerOf(element);
    if (point) {
      const base = { x: point.x, y: point.y, button: 'left', clickCount: 1 };
      await this.cdp.send('Input.dispatchMouseEvent', {
        ...base,
        type: 'mouseMoved',
        button: 'none',
      });
      await this.cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
      await this.cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
    } else {
      // No box (zero-size or covered): fall back to a DOM click.
      await this.callOn(element, 'function () { this.click(); }');
    }
    await this.settle();
  }

  async type(ref: number, text: string, options: TypeOptions = {}): Promise<void> {
    const element = this.requireElement(ref);
    await this.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: element.backendNodeId });
    await this.cdp.send('DOM.focus', { backendNodeId: element.backendNodeId });
    if (options.clear ?? true) {
      // Select the current content so the inserted text replaces it. Going through real input
      // events (rather than setting .value) keeps frameworks like React in sync.
      await this.callOn(
        element,
        `function () {
          if (typeof this.select === 'function') { this.select(); return; }
          const range = document.createRange();
          range.selectNodeContents(this);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }`,
      );
      if (text === '') await this.pressKey('Backspace');
    }
    if (text !== '') await this.cdp.send('Input.insertText', { text });
    if (options.submit) await this.press('Enter');
  }

  async select(ref: number, value: string): Promise<void> {
    const element = this.requireElement(ref);
    const ok = await this.callOn<boolean>(
      element,
      `function (wanted) {
        if (!(this instanceof HTMLSelectElement)) return false;
        const norm = (s) => s.trim().toLowerCase();
        const option = [...this.options].find(
          (o) => norm(o.label) === norm(wanted) || norm(o.value) === norm(wanted),
        );
        if (!option) throw new Error('No option "' + wanted + '". Options: ' +
          [...this.options].map((o) => o.label).join(', '));
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(this, option.value);
        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }`,
      [value],
    );
    if (!ok) {
      throw new Error(
        `[${ref}] is not a native drop-down list. Click it, then click the option instead.`,
      );
    }
    await this.settle();
  }

  async press(key: KeyName): Promise<void> {
    await this.pressKey(key);
    await this.settle();
  }

  async scroll(direction: ScrollDirection, ref?: number): Promise<void> {
    const sign = direction === 'down' ? 1 : -1;
    if (ref === undefined) {
      await this.evaluate(`window.scrollBy(0, ${sign} * Math.round(innerHeight * 0.8))`);
    } else {
      await this.callOn(
        this.requireElement(ref),
        `function () { this.scrollBy(0, ${sign} * Math.round(this.clientHeight * 0.8)); }`,
      );
    }
    await sleep(SETTLE_MS);
  }

  async waitForText(text: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const expression = `!!document.body && document.body.innerText.includes(${JSON.stringify(text)})`;
    while (Date.now() < deadline) {
      if (await this.evaluate<boolean>(expression)) return true;
      await sleep(250);
    }
    return false;
  }

  async highlight(ref: number | null): Promise<void> {
    await this.init();
    if (ref === null) {
      await this.cdp.send('Overlay.hideHighlight');
      return;
    }
    const element = this.requireElement(ref);
    await this.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: element.backendNodeId });
    await this.cdp.send('Overlay.highlightNode', {
      backendNodeId: element.backendNodeId,
      highlightConfig: {
        showInfo: false,
        contentColor: { r: 255, g: 140, b: 0, a: 0.2 },
        borderColor: { r: 255, g: 140, b: 0, a: 0.9 },
      },
    });
  }

  async currentUrl(): Promise<string> {
    return this.evaluate<string>('location.href');
  }

  // ── internals ────────────────────────────────────────────────────────────

  private requireElement(ref: number): SnapshotElement {
    const element = this.elements.get(ref);
    if (!element) {
      throw new Error(
        `There is no element [${ref}] in the latest snapshot. Look at the page again.`,
      );
    }
    return element;
  }

  private async centerOf(element: SnapshotElement): Promise<{ x: number; y: number } | null> {
    await this.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: element.backendNodeId });
    try {
      const { quads } = await this.cdp.send<{ quads: number[][] }>('DOM.getContentQuads', {
        backendNodeId: element.backendNodeId,
      });
      const quad = quads.find((q) => q.length === 8);
      if (!quad) return null;
      const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!];
      const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
      return { x: xs.reduce((a, b) => a + b) / 4, y: ys.reduce((a, b) => a + b) / 4 };
    } catch {
      return null;
    }
  }

  private async pressKey(key: KeyName): Promise<void> {
    const def = KEY_DEFINITIONS[key];
    const common = {
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode,
      nativeVirtualKeyCode: def.windowsVirtualKeyCode,
    };
    await this.cdp.send('Input.dispatchKeyEvent', {
      ...common,
      type: def.text ? 'keyDown' : 'rawKeyDown',
      ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}),
    });
    await this.cdp.send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' });
  }

  private async evaluate<T>(expression: string): Promise<T> {
    const response = await this.cdp.send<EvaluateResult<T>>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ?? response.exceptionDetails.text,
      );
    }
    return response.result.value as T;
  }

  private async callOn<T = unknown>(
    element: SnapshotElement,
    functionDeclaration: string,
    args: unknown[] = [],
  ): Promise<T> {
    const { object } = await this.cdp.send<{ object: RemoteObject }>('DOM.resolveNode', {
      backendNodeId: element.backendNodeId,
    });
    const response = await this.cdp.send<EvaluateResult<T>>('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description?.split('\n')[0] ??
          response.exceptionDetails.text,
      );
    }
    return response.result.value as T;
  }

  /** Give a click or key press a moment to start a navigation, then wait for it to finish. */
  private async settle(): Promise<void> {
    await sleep(SETTLE_MS);
    if (this.loading) await this.waitForLoad();
  }

  private markLoaded(): void {
    this.loading = false;
    const waiters = this.loadWaiters;
    this.loadWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private async waitForLoad(): Promise<void> {
    if (!this.loading) return;
    const timeout = this.options.loadTimeoutMs ?? 15_000;
    await Promise.race([
      new Promise<void>((resolve) => this.loadWaiters.push(resolve)),
      sleep(timeout).then(() => {
        // Slow pages: carry on with what has loaded so far rather than failing the step.
        this.markLoaded();
      }),
    ]);
  }
}

/** Accept "example.com" as well as full URLs. */
export function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

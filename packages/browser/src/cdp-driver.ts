import { COOKIES_REFUSED_SCRIPT, REFUSE_COOKIES_SCRIPT, type CookieRefusal } from './consent';
import { KEY_DEFINITIONS, type KeyName } from './keys';
import { buildSnapshot, type AXNode, type BuildSnapshotOptions, type PageLayout } from './snapshot';
import type {
  BrowserDriver,
  CdpTransport,
  PageSnapshot,
  PointerState,
  PointerSurface,
  PointTarget,
  ScrollDirection,
  SnapshotElement,
  TypeOptions,
  ViewRect,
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

/** Chromium scrolls about 100 px per wheel notch of 3 lines. */
const WHEEL_LINE_PX = 40;
/** Two presses this close in time and space make a double click. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 5;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The visible pointer: an arrow in a closed shadow root that ignores pointer events and is hidden
 * from the accessibility tree, so it changes neither what the page receives nor the snapshot.
 */
const CURSOR_SCRIPT = `(point) => {
  const id = '__autobrowse_pointer';
  let host = document.getElementById(id);
  if (!point) { host?.remove(); return; }
  if (!host) {
    host = document.createElement('div');
    host.id = id;
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<svg width="16" height="24" viewBox="0 0 16 24" style="display:block;pointer-events:none"><path d="M1 1 L1 18 L5 14 L8 21 L11 20 L8 13 L13 13 Z" fill="#fff" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  }
  if (!host.isConnected) document.documentElement.appendChild(host);
  host.style.transform = 'translate(' + (point.x - 1) + 'px,' + (point.y - 1) + 'px)';
}`;

/** The nearest control under a point: its role and an accessible-ish name. */
const DESCRIBE_POINT_SCRIPT = `(x, y) => {
  let node = document.elementFromPoint(x, y);
  if (!node) return null;
  const control = node.closest('a,button,input,select,textarea,summary,label,[role],[onclick],[tabindex]') || node;
  const tag = control.tagName.toLowerCase();
  const implicit = { a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button', label: 'label' };
  let role = control.getAttribute('role') || implicit[tag] || (tag === 'input' ? (['button','submit','reset'].includes(control.type) ? 'button' : control.type === 'checkbox' ? 'checkbox' : 'textbox') : tag);
  const text = (control.getAttribute('aria-label') || control.innerText || control.value || control.title || control.alt || '').replace(/\\s+/g, ' ').trim();
  const link = control.closest('a[href]');
  return link ? { role, name: text.slice(0, 120), href: link.href } : { role, name: text.slice(0, 120) };
}`;

/**
 * Called on a native drop-down list, or on one of its options (small models often name the option
 * rather than the list): chooses the option whose label or value is `wanted`, the way a user's
 * choice would, so frameworks see the change. Returns false for anything else.
 */
const SELECT_OPTION_SCRIPT = `function (wanted) {
  const list = this instanceof HTMLOptionElement ? this.closest('select') : this;
  if (!(list instanceof HTMLSelectElement)) return false;
  const norm = (s) => s.trim().toLowerCase();
  const option = [...list.options].find(
    (o) => norm(o.label) === norm(wanted) || norm(o.value) === norm(wanted),
  );
  if (!option) throw new Error('No option "' + wanted + '". Options: ' +
    [...list.options].map((o) => o.label).join(', '));
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(list, option.value);
  list.dispatchEvent(new Event('input', { bubbles: true }));
  list.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}`;

/**
 * Called on an element with the point a click would land on: describes the dialog or fixed banner
 * that covers the element there, or returns null when the click would reach it. Small models keep
 * clicking links behind a cookie dialog; telling them why nothing happens lets them close it first.
 */
const COVERED_BY_SCRIPT = `function (x, y) {
  if (window !== window.top) return null;
  const parentOf = (n) => n.parentElement || (n.getRootNode() instanceof ShadowRoot ? n.getRootNode().host : null);
  const inside = (ancestor, n) => { for (; n; n = parentOf(n)) if (n === ancestor) return true; return false; };
  let hit = document.elementFromPoint(x, y);
  while (hit && hit.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (!hit || inside(this, hit)) return null;
  const DIALOG = '[role=dialog],[role=alertdialog],[aria-modal=true],dialog';
  for (let node = hit; node && node !== document.body && node !== document.documentElement; node = parentOf(node)) {
    if (inside(node, this)) return null; // an ancestor of the target, such as its label
    const dialog = node.matches(DIALOG);
    const position = getComputedStyle(node).position;
    if (!dialog && position !== 'fixed' && position !== 'sticky') continue;
    const box = dialog ? node : node.querySelector(DIALOG) || node;
    const labelledBy = box.getAttribute('aria-labelledby');
    const title = (box.getAttribute('aria-label') ||
      (labelledBy && document.getElementById(labelledBy)?.innerText) ||
      box.querySelector('h1,h2,h3')?.innerText || box.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    const kind = dialog || box !== node ? 'a dialog' : 'a banner';
    return title ? kind + ' ("' + title + '")' : kind;
  }
  return null;
}`;

/**
 * BrowserDriver over the Chrome DevTools Protocol (ADR-002). Works with any `CdpTransport`
 * attached to one page: Electron's `webContents.debugger` or a Playwright `CDPSession`.
 */
export class CdpDriver implements BrowserDriver, PointerSurface {
  private elements = new Map<number, SnapshotElement>();
  private mainFrameId: string | undefined;
  private loading = false;
  private loadWaiters: (() => void)[] = [];
  private initialized = false;
  private pointerState: PointerState = { x: 0, y: 0, left: false, right: false };
  private lastPress: { at: number; x: number; y: number; count: number } | null = null;
  /** Default script context of each frame of this page, to look for cookie banners in frames. */
  private frameContexts = new Map<string, number>();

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
    this.cdp.on('Runtime.executionContextCreated', (params) => {
      const { context } = params as {
        context: { id: number; auxData?: { frameId?: string; isDefault?: boolean } };
      };
      if (context.auxData?.isDefault && context.auxData.frameId) {
        this.frameContexts.set(context.auxData.frameId, context.id);
      }
    });
    this.cdp.on('Runtime.executionContextDestroyed', (params) => {
      const id = (params as { executionContextId: number }).executionContextId;
      for (const [frame, context] of this.frameContexts) {
        if (context === id) this.frameContexts.delete(frame);
      }
    });
    this.cdp.on('Runtime.executionContextsCleared', () => this.frameContexts.clear());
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
    let built = buildSnapshot(nodes, this.options.snapshot);
    // Too long for one snapshot: keep what is on screen rather than the top of the page.
    if (built.omittedLines > 0) {
      const layout = await this.pageLayout().catch(() => undefined);
      if (layout) built = buildSnapshot(nodes, { ...this.options.snapshot, layout });
    }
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
    // An option of a native drop-down list has no box of its own: choose it instead.
    const option = await this.callOn<string | null>(
      element,
      'function () { return this instanceof HTMLOptionElement && this.closest("select") ? this.label : null; }',
    ).catch(() => null);
    if (option !== null) {
      await this.callOn(element, SELECT_OPTION_SCRIPT, [option]);
      await this.settle();
      return;
    }
    const point = await this.centerOf(element);
    if (point) {
      await this.assertReachable(ref, element, point);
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
    const point = await this.centerOf(element); // also scrolls it into view
    if (point) await this.assertReachable(ref, element, point);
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
    const ok = await this.callOn<boolean>(element, SELECT_OPTION_SCRIPT, [value]);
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

  /**
   * Close a cookie banner by refusing optional cookies, in the page or one of its same-process
   * frames. Waits up to `waitMs` for a banner to appear (consent scripts often load after the
   * page). Returns what was clicked, or null when no banner with a refuse button was found.
   */
  async refuseCookies(options: { waitMs?: number } = {}): Promise<CookieRefusal | null> {
    await this.init();
    const deadline = Date.now() + (options.waitMs ?? 0);
    for (;;) {
      const found = await this.refuseCookiesOnce();
      if (found) {
        // Some banners save the choice on their server before closing (about a second on
        // Instagram): wait for the button to go, so the next snapshot no longer shows it.
        const closeBy = Date.now() + 4000;
        while (Date.now() < closeBy) {
          await sleep(200);
          const gone = await this.cdp
            .send<EvaluateResult<boolean>>('Runtime.evaluate', {
              expression: COOKIES_REFUSED_SCRIPT,
              returnByValue: true,
              ...(found.contextId === undefined ? {} : { contextId: found.contextId }),
            })
            .then((response) => response.result.value !== false)
            .catch(() => true); // the frame or page went away: the banner with it
          if (gone) break;
        }
        await this.settle();
        return found.refusal;
      }
      if (Date.now() >= deadline) return null;
      await sleep(200);
    }
  }

  // ── pixel-level access, for the Dexter mouse model ──────────────────────

  async viewportSize(): Promise<{ width: number; height: number }> {
    await this.init();
    const { width, height } = await this.evaluate<{ width: number; height: number }>(
      '({ width: innerWidth, height: innerHeight })',
    );
    return { width, height };
  }

  async captureJpeg(rect: ViewRect, quality: number): Promise<Uint8Array> {
    await this.init();
    const scale = await this.evaluate<number>('devicePixelRatio');
    // Clip coordinates count from the top of the document, not of the viewport.
    const scroll = await this.evaluate<{ x: number; y: number }>('({ x: scrollX, y: scrollY })');
    const { data } = await this.cdp.send<{ data: string }>('Page.captureScreenshot', {
      format: 'jpeg',
      quality,
      clip: {
        x: rect.x + scroll.x,
        y: rect.y + scroll.y,
        width: rect.w,
        height: rect.h,
        scale: 1 / scale,
      },
    });
    return new Uint8Array(Buffer.from(data, 'base64'));
  }

  async pointer(state: PointerState): Promise<void> {
    await this.init();
    const previous = this.pointerState;
    const buttons = (s: PointerState) => (s.left ? 1 : 0) | (s.right ? 2 : 0);
    const at = { x: state.x, y: state.y };
    if (state.x !== previous.x || state.y !== previous.y) {
      const held = previous.left ? 'left' : previous.right ? 'right' : 'none';
      await this.cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        ...at,
        button: held,
        buttons: buttons(previous),
      });
    }
    for (const button of ['left', 'right'] as const) {
      if (state[button] === previous[button]) continue;
      const next = { ...this.pointerState, [button]: state[button] };
      let clickCount: number;
      if (state[button]) {
        const now = Date.now();
        const last = this.lastPress;
        clickCount =
          last &&
          now - last.at < DOUBLE_CLICK_MS &&
          Math.abs(last.x - state.x) <= DOUBLE_CLICK_PX &&
          Math.abs(last.y - state.y) <= DOUBLE_CLICK_PX
            ? last.count + 1
            : 1;
        this.lastPress = { at: now, x: state.x, y: state.y, count: clickCount };
      } else {
        clickCount = this.lastPress?.count ?? 1;
      }
      await this.cdp.send('Input.dispatchMouseEvent', {
        type: state[button] ? 'mousePressed' : 'mouseReleased',
        ...at,
        button,
        buttons: buttons(next),
        clickCount,
      });
      this.pointerState = next;
    }
    if (state.wheelLines) {
      await this.cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        ...at,
        deltaX: 0,
        deltaY: -state.wheelLines * WHEEL_LINE_PX,
      });
    }
    this.pointerState = { x: state.x, y: state.y, left: state.left, right: state.right };
  }

  async showCursor(point: { x: number; y: number } | null): Promise<void> {
    await this.init();
    await this.evaluate(`(${CURSOR_SCRIPT})(${JSON.stringify(point)})`).catch(() => undefined);
  }

  async describePoint(x: number, y: number): Promise<PointTarget | null> {
    await this.init();
    return this.evaluate<PointTarget | null>(
      `(${DESCRIBE_POINT_SCRIPT})(${Number(x)}, ${Number(y)})`,
    );
  }

  // ── internals ────────────────────────────────────────────────────────────

  /** Where every laid-out node of the main document is, and which part of it is on screen. */
  private async pageLayout(): Promise<PageLayout | undefined> {
    const { documents } = await this.cdp.send<{
      documents: {
        nodes: { backendNodeId?: number[] };
        layout: { nodeIndex: number[]; bounds: number[][] };
      }[];
    }>('DOMSnapshot.captureSnapshot', { computedStyles: [] });
    const main = documents[0];
    if (!main) return undefined;
    const ids = main.nodes.backendNodeId ?? [];
    const boxes = new Map<number, { top: number; bottom: number }>();
    main.layout.nodeIndex.forEach((nodeIndex, i) => {
      const id = ids[nodeIndex];
      const bounds = main.layout.bounds[i];
      if (id !== undefined && bounds && bounds.length >= 4) {
        boxes.set(id, { top: bounds[1]!, bottom: bounds[1]! + bounds[3]! });
      }
    });
    const view = await this.evaluate<{ y: number; h: number }>('({ y: scrollY, h: innerHeight })');
    return { boxes, viewportTop: view.y, viewportBottom: view.y + view.h };
  }

  private async refuseCookiesOnce(): Promise<{
    refusal: CookieRefusal;
    contextId: number | undefined;
  } | null> {
    const main =
      this.mainFrameId === undefined ? undefined : this.frameContexts.get(this.mainFrameId);
    const others = [...this.frameContexts.entries()]
      .filter(([frame]) => frame !== this.mainFrameId)
      .map(([, context]) => context);
    // The main frame first; `undefined` evaluates in the page's default context.
    for (const contextId of [main, ...others]) {
      try {
        const response = await this.cdp.send<EvaluateResult<CookieRefusal | null>>(
          'Runtime.evaluate',
          {
            expression: REFUSE_COOKIES_SCRIPT,
            returnByValue: true,
            ...(contextId === undefined ? {} : { contextId }),
          },
        );
        const refusal = response.result.value;
        if (!response.exceptionDetails && refusal) return { refusal, contextId };
      } catch {
        // The frame went away between listing and evaluating: skip it.
      }
    }
    return null;
  }

  private requireElement(ref: number): SnapshotElement {
    const element = this.elements.get(ref);
    if (!element) {
      throw new Error(
        `There is no element [${ref}] in the latest snapshot. Look at the page again.`,
      );
    }
    return element;
  }

  /** Fail, without acting, when a dialog or a fixed banner covers the element at `point`. */
  private async assertReachable(
    ref: number,
    element: SnapshotElement,
    point: { x: number; y: number },
  ): Promise<void> {
    const cover = await this.callOn<string | null>(element, COVERED_BY_SCRIPT, [
      point.x,
      point.y,
    ]).catch(() => null);
    if (cover) {
      throw new Error(
        `Not done: [${ref}] is covered by ${cover}. Answer or close it first, then try again.`,
      );
    }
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

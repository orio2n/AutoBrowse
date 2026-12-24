import { COOKIES_REFUSED_SCRIPT, REFUSE_COOKIES_SCRIPT, type CookieRefusal } from './consent';
import { KEY_DEFINITIONS, type KeyName } from './keys';
import {
  FIND_SIGN_IN_SCRIPT,
  focusFieldScript,
  formTakes,
  SIGN_IN_CHALLENGE_SCRIPT,
  signInPageScript,
  SUBMIT_SIGN_IN_SCRIPT,
  type SignInCredentials,
  type SignInForm,
  type SignInResult,
} from './sign-in';
import { readPageDom, PAGE_DOM_STYLES, type DomSnapshot, type PageDom } from './page-dom';
import { buildSnapshot, type AXNode, type BuildSnapshotOptions } from './snapshot';
import type {
  BrowserDriver,
  CdpTransport,
  PageSnapshot,
  PointerState,
  PointerSurface,
  PointTarget,
  ScrollDirection,
  SiteRefusal,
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

interface NetworkRequest {
  requestId: string;
  type?: string;
  frameId?: string;
  request: { method: string };
}

interface NetworkResponse {
  requestId: string;
  type?: string;
  frameId?: string;
  response: { status: number; headers: Record<string, string> };
}

/** What a site answered to the last request for a page. */
interface SiteAnswer {
  id: string;
  status: number;
  method: string;
  retryAfter?: string;
}

interface FrameTree {
  frame: { id: string };
  childFrames?: FrameTree[];
}

const SETTLE_MS = 150;
/** Frames read with a page; past that, they are mostly ads. */
const MAX_FRAMES = 8;

const stringOf = (value: { value?: unknown } | undefined) => String(value?.value ?? '');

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

/** File fields of the page and of its shadow roots that can be used. */
const FILE_FIELDS_SCRIPT = `() => {
  const found = [];
  const look = (root) => {
    for (const node of root.querySelectorAll('*')) {
      if (node instanceof HTMLInputElement && node.type === 'file' && !node.disabled) found.push(node);
      if (node.shadowRoot) look(node.shadowRoot);
    }
  };
  look(document);
  return found;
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
  /** Method of the last page request, and what the site answered to it. */
  private pageRequest: { id: string; method: string } | undefined;
  private pageAnswer: SiteAnswer | undefined;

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
    this.cdp.on('Network.requestWillBeSent', (params) => {
      const { requestId, type, frameId, request } = params as NetworkRequest;
      if (type === 'Document' && frameId === this.mainFrameId) {
        this.pageRequest = { id: requestId, method: request.method };
      }
    });
    this.cdp.on('Network.responseReceived', (params) => {
      const { requestId, type, frameId, response } = params as NetworkResponse;
      if (type !== 'Document' || frameId !== this.mainFrameId) return;
      const retryAfter = Object.entries(response.headers).find(
        ([name]) => name.toLowerCase() === 'retry-after',
      )?.[1];
      const known = this.pageRequest?.id === requestId ? this.pageRequest : undefined;
      this.pageAnswer = {
        id: requestId,
        status: response.status,
        method: known?.method ?? '',
        ...(retryAfter ? { retryAfter } : {}),
      };
    });
    await this.cdp.send('Page.enable');
    // Only statuses and headers are read: do not let it keep the content of pages.
    await this.cdp.send('Network.enable', { maxTotalBufferSize: 1_000_000 });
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
    await this.waitUntilDrawn(4000);
  }

  async snapshot(): Promise<PageSnapshot> {
    await this.init();
    const { nodes, dom, options } = await this.readPage();
    let built = buildSnapshot(nodes, options);
    // Too long for one snapshot: keep what is on screen rather than the top of the page.
    if (built.omittedLines > 0 && dom) {
      const view = await this.evaluate<{ y: number; h: number }>(
        '({ y: scrollY, h: innerHeight })',
      );
      const layout = { boxes: dom.boxes, viewportTop: view.y, viewportBottom: view.y + view.h };
      built = buildSnapshot(nodes, { ...options, layout });
    }
    this.elements = built.elements;
    const { url, title } = await this.evaluate<{ url: string; title: string }>(
      '({ url: location.href, title: document.title })',
    );
    const header = `Page: ${title || '(untitled)'} — ${url}`;
    const text = built.text
      ? `${header}\n${built.text}`
      : `${header}\n(the page has no readable content)`;
    return {
      url,
      title,
      text,
      elements: built.elements,
      tokens: Math.ceil(text.length / 4),
      omittedLines: built.omittedLines,
    };
  }

  element(ref: number): SnapshotElement | undefined {
    return this.elements.get(ref);
  }

  /** The controls of the page as a snapshot names them. The refs of the last snapshot stay valid. */
  async controls(): Promise<SnapshotElement[]> {
    const { nodes, options } = await this.readPage();
    return [...buildSnapshot(nodes, options).elements.values()];
  }

  async click(ref: number, options: { refuseFilePicker?: boolean } = {}): Promise<void> {
    if (options.refuseFilePicker) {
      if (await this.catchFilePicker(() => this.click(ref))) {
        throw new Error(
          `Not done: [${ref}] asks for files of this PC. Use upload with files of a folder; without a folder, ask the user to do it.`,
        );
      }
      return;
    }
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
    // A native drop-down list takes a choice, not text.
    if (await this.callOn<boolean>(element, SELECT_OPTION_SCRIPT, [text])) {
      await this.settle();
      return;
    }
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

  async scroll(direction: ScrollDirection, ref?: number): Promise<boolean> {
    const sign = direction === 'down' ? 1 : -1;
    // Many web apps scroll a panel rather than the page: without a ref, use the largest one.
    const scrollPage = `(() => {
      const step = (el, height) => {
        const before = el.scrollTop;
        el.scrollBy({ top: ${sign} * Math.round(height * 0.8), behavior: 'instant' });
        return Math.abs(el.scrollTop - before) > 1;
      };
      const page = document.scrollingElement || document.documentElement;
      if (step(page, innerHeight)) return true;
      const area = (el) => el.clientWidth * el.clientHeight;
      const panels = [...document.querySelectorAll('body *')]
        .filter((el) => el.scrollHeight > el.clientHeight + 4 && area(el) > innerWidth * innerHeight * 0.2 &&
          /(auto|scroll)/.test(getComputedStyle(el).overflowY))
        .sort((a, b) => area(b) - area(a));
      return panels.some((el) => step(el, el.clientHeight));
    })()`;
    let moved: boolean;
    if (ref === undefined) {
      moved = await this.evaluate<boolean>(scrollPage);
    } else {
      moved = await this.callOn<boolean>(
        this.requireElement(ref),
        // Small models name any element of the page: only a box that scrolls is scrolled itself.
        `function () {
          let box = this;
          while (box && box !== document.body && box !== document.documentElement) {
            if (box.scrollHeight > box.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(box).overflowY)) {
              const before = box.scrollTop;
              box.scrollBy({ top: ${sign} * Math.round(box.clientHeight * 0.8), behavior: 'instant' });
              if (Math.abs(box.scrollTop - before) > 1) return true;
            }
            box = box.parentElement;
          }
          return ${scrollPage};
        }`,
      );
    }
    await sleep(SETTLE_MS);
    return moved;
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

  async upload(paths: readonly string[], ref?: number): Promise<void> {
    let field: { backendNodeId: number } | { objectId: string } | undefined;
    if (ref !== undefined) {
      const element = this.requireElement(ref);
      const isField = await this.callOn<boolean>(
        element,
        'function () { return this instanceof HTMLInputElement && this.type === "file"; }',
      );
      if (isField) field = { backendNodeId: element.backendNodeId };
      else {
        const opened = await this.catchFilePicker(() => this.click(ref));
        if (opened) field = { backendNodeId: opened };
      }
    }
    if (!field) {
      // Styled uploaders hide their field: it still takes files, as a drop on the page would.
      const fields = await this.fileFields();
      if (fields !== 1) {
        throw new Error(
          fields === 0
            ? 'Not done: nothing here takes files yet. Open the part of the page that adds a photo or a file first.'
            : 'Not done: this page has several file fields. Name the button of the right one with ref.',
        );
      }
      const { result } = await this.cdp.send<EvaluateResult<unknown>>('Runtime.evaluate', {
        expression: `(${FILE_FIELDS_SCRIPT})()[0]`,
      });
      const { objectId } = result as RemoteObject;
      if (!objectId) throw new Error('Not done: the file field is gone. Look at the page again.');
      field = { objectId };
    }

    const { object } =
      'objectId' in field
        ? { object: field }
        : await this.cdp.send<{ object: RemoteObject }>('DOM.resolveNode', field);
    const { result } = await this.cdp.send<EvaluateResult<{ multiple: boolean; accept: string }>>(
      'Runtime.callFunctionOn',
      {
        objectId: object.objectId,
        functionDeclaration:
          'function () { return { multiple: this.multiple, accept: this.accept }; }',
        returnByValue: true,
      },
    );
    const { multiple = false, accept = '' } = result.value ?? {};
    // A person's file picker would not even show these files.
    const unfit = paths.filter((path) => !acceptsFile(accept, path));
    if (unfit.length > 0) {
      const names = unfit.map((path) => path.replace(/^.*[\\/]/, '')).slice(0, 5);
      throw new Error(`Not done: this field only takes ${accept}, not ${names.join(', ')}.`);
    }
    if (paths.length > 1 && !multiple) {
      throw new Error('Not done: this field takes one file at a time. Upload them one by one.');
    }
    await this.cdp.send('DOM.setFileInputFiles', { files: [...paths], ...field });
    await this.settle();
  }

  async fileFields(): Promise<number> {
    return this.evaluate<number>(`(${FILE_FIELDS_SCRIPT})().length`);
  }

  /**
   * Do something that may open the system's file picker, without letting it open. Resolves with the
   * file field that asked for it, if one did.
   */
  private async catchFilePicker(act: () => Promise<void>): Promise<number | undefined> {
    let field: number | undefined;
    const onOpened = (params: unknown) => {
      field = (params as { backendNodeId?: number }).backendNodeId;
    };
    this.cdp.on('Page.fileChooserOpened', onOpened);
    await this.cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
    try {
      await act();
      return field;
    } finally {
      this.cdp.off('Page.fileChooserOpened', onOpened);
      await this.cdp
        .send('Page.setInterceptFileChooserDialog', { enabled: false })
        .catch(() => undefined);
    }
  }

  async pageText(): Promise<string> {
    return this.evaluate<string>('document.body ? document.body.innerText : ""');
  }

  async pageStatus(): Promise<number | undefined> {
    const status = await this.evaluate<number>(
      'performance.getEntriesByType("navigation")[0]?.responseStatus ?? 0',
    );
    return status || undefined;
  }

  async refusal(): Promise<SiteRefusal | null> {
    const answer = this.pageAnswer;
    const status = answer?.status;
    if (!answer || (status !== 403 && status !== 429 && status !== 503)) return null;
    // The answer may not be the page shown: a download, or a page left with "back".
    if ((await this.pageStatus()) !== status) return null;
    const retryAfterMs = answer.retryAfter ? retryDelay(answer.retryAfter) : undefined;
    return {
      id: answer.id,
      status,
      reloadable: answer.method === 'GET',
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    };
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

  async hasSignInForm(options: { waitMs?: number; login?: string } = {}): Promise<boolean> {
    await this.init();
    // A lone password field may confirm something sensitive rather than sign in.
    const wanted = (form: SignInForm) => form.username && formTakes(form, options.login);
    return (await this.findSignInForm(options.waitMs ?? 0, wanted)) !== null;
  }

  async onSignInPage(): Promise<boolean> {
    await this.init();
    return (await this.evaluate<object | null>(signInPageScript(false)).catch(() => null)) !== null;
  }

  async openSignInForm(options: { login?: string } = {}): Promise<boolean> {
    await this.init();
    const tried: string[] = [];
    // "Use phone, email or username", then "Log in with email": two choices at most, usually.
    for (let hop = 0; hop < 4; hop++) {
      if (await this.hasSignInForm({ ...options, waitMs: hop === 0 ? 0 : 2500 })) return true;
      const page = await this.evaluate<{ pressed: string | null } | null>(
        signInPageScript(true, tried),
      ).catch(() => null);
      if (!page?.pressed) return false;
      tried.push(page.pressed);
      await this.settle();
    }
    return false;
  }

  /**
   * Sign in with the form on the page, once: a wrong password is never sent twice, so an account
   * does not get locked. Handles both fields on one page and the login first, then the password.
   */
  async signIn(credentials: SignInCredentials): Promise<SignInResult | null> {
    await this.init();
    const { site, username, password } = credentials;
    let form = await this.findSignInForm(0);
    if (!form?.username || !formTakes(form, username)) return null;

    if (form.step === 'username') {
      if (!(await this.fillField('username', username, site))) return { status: 'incomplete' };
      await this.submitSignIn();
      form = await this.findSignInForm(10_000, (found) => found.step === 'password');
      if (!form) {
        return { status: (await this.signInChallenge()) ? 'needs-user' : 'incomplete' };
      }
    }
    if (form.username && !(await this.fillField('username', username, site))) {
      return { status: 'incomplete' };
    }
    if (!(await this.fillField('password', password, site))) return { status: 'incomplete' };
    const sent = await this.submitSignIn();

    // Signed in once the form stays away: a page that reloads with an error shows it again.
    const deadline = Date.now() + 12_000;
    let away = 0;
    while (Date.now() < deadline) {
      await sleep(400);
      if (this.loading) await this.waitForLoad();
      const shown = await this.evaluate<SignInForm | null>(FIND_SIGN_IN_SCRIPT).catch(() => 'busy');
      away = shown === null ? away + 1 : 0;
      if (away >= 3) break;
    }
    if (await this.signInChallenge()) return { status: 'needs-user' };
    // A button that never became usable sent nothing: the site did not refuse the password.
    return { status: away >= 3 ? 'signed-in' : sent ? 'rejected' : 'incomplete' };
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

  /** What a snapshot is built from. */
  private async readPage(): Promise<{
    nodes: AXNode[];
    dom: PageDom | undefined;
    options: BuildSnapshotOptions;
  }> {
    const [nodes, dom] = await Promise.all([
      this.accessibilityTree(),
      this.pageDom().catch(() => undefined),
    ]);
    return {
      nodes,
      dom,
      options: { ...this.options.snapshot, ...(dom ? { extras: dom.extras } : {}) },
    };
  }

  /** Boxes, unmarked clickable elements and names of last resort, for the whole page. */
  private async pageDom(): Promise<PageDom | undefined> {
    return readPageDom(
      await this.cdp.send<DomSnapshot>('DOMSnapshot.captureSnapshot', {
        computedStyles: PAGE_DOM_STYLES,
      }),
    );
  }

  /**
   * The accessibility tree of the page with the ones of its frames put in their place: sign-in
   * boxes, editors and payment forms often live in a frame. Frames of another site run in another
   * process and stay out of reach.
   */
  private async accessibilityTree(): Promise<AXNode[]> {
    const { nodes } = await this.cdp.send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree');
    const owners = nodes.filter((n) => stringOf(n.role) === 'Iframe' && !n.ignored);
    if (owners.length === 0) return nodes;
    const { frameTree } = await this.cdp.send<{ frameTree: FrameTree }>('Page.getFrameTree');
    const frames = (frameTree.childFrames ?? []).slice(0, MAX_FRAMES);
    const trees = await Promise.all(
      frames.map(async ({ frame }) => {
        try {
          const { backendNodeId } = await this.cdp.send<{ backendNodeId: number }>(
            'DOM.getFrameOwner',
            { frameId: frame.id },
          );
          const owner = owners.find((n) => n.backendDOMNodeId === backendNodeId);
          if (!owner) return [];
          const inner = await this.cdp.send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree', {
            frameId: frame.id,
          });
          const name = (id: string) => `${frame.id}:${id}`;
          const root = inner.nodes.find((n) => !n.parentId);
          if (!root) return [];
          owner.childIds = [name(root.nodeId)];
          return inner.nodes.map((n) => ({
            ...n,
            nodeId: name(n.nodeId),
            parentId: n.parentId ? name(n.parentId) : owner.nodeId,
            ...(n.childIds ? { childIds: n.childIds.map(name) } : {}),
          }));
        } catch {
          return []; // a frame of another process, or one that just went away
        }
      }),
    );
    return [...nodes, ...trees.flat()];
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

  private async findSignInForm(
    waitMs: number,
    wanted: (form: SignInForm) => boolean = () => true,
  ): Promise<SignInForm | null> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      // The page may be on its way to another one: look again.
      const form = await this.evaluate<SignInForm | null>(FIND_SIGN_IN_SCRIPT).catch(() => null);
      if (form && wanted(form)) return form;
      if (Date.now() >= deadline) return null;
      await sleep(200);
    }
  }

  /** Type into a field of the sign-in form; false when it cannot be done safely. */
  private async fillField(
    field: 'username' | 'password',
    value: string,
    site: string,
  ): Promise<boolean> {
    const focused = await this.evaluate<boolean>(focusFieldScript(field, site)).catch(() => false);
    if (!focused) return false;
    await this.cdp.send('Input.insertText', { text: value });
    return true;
  }

  /** Send the form. False when its button stayed disabled. */
  private async submitSignIn(): Promise<boolean> {
    // Some sites enable the button a moment after the last field is filled in.
    const deadline = Date.now() + 1500;
    let sent = true;
    for (;;) {
      const state = await this.evaluate<'sent' | 'wait' | 'none'>(SUBMIT_SIGN_IN_SCRIPT).catch(
        () => 'sent' as const, // the click left the page before it could answer
      );
      if (state === 'sent') break;
      if (state === 'none' || Date.now() >= deadline) {
        sent = state === 'none';
        await this.pressKey('Enter');
        break;
      }
      await sleep(100);
    }
    await this.settle();
    return sent;
  }

  private async signInChallenge(): Promise<boolean> {
    return this.evaluate<boolean>(SIGN_IN_CHALLENGE_SCRIPT).catch(() => false);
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
    await this.waitUntilDrawn(2000);
  }

  /**
   * Web apps draw their page after it has loaded: wait until it shows something and stops growing,
   * so a snapshot does not miss what is about to appear.
   */
  private async waitUntilDrawn(maxMs: number): Promise<void> {
    const deadline = Date.now() + maxMs;
    let last = '';
    let same = 0;
    while (Date.now() < deadline) {
      const [nodes, text] = await this.evaluate<[number, number]>(
        '[document.getElementsByTagName("*").length, (document.body?.innerText ?? "").trim().length]',
      ).catch((): [number, number] => [-1, 0]);
      const now = `${nodes} ${text}`;
      same = now === last ? same + 1 : 0;
      last = now;
      // An empty page gets the whole wait: something should come.
      if (same >= 2 && text > 0) return;
      await sleep(120);
    }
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

const FILE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
};

/** Whether a file field with this `accept` takes a file. Yes when its type is not known. */
export function acceptsFile(accept: string, path: string): boolean {
  const wanted = accept
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  const type = extension && FILE_TYPES[extension];
  if (wanted.length === 0 || !extension || !type) return true;
  return wanted.some(
    (part) =>
      part === '*/*' ||
      part === `.${extension}` ||
      part === type ||
      (part.endsWith('/*') && type.startsWith(part.slice(0, -1))),
  );
}

/** A Retry-After header, in seconds or as a date, in milliseconds from now. */
function retryDelay(header: string): number | undefined {
  const seconds = /^\s*\d+\s*$/.test(header)
    ? Number(header)
    : (Date.parse(header) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : undefined;
}

/** Accept "example.com" as well as full URLs. */
export function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

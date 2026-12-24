import type { CdpDriver } from './cdp-driver';
import { IN_CONSENT_PROMPT } from './consent';
import { SIGNING_IN_SCRIPT } from './sign-in';
import type { CdpTransport, SnapshotElement } from './types';

/**
 * Watches what the user does in the page (ADR-023): clicks, fields filled in, boxes and lists, and
 * Enter. Each action comes with its control named as a snapshot names it (role and accessible
 * name), so that a run finds it again.
 *
 * The listeners live in an isolated world: the page sees neither them nor what they report.
 */

/** The control an action was done on. */
export interface UsedControl {
  role: string;
  name: string;
  /** Position among the controls with the same role and name, when there are several. */
  nth?: number;
  /** False: the page went away before it could be read, and this is a guess from its code. */
  known: boolean;
}

export type UserAction = {
  control: UsedControl;
  /** Address of the page it was done in. */
  page: string;
  /** Part of signing in: a run does that by itself, or asks the user. */
  signIn: boolean;
  /** In a cookie banner, or something that looks like one. */
  consent: boolean;
} & (
  | {
      type: 'click';
      /** For a box or a switch made by the site: whether it was on before. */
      was?: boolean;
      /** On a field to type in: it matters only if it opened something, such as a calendar. */
      field?: boolean;
    }
  | {
      type: 'fill';
      /** What the field holds now. For a box: "yes" or "no". */
      value: string;
      box?: boolean;
      /** Enter was pressed in it. */
      enter?: boolean;
    }
  /** A field whose value must not be kept. The value never leaves the page. */
  | { type: 'fill-secret'; secret: 'password' | 'other'; enter?: boolean }
  /** A field that no block can fill in: `what` is its type, such as "file" or "date". */
  | { type: 'unsupported'; what: string }
);

/** What the page script reports. `seen`: a control about to be used, to read it in time. */
type PageEvent = {
  el: number;
  role: string;
  name: string;
  page: string;
  signIn: boolean;
  consent: boolean;
} & (
  | { type: 'seen' }
  | { type: 'click'; was?: boolean; field?: boolean }
  | {
      type: 'fill';
      value?: string;
      secret?: 'password' | 'other';
      box?: boolean;
      enter?: boolean;
    }
  | { type: 'unsupported'; what: string }
);

const WORLD = 'autobrowse-recorder';
const BINDING = '__autobrowseRecord';
const KEY = `Symbol.for('autobrowse.recorder')`;

/** Fields whose value is never read, besides those of type "password". */
const PASSWORD_FIELD = /passw|passcode|pwd|mot.?de.?passe|\bmdp\b|contrase|senha|kennwort/i;
const PRIVATE_FIELD =
  /\bcc-|one-time-code|\botp\b|card.?(num|no\b)|num[eé]ro.?de.?carte|\bcvc|\bcvv|\bcsc\b|security.?code|\biban\b/i;

/** Runs in every document, in its own world. Kept as a string, like the other page scripts. */
const RECORDER_SCRIPT = `(() => {
  const KEY = ${KEY};
  if (globalThis[KEY]) return;
  const PASSWORD = new RegExp(${JSON.stringify(PASSWORD_FIELD.source)}, 'i');
  const PRIVATE = new RegExp(${JSON.stringify(PRIVATE_FIELD.source)}, 'i');
  const ROLES = ['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option',
    'checkbox', 'radio', 'switch', 'treeitem', 'combobox', 'textbox', 'searchbox'];
  const CONTROL = 'a[href],button,input,select,textarea,summary,label,' +
    '[contenteditable]:not([contenteditable=false]),' + ROLES.map((r) => '[role=' + r + ']').join();
  const BOX = '[role=checkbox],[role=switch],[role=menuitemcheckbox]';
  const TYPED = ['text', 'search', 'email', 'url', 'tel', 'password', 'number'];
  const PRESSED = ['button', 'submit', 'reset', 'image'];
  const INPUT_ROLES = { checkbox: 'checkbox', radio: 'radio', number: 'spinbutton', search: 'searchbox' };

  // The page rather than the frame, when the frame may know it.
  const address = () => {
    try { return top.location.href; } catch { return document.referrer || location.href; }
  };
  const attempt = (check) => { try { return Boolean(check()); } catch { return false; } };
  const signingIn = ${SIGNING_IN_SCRIPT};
  const inPrompt = (el) => {${IN_CONSENT_PROMPT}
    return inConsentPrompt(el);
  };

  const stopped = new AbortController();
  // Only what a person does: scripts of the page make events too.
  const on = (type, listener) => addEventListener(
    type,
    (event) => { if (event.isTrusted) listener(event); },
    { capture: true, passive: true, signal: stopped.signal },
  );
  const send = (event) => globalThis[${JSON.stringify(BINDING)}]?.(JSON.stringify(event));
  const clean = (text) => String(text || '').replace(/\\s+/g, ' ').trim().slice(0, 300);
  const pathOf = (event) =>
    event.composedPath().filter((node) => node instanceof Element).slice(0, 15);

  const isTyped = (el) => el.matches('textarea') ||
    (el.matches('input') && TYPED.includes(el.type)) ||
    Boolean(el.isContentEditable && !el.parentElement?.isContentEditable);
  const isField = (el) => el.matches('select,option') || isTyped(el) ||
    (el.matches('input') && !PRESSED.includes(el.type));
  const valueOf = (el) => ('value' in el ? el.value : el.innerText.replace(/\\n+$/, ''));

  // "Show the password" turns its field into a text field: it stays a password.
  const passwords = new WeakSet();
  const secretOf = (el) => {
    const about = [el.getAttribute('autocomplete'), el.getAttribute('name'), el.id,
      el.getAttribute('placeholder'), el.getAttribute('aria-label')].join(' ');
    if (PRIVATE.test(about)) return 'other';
    if (el.type === 'password' || PASSWORD.test(about)) passwords.add(el);
    return passwords.has(el) ? 'password' : undefined;
  };
  const contentOf = (el) => {
    const secret = secretOf(el);
    return secret ? { secret } : { value: valueOf(el) };
  };

  // What the control seems to be, in case the page goes away before it is read properly.
  const guess = (path) => {
    const el = path.find((node) => node.matches(CONTROL)) || path[0];
    const name = clean(el.getAttribute('aria-label')) || clean(el.labels?.[0]?.innerText) ||
      clean(isField(el) ? el.getAttribute('placeholder') : el.innerText || el.value) ||
      clean(el.getAttribute('title')) || clean(el.getAttribute('alt')) || clean(el.getAttribute('name'));
    const role = el.getAttribute('role') || (
      el.matches('a') ? 'link'
      : el.matches('select') ? 'combobox'
      : el.matches('input') ? (PRESSED.includes(el.type) ? 'button' : INPUT_ROLES[el.type] || 'textbox')
      : isTyped(el) ? 'textbox' : 'button');
    return { role, name };
  };

  const used = new Map();
  let count = 0;
  const remember = (path) => {
    const el = ++count;
    used.set(el, path);
    used.delete(el - 40);
    const control = {
      el,
      ...guess(path),
      page: address(),
      signIn: attempt(() => signingIn(path[0])),
      consent: attempt(() => inPrompt(path[0])),
    };
    send({ ...control, type: 'seen' });
    return control;
  };

  // The field being typed in. Its content is told once the user leaves it.
  let typing = null;
  const flush = () => {
    if (!typing) return;
    const { el, control } = typing;
    typing = null;
    send({ ...control, type: 'fill', ...contentOf(el) });
  };

  const usable = (path) => path.length > 0 &&
    (path.some((node) => node.matches(CONTROL)) || getComputedStyle(path[0]).cursor === 'pointer');
  let pressed = null;
  let enterAt = -Infinity;

  on('pointerdown', (event) => {
    const path = pathOf(event);
    if (typing && !path.includes(typing.el)) flush();
    pressed = null;
    // Read the control now: the click may leave the page.
    if (event.button === 0 && usable(path)) pressed = { target: path[0], control: remember(path) };
  });

  on('click', (event) => {
    const path = pathOf(event);
    if (!usable(path)) return;
    // Enter in a field presses the button of its form: the Enter is told already.
    if (event.detail === 0 && performance.now() - enterAt < 500) return;
    const nearest = path.find((node) => node.matches(CONTROL));
    // Boxes and lists are told when they change; a label acts for its field.
    const field = Boolean(nearest) && isTyped(nearest);
    if (nearest && isField(nearest) && !field) return;
    if (nearest?.matches('label') && nearest.control && isField(nearest.control)) return;
    if (!field) flush();
    const control = pressed?.target === path[0] ? pressed.control : remember(path);
    pressed = null;
    send({
      ...control,
      type: 'click',
      ...(field ? { field } : {}),
      ...(nearest?.matches(BOX) ? { was: nearest.getAttribute('aria-checked') === 'true' } : {}),
    });
  });

  on('focusin', (event) => {
    const field = pathOf(event).find(isTyped);
    if (field) secretOf(field);
  });

  on('input', (event) => {
    const path = pathOf(event);
    const at = path.findIndex(isTyped);
    if (at < 0 || typing?.el === path[at]) return;
    flush();
    typing = { el: path[at], control: remember(path.slice(at)) };
  });

  on('focusout', (event) => {
    if (typing && pathOf(event).includes(typing.el)) flush();
  });
  on('pagehide', flush);

  on('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const path = pathOf(event);
    const at = path.findIndex(isTyped);
    if (at < 0) return;
    const el = path[at];
    const content = contentOf(el);
    const tell = () => {
      const control = typing?.el === el ? typing.control : remember(path.slice(at));
      typing = null;
      send({ ...control, type: 'fill', ...content, enter: true });
    };
    if (el.matches('input')) {
      enterAt = performance.now();
      tell();
    } else if (content.value?.trim()) {
      // In a larger field, Enter starts a new line, or sends the message: the field is then empty.
      setTimeout(() => { if (!valueOf(el).trim()) tell(); }, 300);
    }
  });

  on('change', (event) => {
    const path = pathOf(event);
    const el = path[0];
    if (!el || !isField(el) || isTyped(el)) return;
    // Styled boxes hide the real one: its label then stands for it.
    const around = [el, ...(el.labels || []), ...path.slice(1)];
    if (el.matches('select')) {
      const [option] = el.selectedOptions;
      if (option) send({ ...remember(around), type: 'fill', value: clean(option.label) });
    } else if (el.type === 'checkbox') {
      send({ ...remember(around), type: 'fill', value: el.checked ? 'yes' : 'no', box: true });
    } else if (el.type === 'radio') {
      send({ ...remember(around), type: 'click' });
    } else {
      send({ ...remember(around), type: 'unsupported', what: el.type });
    }
  });

  globalThis[KEY] = {
    path: (el) => used.get(el) || [],
    stop: () => {
      flush();
      stopped.abort();
      delete globalThis[KEY];
    },
  };
})()`;

export class PageRecorder {
  private listener: ((action: UserAction) => void) | undefined;
  private script: string | undefined;
  /** The recorder's world in each document of the page. */
  private readonly contexts = new Set<number>();
  /** Controls being read, by document and number. */
  private readonly controls = new Map<string, Promise<UsedControl>>();
  /** Actions are told in the order they were done, however long each control takes to read. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly cdp: CdpTransport,
    private readonly driver: Pick<CdpDriver, 'init' | 'controls'>,
  ) {
    cdp.on('Runtime.executionContextCreated', (params) => {
      const { context } = params as { context: { id: number; name: string } };
      if (context.name === WORLD) this.contexts.add(context.id);
    });
    cdp.on('Runtime.executionContextDestroyed', (params) => {
      this.contexts.delete((params as { executionContextId: number }).executionContextId);
    });
    cdp.on('Runtime.executionContextsCleared', () => this.contexts.clear());
    cdp.on('Runtime.bindingCalled', (params) => {
      const call = params as { name: string; payload: string; executionContextId: number };
      if (call.name === BINDING) this.onEvent(call.executionContextId, call.payload);
    });
  }

  /** Tell `listener` what the user does, on this page and the next ones, until `stop`. */
  async start(listener: (action: UserAction) => void): Promise<void> {
    await this.driver.init();
    this.controls.clear();
    this.listener = listener;
    try {
      await this.cdp.send('Runtime.addBinding', { name: BINDING, executionContextName: WORLD });
      const { identifier } = await this.cdp.send<{ identifier: string }>(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: RECORDER_SCRIPT, worldName: WORLD, runImmediately: true },
      );
      this.script = identifier;
    } catch (error) {
      this.listener = undefined;
      throw error;
    }
  }

  /** Resolves once everything done so far was told, the field being typed in included. */
  async stop(): Promise<void> {
    if (!this.listener) return;
    const quietly = (method: string, params: Record<string, unknown>) =>
      this.cdp.send(method, params).catch(() => undefined);
    await Promise.all(
      [...this.contexts].map((contextId) =>
        quietly('Runtime.evaluate', { expression: `globalThis[${KEY}]?.stop()`, contextId }),
      ),
    );
    if (this.script) {
      await quietly('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.script });
    }
    await quietly('Runtime.removeBinding', { name: BINDING });
    this.script = undefined;
    await this.queue;
    this.listener = undefined;
    this.controls.clear();
  }

  private onEvent(contextId: number, payload: string): void {
    if (!this.listener) return;
    const event = JSON.parse(payload) as PageEvent;
    const key = `${contextId}:${event.el}`;
    const control = this.controls.get(key) ?? this.read(contextId, event);
    this.controls.set(key, control);
    if (event.type === 'seen') return;
    this.queue = this.queue.then(async () => {
      const action = toAction(event, await control);
      try {
        this.listener?.(action);
      } catch (error) {
        console.warn('[recorder] an action could not be kept:', error);
      }
    });
  }

  /** Name a control as a snapshot does: the closest element of its path that the snapshot has. */
  private async read(contextId: number, event: PageEvent): Promise<UsedControl> {
    const guess: UsedControl = { role: event.role, name: event.name, known: false };
    try {
      // First where it is, which takes a moment, then the whole page, which may take longer than
      // the click needs to leave it.
      const path = await this.pathIds(contextId, event.el);
      const all = await this.driver.controls();
      return controlAt(path, all) ?? guess;
    } catch {
      return guess; // the page went away
    }
  }

  /** DOM ids of an element and what holds it, from the inside out. */
  private async pathIds(contextId: number, el: number): Promise<number[]> {
    const objectGroup = `${WORLD}-${contextId}-${el}`;
    const { result } = await this.cdp.send<{ result: { objectId?: string } }>('Runtime.evaluate', {
      expression: `globalThis[${KEY}]?.path(${el})`,
      contextId,
      objectGroup,
    });
    if (!result.objectId) return [];
    const { result: items } = await this.cdp.send<{
      result: { name: string; value?: { objectId?: string } }[];
    }>('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
    const ids = await Promise.all(
      items
        .filter((item) => /^\d+$/.test(item.name) && item.value?.objectId)
        .map(async (item) => {
          const { node } = await this.cdp.send<{ node: { backendNodeId: number } }>(
            'DOM.describeNode',
            { objectId: item.value!.objectId },
          );
          return node.backendNodeId;
        }),
    );
    void this.cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => undefined);
    return ids;
  }
}

function controlAt(
  path: readonly number[],
  all: readonly SnapshotElement[],
): UsedControl | undefined {
  for (const id of path) {
    const element = all.find((e) => e.backendNodeId === id);
    if (!element) continue;
    const { role, name } = element;
    const same = all.filter((e) => e.role === role && e.name === name);
    return { role, name, known: true, ...(same.length > 1 ? { nth: same.indexOf(element) } : {}) };
  }
  return undefined;
}

function toAction(event: Exclude<PageEvent, { type: 'seen' }>, control: UsedControl): UserAction {
  const { page, signIn, consent } = event;
  const about = { control, page, signIn, consent };
  switch (event.type) {
    case 'click':
      return {
        ...about,
        type: 'click',
        ...(event.was === undefined ? {} : { was: event.was }),
        ...(event.field ? { field: true } : {}),
      };
    case 'unsupported':
      return { ...about, type: 'unsupported', what: event.what };
    case 'fill': {
      const enter = event.enter ? { enter: true } : {};
      return event.secret
        ? { ...about, type: 'fill-secret', secret: event.secret, ...enter }
        : {
            ...about,
            type: 'fill',
            value: event.value ?? '',
            ...(event.box ? { box: true } : {}),
            ...enter,
          };
    }
  }
}

import { isRejectLabel, normalizeLabel, saysSignIn, type UserAction } from '@autobrowse/browser';
import { acceptsCookies } from './cookies';
import type { RecordedTarget } from './recording';
import { placeholder } from './secrets';
import type { Task } from './tasks';

/**
 * Demonstrations (ADR-023): what the user did by hand in the browser, written as blocks. No model
 * is involved: each block keeps the control that was used, by role and name, so a run goes straight
 * to it. What a run does by itself (cookies, signing in) and what no block can do is left out, and
 * said in the notes.
 */

export interface DemonstratedBlock {
  task: Extract<Task, { kind: 'open' | 'fill' | 'click' }>;
  /** The controls used, by the words the block has for them. */
  targets: Record<string, RecordedTarget>;
}

export interface DemonstrationOptions {
  /** Hide the stored secrets a text may hold. */
  mask?: (text: string) => string;
  /** Name of the stored secret to type in a password field of this page, if it is clear which. */
  secretFor?: (page: string) => string | undefined;
}

/** Blocks an automation may have. */
export const MAX_BLOCKS = 60;
/** Fields a "Fill in" block may have. */
const MAX_FIELDS = 30;
const MAX_WORDS = 100;
const MAX_VALUE = 2000;

/** Buttons of pop-ups that will not always be there. */
const CLOSES =
  /^(close|dismiss|skip|no,? thanks?|not now|maybe later|later|got it|fermer|non,? merci|plus tard|pas maintenant|ignorer|passer|cerrar|ahora no|schließen|nicht jetzt|chiudi|non ora|fechar|agora não)$/;
const CROSS = /^[×✕✖⨯xX]$/;

type Control = UserAction['control'];
type Click = Extract<UserAction, { type: 'click' }>;

export class Demonstration {
  readonly blocks: DemonstratedBlock[] = [];
  /** What was left out, each said once. */
  private readonly leftOut = new Set<string>();
  /** Fields left empty because their value is private. */
  private readonly secret = new WeakSet<object>();
  /** Words of controls that have no name on the page. */
  private readonly unnamed = new Set<string>();
  /** A click on a field, kept until what follows says whether it opened something. */
  private focused: Click | undefined;
  private signingIn = false;
  /** On the app's own start page: the next website is one to open. */
  private away = true;

  constructor(private readonly options: DemonstrationOptions = {}) {}

  /** The page it starts on, or one opened from the address bar. */
  open(url: string): void {
    this.away = !isWeb(url);
    if (this.away) return;
    this.focused = undefined;
    this.signingIn = false;
    const task = { kind: 'open' as const, url: this.mask(url) };
    const last = this.blocks.at(-1);
    // Nothing was done on the page before: it was only on the way.
    if (last?.task.kind === 'open') last.task = task;
    else this.push({ task, targets: {} });
  }

  add(action: UserAction): void {
    if (this.away || !isWeb(action.page)) this.open(action.page);
    if (this.away) return;
    if (action.signIn) return this.skipSignIn(action);
    this.signingIn = false;
    const { control } = action;
    if (action.consent && (isRejectLabel(control.name) || acceptsCookies(control.name))) {
      this.leftOut.add(
        'Your answer to the cookie banner was left out: the browser remembers it, and refuses optional cookies by itself.',
      );
      return;
    }
    if (action.type === 'unsupported') {
      const name = control.name ? `"${short(control.name)}"` : 'A field';
      this.leftOut.add(
        action.what === 'file'
          ? `${name}: the file you chose was left out, because no block gives files to a site yet.`
          : `${name}: this ${action.what} field was left out, because no block can set it yet.`,
      );
      return;
    }
    if (action.type !== 'click') return this.fill(action);
    if (action.field) {
      this.focused = action;
      return;
    }
    const { focused } = this;
    this.focused = undefined;
    // The field is not what was used: it opened a calendar, a list of suggestions…
    if (focused && !this.justFilled(focused.control)) this.click(focused);
    if (action.was !== undefined) {
      // A box is set rather than pressed: it ends up the same whatever it was.
      this.setField(control, action.was ? 'no' : 'yes');
    } else this.click(action);
  }

  /** What to look at before running it again. */
  notes(): string[] {
    const notes: string[] = [];
    this.blocks.forEach(({ task }, i) => {
      const where = `Block ${i + 1}`;
      const names = task.kind === 'fill' ? task.fields.map((f) => f.field) : [];
      if (task.kind === 'click') names.push(task.what);
      for (const name of names.filter((n) => this.unnamed.has(n))) {
        notes.push(
          `${where}: "${name}" has no name on the page and is found by its position only. Check that it is still the right one.`,
        );
      }
      if (task.kind !== 'fill') return;
      for (const { field } of task.fields.filter((f) => this.secret.has(f))) {
        notes.push(
          `${where}: what you typed in "${field}" was not recorded. Store it in Settings → Secrets, then write {{secret:name}} there.`,
        );
      }
    });
    return [...notes, ...this.leftOut];
  }

  private skipSignIn(action: UserAction): void {
    const last = this.blocks.at(-1);
    // "Log in" is not there once signed in, which is how the next runs start.
    if (!this.signingIn && last?.task.kind === 'click' && saysSignIn(last.task.what)) {
      last.task = { ...last.task, optional: true };
    }
    this.signingIn = true;
    this.focused = undefined;
    this.leftOut.add(
      `Signing in to ${hostOf(action.page)} was left out: the browser stays signed in. If the site asks again, a run uses the account saved in Accounts, or asks you.`,
    );
  }

  private click({ control, consent }: Click): void {
    const words = this.wordsFor(control);
    if (!words) return;
    const name = control.name.trim();
    const optional = consent || CROSS.test(name) || CLOSES.test(normalizeLabel(name));
    this.push({
      task: { kind: 'click', what: words, ...(optional ? { optional: true } : {}) },
      targets: this.targetsOf(words, control),
    });
  }

  private fill(action: Extract<UserAction, { type: 'fill' | 'fill-secret' }>): void {
    this.focused = undefined;
    const { control, page } = action;
    if (action.type === 'fill-secret') {
      const known = action.secret === 'password' ? this.options.secretFor?.(page) : undefined;
      this.setField(control, known ? placeholder(known) : null, action.enter);
    } else if (action.box && !BOX_ROLES.has(control.role) && control.known) {
      // A styled box hides the real one: what shows is a label to press.
      this.click({ ...action, type: 'click' });
    } else this.setField(control, this.mask(action.value).slice(0, MAX_VALUE), action.enter);
  }

  /** Put a value in the "Fill in" block at the end, or in a new one. Null: a value not to keep. */
  private setField(control: Control, value: string | null, enter = false): void {
    const words = this.wordsFor(control);
    if (!words) return;
    const field = { field: words, value: value ?? '' };
    if (value === null) this.secret.add(field);
    const last = this.blocks.at(-1);
    if (last?.task.kind === 'fill' && !last.task.enter) {
      const { fields } = last.task;
      const at = fields.findIndex((f) => f.field === words);
      const others = fields.filter((f) => f.field !== words);
      const before = last.targets[words];
      // Two fields may have the same name, as a list and a text field.
      const another = control.known && before !== undefined && before.role !== control.role;
      if (others.length < MAX_FIELDS && !another) {
        // Enter is pressed in the last field.
        const next =
          at < 0 || enter ? [...others, field] : fields.map((f, i) => (i === at ? field : f));
        last.task = { kind: 'fill', fields: next, ...(enter ? { enter } : {}) };
        Object.assign(last.targets, this.targetsOf(words, control));
        return;
      }
    }
    this.push({
      task: { kind: 'fill', fields: [field], ...(enter ? { enter } : {}) },
      targets: this.targetsOf(words, control),
    });
  }

  /** What a block calls a control: its name, with its place when several have the same one. */
  private wordsFor(control: Control): string | null {
    const place = control.nth ? ` (${control.nth + 1})` : '';
    const name = short(this.mask(control.name));
    if (name) return `${name}${place}`;
    if (!control.known) {
      this.leftOut.add('An action on something without a name was left out.');
      return null;
    }
    const words = `${control.role} without a name${place}`;
    this.unnamed.add(words);
    return words;
  }

  private targetsOf(words: string, control: Control): Record<string, RecordedTarget> {
    const { role, nth, known } = control;
    const name = this.mask(control.name);
    return known ? { [words]: { role, name, ...(nth === undefined ? {} : { nth }) } } : {};
  }

  private justFilled(control: Control): boolean {
    const task = this.blocks.at(-1)?.task;
    return task?.kind === 'fill' && task.fields.at(-1)?.field === this.wordsFor(control);
  }

  private push(block: DemonstratedBlock): void {
    if (this.blocks.length < MAX_BLOCKS) this.blocks.push(block);
    else this.leftOut.add(`Only the first ${MAX_BLOCKS} blocks were kept.`);
  }

  private mask(text: string): string {
    return this.options.mask?.(text) ?? text;
  }
}

const BOX_ROLES = new Set(['checkbox', 'switch', 'menuitemcheckbox']);

/** Names come from the page: they must not read as a `{{value}}` of the automation. */
function short(name: string): string {
  const text = name.replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }').replace(/\s+/g, ' ').trim();
  return text.length > MAX_WORDS ? `${text.slice(0, MAX_WORDS - 1).trimEnd()}…` : text;
}

const isWeb = (url: string) => /^https?:/i.test(url);

function hostOf(page: string): string {
  try {
    return new URL(page).hostname.replace(/^www\./, '');
  } catch {
    return 'the site';
  }
}

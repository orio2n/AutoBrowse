import type { PageSnapshot, SnapshotElement } from '@autobrowse/browser';
import type { BrowserAction } from './actions';

/**
 * Recordings (ADR-016): what a run that worked did, written so it can be done again without the
 * model. Elements are named by role and accessible name, never by number; values that change from
 * one run to the next are `{{variables}}`; secrets stay placeholders.
 */

export interface RecordedTarget {
  role: string;
  name: string;
  /** Position among the elements with the same role and name, when there are several. */
  nth?: number;
}

export type RecordedAction = (
  | { type: 'navigate'; url: string }
  | {
      type: 'click';
      target: RecordedTarget;
      /** For a box: what it must be afterwards. */ checked?: boolean;
    }
  | { type: 'type'; target: RecordedTarget; text: string; submit?: boolean }
  | { type: 'select'; target: RecordedTarget; value: string }
  | { type: 'press'; key: string }
  | { type: 'scroll'; direction: 'up' | 'down' }
  | { type: 'wait'; seconds: number; text?: string }
  /** Files of a folder, named again on each run: "images" sends what is there that day. */
  | { type: 'upload'; folder: string; files: string[]; target?: RecordedTarget }
  /** Something that cannot be repeated without the model: a nameless element, a gesture. */
  | { type: 'model'; description: string }
) & {
  /** Whether it opened another page, changed this one, or did nothing visible. */
  effect?: 'page' | 'change' | 'none';
};

export interface RecordedStep {
  instruction: string;
  expect: string;
  actions: RecordedAction[];
}

/** Where a piece of information sits in the page's text, to read it again. */
export interface RecordedRead {
  /** Ways to find its line, from the most precise: a pattern, maybe with the line above it. */
  finders: { above?: string; line: string }[];
  /** The result, with the value read as `{{value}}`. */
  template: string;
}

export interface Recording {
  /** The goal as written, `{{variables}}` included. An edited goal makes the recording stale. */
  goal: string;
  steps: RecordedStep[];
  domains: string[];
  /** What the run answered, when it is the same each time. */
  result?: string;
  /** How to read the answer again. Neither `result` nor `read`: the model must read it. */
  read?: RecordedRead;
  /** The goal picks something from the page ("the cheapest"): a replay picks the same again. */
  choice?: true;
  at: string;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A recorded target for an element, or undefined when it has no name to find it by. */
export function recordTarget(
  target: SnapshotElement | undefined,
  elements: ReadonlyMap<number, SnapshotElement>,
): RecordedTarget | undefined {
  if (!target?.name) return undefined;
  const same = [...elements.values()].filter(
    (e) => e.role === target.role && e.name === target.name,
  );
  const nth = same.findIndex((e) => e.ref === target.ref);
  return {
    role: target.role,
    name: target.name,
    ...(same.length > 1 && nth > 0 ? { nth } : {}),
  };
}

/** The recorded form of an action the model chose, or null when it cannot be found again. */
export function recordAction(
  action: BrowserAction,
  target: SnapshotElement | undefined,
  elements: ReadonlyMap<number, SnapshotElement>,
): RecordedAction | null {
  if (!('ref' in action) || action.ref === undefined) {
    if (action.type === 'press' || action.type === 'navigate' || action.type === 'wait') {
      return { ...action };
    }
    return action.type === 'scroll' ? { type: 'scroll', direction: action.direction } : null;
  }
  if (action.type === 'scroll') return { type: 'scroll', direction: action.direction };
  const where = recordTarget(target, elements);
  if (!target || !where) return null;
  switch (action.type) {
    case 'click':
      return {
        type: 'click',
        target: where,
        ...(target.checked === undefined || target.role === 'radio'
          ? {}
          : { checked: !target.checked }),
      };
    case 'type':
      return {
        type: 'type',
        target: where,
        text: action.text,
        ...(action.submit ? { submit: true } : {}),
      };
    case 'select':
      return { type: 'select', target: where, value: action.value };
    default:
      return null;
  }
}

/** The element a recorded target names on this page, if there is exactly one candidate for it. */
export function findTarget(
  target: RecordedTarget,
  snapshot: Pick<PageSnapshot, 'elements'>,
): SnapshotElement | undefined {
  const all = [...snapshot.elements.values()].filter((e) => e.role === target.role);
  const plain = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const exact = all.filter((e) => e.name === target.name);
  const found = exact.length > 0 ? exact : all.filter((e) => plain(e.name) === plain(target.name));
  if (target.nth !== undefined) return found[target.nth];
  // Several where there was one: which one is meant is no longer clear.
  return found.length === 1 ? found[0] : undefined;
}

// ── variables ───────────────────────────────────────────────────────────────

export type Values = Readonly<Record<string, string>>;

const VARIABLE = /\{\{\s*([^{}:]+?)\s*\}\}/g;

/** The `{{names}}` a text uses. Secrets (`{{secret:name}}`) are not variables. */
export function variableNames(text: string): string[] {
  return [...new Set([...text.matchAll(VARIABLE)].map((m) => m[1]!))];
}

/**
 * Fill `{{names}}`, whatever their case. A value never brings a placeholder of its own: a CSV
 * file or a page must not be able to name one of the user's secrets.
 */
export function fillVariables(text: string, values: Values): string {
  const byName = new Map(Object.entries(values).map(([k, v]) => [k.trim().toLowerCase(), v]));
  return text.replace(VARIABLE, (whole, name: string) => {
    const value = byName.get(name.toLowerCase());
    return value === undefined ? whole : value.replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }');
  });
}

/** Write the values back as `{{names}}`, longest first; short values only as a whole text. */
function toVariables(text: string, values: Values): string {
  const entries = Object.entries(values)
    .filter(([, v]) => v.trim() !== '')
    .sort((a, b) => b[1].length - a[1].length);
  for (const [name, value] of entries) {
    if (text.trim().toLowerCase() === value.trim().toLowerCase()) return `{{${name}}}`;
  }
  let out = text;
  for (const [name, value] of entries) {
    if (value.trim().length < 3) continue;
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}{])${escapeRegex(value.trim())}(?![\\p{L}\\p{N}}])`,
      'giu',
    );
    out = out.replace(pattern, `{{${name}}}`);
  }
  return out;
}

/** Apply `change` to every text of a recording that may hold a variable. */
function mapRecording(
  recording: Recording,
  change: (text: string) => string,
  inPattern: (pattern: string) => string,
): Recording {
  const inTarget = (t: RecordedTarget) => ({ ...t, name: change(t.name) });
  const inAction = (a: RecordedAction): RecordedAction => {
    switch (a.type) {
      case 'navigate':
        return { ...a, url: change(a.url) };
      case 'click':
        return { ...a, target: inTarget(a.target) };
      case 'type':
        return { ...a, target: inTarget(a.target), text: change(a.text) };
      case 'select':
        return { ...a, target: inTarget(a.target), value: change(a.value) };
      case 'upload':
        return {
          ...a,
          files: a.files.map(change),
          ...(a.target ? { target: inTarget(a.target) } : {}),
        };
      case 'wait':
        return a.text ? { ...a, text: change(a.text) } : a;
      default:
        return a;
    }
  };
  return {
    ...recording,
    steps: recording.steps.map((s) => ({
      instruction: change(s.instruction),
      expect: change(s.expect),
      actions: s.actions.map(inAction),
    })),
    ...(recording.result === undefined ? {} : { result: change(recording.result) }),
    ...(recording.read
      ? {
          read: {
            template: change(recording.read.template),
            finders: recording.read.finders.map((f) => ({
              ...(f.above === undefined ? {} : { above: change(f.above) }),
              line: inPattern(f.line),
            })),
          },
        }
      : {}),
  };
}

export const withVariables = (recording: Recording, values: Values): Recording =>
  mapRecording(
    recording,
    (text) => toVariables(text, values),
    (pattern) => toVariables(pattern, values),
  );

export const withValues = (recording: Recording, values: Values): Recording =>
  mapRecording(
    recording,
    (text) => fillVariables(text, values),
    (pattern) =>
      fillVariables(
        pattern,
        Object.fromEntries(Object.entries(values).map(([k, v]) => [k, escapeRegex(v)])),
      ),
  );

/** Variables of the goal that no recorded action uses: replaying would ignore their value. */
export function unusedVariables(recording: Recording): string[] {
  const used = new Set(
    variableNames(JSON.stringify(recording.steps.map((s) => s.actions))).map((n) =>
      n.toLowerCase(),
    ),
  );
  return variableNames(recording.goal).filter((n) => !used.has(n.toLowerCase()));
}

// ── what a run answers ──────────────────────────────────────────────────────

const QUESTION =
  /\?|^\s*(what|which|who|when|where|how|find|tell|give|list|read|check|get|is|are|quel\w*|qui|quand|où|combien|comment|trouve|donne|dis|liste|lis|vérifie|cherche|récupère)\b/iu;
const CHOICE =
  /\b(cheapest|lowest|highest|latest|newest|oldest|most recent|first|last|best|next|top|moins cher\w*|plus \p{L}+|derni\w+|premi\w+|meilleur\w*|prochain\w*|récent\w*)\b/iu;

/** A goal whose clicks depend on what the page holds that day ("the cheapest one"). */
export function choosesFromPage(goal: string): boolean {
  return CHOICE.test(goal.replace(/"[^"]*"|«[^»]*»/g, ''));
}

/** A goal that asks for information, where "it is not available" may be the right answer. */
export const asksForInformation = (goal: string): boolean => QUESTION.test(goal);

/** Whether the answer is information that may differ next time, rather than "it is done". */
export function isInformation(goal: string, answer: string): boolean {
  if (QUESTION.test(goal)) return true;
  // A number the goal did not give was read somewhere.
  return (answer.match(/\d+/g) ?? []).some((n) => !goal.includes(n));
}

const linesOf = (pageText: string) =>
  pageText
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** A pattern for a line where `value` is captured, and other plain numbers may change. */
function patternFor(line: string, value: string, looseNumbers: boolean): string {
  const at = line.indexOf(value);
  const literal = (part: string) =>
    looseNumbers
      ? part
          .split(/((?<![\p{L}\p{N}-])\d[\d.,]*(?![\p{L}\p{N}-]))/u)
          .map((piece, i) => (i % 2 === 1 ? '\\d[\\d.,]*' : escapeRegex(piece)))
          .join('')
      : escapeRegex(part);
  return `^${literal(line.slice(0, at))}(.{1,200}?)${literal(line.slice(at + value.length))}$`;
}

function readWith(finder: RecordedRead['finders'][number], lines: readonly string[]): string[] {
  const line = new RegExp(finder.line, 'u');
  return lines.flatMap((text, i) => {
    if (finder.above !== undefined && lines[i - 1] !== finder.above) return [];
    const match = line.exec(text);
    return match ? [match[1]!.trim()] : [];
  });
}

/**
 * Learn where the answer came from, on the page the run ended on. Undefined when the place cannot
 * be told apart from others: the model then reads the page each time, rather than a wrong or an
 * old answer being given.
 */
export function learnRead(answer: string, pageText: string): RecordedRead | undefined {
  const lines = linesOf(pageText);
  const text = answer.replace(/\s+/g, ' ').trim();
  // The longest run of words of the answer that holds a number, or is all of a line's value.
  const words = text.split(' ');
  const candidates: string[] = [];
  for (let size = Math.min(words.length, 12); size >= 1; size--) {
    for (let i = 0; i + size <= words.length; i++) {
      const value = words
        .slice(i, i + size)
        .join(' ')
        .replace(/^["'«(]+|["'».,;:!?)]+$/g, '');
      if (value && (/\d/.test(value) || value === text.replace(/[.!]$/, '')))
        candidates.push(value);
    }
  }
  for (const value of candidates) {
    const at = lines.findIndex((line) => line.includes(value));
    if (at < 0) continue;
    const line = lines[at]!;
    const above = lines[at - 1];
    const label = line.replace(value, '').replace(/[^\p{L}]/gu, '');
    const finders = [
      ...(label.length >= 3
        ? [{ line: patternFor(line, value, false) }, { line: patternFor(line, value, true) }]
        : []),
      ...(above ? [{ above, line: patternFor(line, value, true) }] : []),
    ].filter((finder) => {
      const found = readWith(finder, lines);
      return found.length === 1 && found[0] === value;
    });
    if (finders.length > 0) return { finders, template: text.replace(value, '{{value}}') };
  }
  return undefined;
}

/** Read the answer again, or null when the page no longer shows it in one clear place. */
export function readAgain(read: RecordedRead, pageText: string): string | null {
  const lines = linesOf(pageText);
  for (const finder of read.finders) {
    const found = readWith(finder, lines);
    if (found.length === 1) return read.template.replace('{{value}}', () => found[0]!);
  }
  return null;
}

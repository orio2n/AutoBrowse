import type { SnapshotElement } from '@autobrowse/browser';
import type { BrowserAction } from './actions';

/**
 * What the loop does around an action so that a small model does not get stuck on it: correct an
 * action that means something else, say what it changed, and find text in a page too long to show.
 * All of it is plain code: no model call.
 */

const TOGGLE_ROLES = new Set(['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio']);
const PRESS_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'treeitem', 'clickable']);
const ON = /^(true|yes|on|1|x|checked|tick(ed)?|enabled?|oui|vrai|coché|activé|sí|ja|sim|si)$/i;
const OFF =
  /^(|false|no|off|0|unchecked|untick(ed)?|disabled?|none|non|faux|décoché|désactivé|nein|não)$/i;

export type Correction =
  | { kind: 'run'; action: BrowserAction }
  /** The page is already as asked: nothing to run. */
  | { kind: 'nothing'; message: string }
  | { kind: 'refuse'; message: string };

/**
 * Small models write "false" into a checkbox, or type into a button. The first has a clear
 * meaning, so it becomes the click (or nothing) it stands for; the second is explained.
 */
export function correctAction(
  action: BrowserAction,
  target: SnapshotElement | undefined,
): Correction {
  if (!target || (action.type !== 'type' && action.type !== 'select')) {
    return { kind: 'run', action };
  }
  const label = nameOf(target);
  if (TOGGLE_ROLES.has(target.role)) {
    const written = (action.type === 'type' ? action.text : action.value).trim();
    const wanted = ON.test(written) ? true : OFF.test(written) ? false : undefined;
    const state = target.checked === undefined ? '' : ` It is ${onOff(target.checked)} now.`;
    if (wanted === undefined || target.checked === undefined) {
      return {
        kind: 'refuse',
        message: `Not done: ${label} is not a text field. Use click to turn it on or off.${state}`,
      };
    }
    if (wanted === target.checked) {
      return { kind: 'nothing', message: `${label} is already ${onOff(wanted)}: nothing to do` };
    }
    return { kind: 'run', action: { type: 'click', ref: target.ref } };
  }
  if (PRESS_ROLES.has(target.role)) {
    return { kind: 'refuse', message: `Not done: ${label} is not a text field. Use click on it.` };
  }
  return { kind: 'run', action };
}

const onOff = (checked: boolean) => (checked ? 'on (checked)' : 'off (unchecked)');

/** `button "Save"`, or `button [4]` when it has no name. */
export function nameOf(target: SnapshotElement): string {
  return target.name ? `${target.role} "${clip(target.name)}"` : `${target.role} [${target.ref}]`;
}

const clip = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Page lines without what shifts on its own: indentation, element numbers and the focus. */
function comparable(page: string): string[] {
  return page
    .split('\n')
    .slice(1) // the "Page: title — address" line
    .map((line) =>
      line
        .trim()
        .replace(/^\[\d+\]\s*/, '')
        .replace(/, focused(?=[,)])|focused, /g, '')
        .replace(/ \(focused\)$/, ''),
    )
    .filter((line) => /"[^"]/.test(line));
}

/**
 * What changed between two snapshots of the same page, or null when nothing did. Small models
 * miss a changed box or a short message, and then do the same thing again.
 */
export function describeChange(before: string, after: string): string | null {
  const old = comparable(before);
  const now = comparable(after);
  const appeared = now.filter((line) => !old.includes(line));
  const gone = old.filter((line) => !now.includes(line));
  if (appeared.length === 0 && gone.length === 0) return null;
  // A line that only changed state ("(unchecked)" → "(checked)") is not also reported as gone.
  const subject = (line: string) => /^\w+ "(?:[^"\\]|\\.)*"/.exec(line)?.[0];
  const changed = new Set(appeared.map(subject));
  const lost = gone.filter((line) => !changed.has(subject(line)));
  const show = (lines: string[], max: number) =>
    lines
      .slice(0, max)
      .map((line) => clip(line, 100))
      .join('; ') + (lines.length > max ? `; and ${lines.length - max} more` : '');
  return [
    ...(appeared.length > 0 ? [`the page now shows: ${show(appeared, 3)}`] : []),
    ...(lost.length > 0 ? [`no longer shown: ${show(lost, 2)}`] : []),
  ].join('. ');
}

/** Identifies what a page shows, to notice an action that keeps leading back to the same place. */
export function pageKey(page: string): string {
  let hash = 5381;
  for (const line of comparable(page))
    for (let i = 0; i < line.length; i++) hash = ((hash << 5) + hash + line.charCodeAt(i)) | 0;
  return String(hash);
}

const STOP_WORDS = new Set(
  'the and for with that this from what which does page find about into your are was how les des une est que qui dans pour sur quel quelle der die das und ein'.split(
    ' ',
  ),
);

/** Lower-case word stems of 5 letters at most, so "listens" meets "listen". */
function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .filter((w) => !STOP_WORDS.has(w))
    .map((w) => w.slice(0, 5));
}

/**
 * The parts of a long text that share the most words with `query`, in the order of the text. Rare
 * words count more than words found everywhere. Returns the whole text when it fits.
 */
export function relevantPassages(text: string, query: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const passages: string[] = [];
  let current = '';
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line) continue;
    if (current && current.length + line.length > 600) {
      passages.push(current);
      current = '';
    }
    current += (current ? '\n' : '') + line.slice(0, 2000);
  }
  if (current) passages.push(current);

  const sets = passages.map((p) => new Set(words(p)));
  const wanted = [...new Set(words(query))];
  const weight = new Map(
    wanted.map((w) => {
      const found = sets.filter((s) => s.has(w)).length;
      return [w, found === 0 ? 0 : Math.log(1 + passages.length / found)];
    }),
  );
  const ranked = passages
    .map((passage, i) => ({
      i,
      passage,
      score: wanted.reduce((sum, w) => sum + (sets[i]!.has(w) ? weight.get(w)! : 0), 0),
    }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const kept: typeof ranked = [];
  let room = maxChars;
  for (const candidate of ranked) {
    if (candidate.score === 0 && kept.length > 0) break;
    if (candidate.passage.length > room) continue;
    room -= candidate.passage.length + 3;
    kept.push(candidate);
  }
  return kept
    .sort((a, b) => a.i - b.i)
    .map((k) => k.passage)
    .join('\n…\n');
}

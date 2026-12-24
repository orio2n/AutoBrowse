import type { SnapshotElement } from '@autobrowse/browser';
import type { ActionType, DecisionSchemaOptions } from './actions';
import type { HistoryEntry } from './prompts';

/**
 * What the model may choose next (ADR-020). Telling a small model "do not do that again" does not
 * work: at temperature 0 it reads much the same page and gives the same answer. So what is known
 * to lead nowhere is taken out of the answers it can give, until the page changes.
 */

/** A control that did nothing this many times on a page is no longer offered there. */
const DEAD_AFTER = 2;

/** Roles that are pressed, never typed into. */
const PRESSED = new Set([
  'button',
  'link',
  'tab',
  'menuitem',
  'treeitem',
  'clickable',
  'option',
  'slider',
]);
const LISTS = new Set(['combobox', 'listbox', 'option']);

/** The address of a page without its fragment. */
export function placeOf(url: string): string {
  return url.replace(/#.*$/, '');
}

export class Choices {
  /** Actions that lead nowhere, and the page where that is so ("*": everywhere). */
  private readonly closed = new Map<ActionType, { place: string; why: string }>();
  /** How often each control did nothing, by page. */
  private readonly idle = new Map<string, number>();

  close(type: ActionType, place: string, why: string): void {
    this.closed.set(type, { place, why });
  }

  /** The page changed: what was useless may be useful again. */
  reopen(...types: ActionType[]): void {
    for (const type of types) {
      if (this.closed.get(type)?.place !== '*') this.closed.delete(type);
    }
  }

  /** A fresh start, such as after the user said what to do. */
  clear(): void {
    this.closed.clear();
    this.idle.clear();
  }

  /** Why an action is not available on this page, if it is not. */
  whyClosed(type: ActionType, place: string): string | undefined {
    const entry = this.closed.get(type);
    return entry && (entry.place === '*' || entry.place === place) ? entry.why : undefined;
  }

  /** Remember whether pressing a control did something. */
  pressed(element: SnapshotElement, place: string, useful: boolean): void {
    const key = `${place} ${element.backendNodeId}`;
    if (useful) this.idle.delete(key);
    else this.idle.set(key, (this.idle.get(key) ?? 0) + 1);
  }

  /** Never offer this control again on this page. */
  drop(element: SnapshotElement, place: string): void {
    this.idle.set(`${place} ${element.backendNodeId}`, DEAD_AFTER);
  }

  isDead(element: SnapshotElement, place: string): boolean {
    return (this.idle.get(`${place} ${element.backendNodeId}`) ?? 0) >= DEAD_AFTER;
  }

  /** What is closed on this page, for the prompt. */
  unavailable(place: string): string[] {
    return [...this.closed.keys()].flatMap((type) => {
      const why = this.whyClosed(type, place);
      return why ? [`${type} (${why})`] : [];
    });
  }

  /**
   * The part of the decision schema that depends on the page. `exact`: the model's answers are
   * held to the schema for free, so it can also list the numbers that exist.
   */
  schema(
    elements: ReadonlyMap<number, SnapshotElement>,
    place: string,
    exact: boolean,
  ): Pick<DecisionSchemaOptions, 'without' | 'refs'> {
    const without = [...this.closed.keys()].filter((type) => this.whyClosed(type, place));
    if (!exact) return { without };
    const refs = (keep: (e: SnapshotElement) => boolean) =>
      [...elements.values()].filter(keep).map((e) => e.ref);
    return {
      without,
      refs: {
        click: refs((e) => !this.isDead(e, place)),
        type: refs((e) => !PRESSED.has(e.role)),
        select: refs((e) => LISTS.has(e.role) || !PRESSED.has(e.role)),
      },
    };
  }
}

/** How many of the last actions are looked at to notice a run that goes round in circles. */
const CIRCLE = 6;

/**
 * Whether the last actions are the same two or three over and over, with the same results. A loop
 * is rarely one action repeated: more often "open the page, ask, open the page, ask".
 */
export function goesInCircles(history: readonly HistoryEntry[]): boolean {
  const last = history.slice(-CIRCLE);
  if (last.length < CIRCLE) return false;
  const same = (h: HistoryEntry, i: number) => {
    // Scrolling that moved the page always shows something new.
    if (h.ok && h.description.startsWith('Scroll ')) return String(i);
    // The same need, asked in other words.
    if (h.description.startsWith('Ask: ')) return 'Ask';
    return `${h.description}\n${h.message}`;
  };
  return new Set(last.map(same)).size <= CIRCLE / 2;
}

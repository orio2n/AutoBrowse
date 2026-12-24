import { estimateTokens, truncate } from '@autobrowse/shared';
import type { SnapshotElement } from './types';

/**
 * Page snapshot builder (ADR-004): turns Chrome's accessibility tree into a compact, indented text
 * that a 3–8B model can read, with a `[ref]` on every element it can act on.
 *
 * Pure function over CDP `Accessibility.getFullAXTree` output, so it is unit-tested without a browser.
 */

/** Subset of CDP's `Accessibility.AXValue` we rely on. */
export interface AXValue {
  type: string;
  value?: unknown;
}

/** Subset of CDP's `Accessibility.AXNode` we rely on. */
export interface AXNode {
  nodeId: string;
  ignored: boolean;
  role?: AXValue;
  name?: AXValue;
  value?: AXValue;
  properties?: { name: string; value: AXValue }[];
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
}

/** Roles the agent can act on. They get a ref. */
const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'treeitem',
]);

/** Interactive roles whose children only repeat their name, so we do not descend into them. */
const LEAF_INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
]);

/** Containers worth showing because they give structure the model needs. */
const CONTAINER_ROLES = new Set([
  'dialog',
  'alertdialog',
  'alert',
  'status',
  'form',
  'navigation',
  'main',
  'search',
  'table',
  'row',
  'list',
  'menu',
  'menubar',
  'tablist',
  'radiogroup',
]);

/** Containers whose name already contains all their text (Chrome builds row names from cells). */
const NAME_HOLDS_TEXT_ROLES = new Set(['row', 'heading']);

/** Lists whose options are cut short past `MAX_LIST_OPTIONS`: a language picker has 50+. */
const OPTION_LIST_ROLES = new Set(['combobox', 'listbox']);
const MAX_LIST_OPTIONS = 10;

const TEXT_ROLES = new Set(['StaticText', 'text']);
const SKIPPED_ROLES = new Set(['InlineTextBox', 'LineBreak']);

/** Boolean states worth telling the model about. */
const STATE_PROPERTIES = [
  'checked',
  'selected',
  'expanded',
  'pressed',
  'disabled',
  'required',
  'focused',
];

export interface BuildSnapshotOptions {
  /** Stop adding lines past this many characters (about 4 characters per token). */
  maxChars?: number;
  /** Longest name or text kept per line. */
  maxNameLength?: number;
  /**
   * Where nodes are on the page, by backend DOM node id, and which part is on screen (document
   * coordinates, CSS pixels). With it, a page too long for `maxChars` keeps what is on screen and
   * leaves out lines above and below it, instead of always keeping the top of the page.
   */
  layout?: PageLayout;
  /** What the accessibility tree does not say about the page. */
  extras?: PageExtras;
}

/** Learned from the page's DOM and styles, by backend DOM node id. */
export interface PageExtras {
  /** Elements made clickable by the site without saying so: a styled <div>, a label. */
  clickable: ReadonlySet<number>;
  /** What to call a control that has no accessible name: its title, its placeholder, its id. */
  hints: ReadonlyMap<number, string>;
  /** Text fields too small for a person to use: decoys for password managers. */
  decoys: ReadonlySet<number>;
}

export interface PageLayout {
  boxes: Map<number, { top: number; bottom: number }>;
  viewportTop: number;
  viewportBottom: number;
}

type Region = 'above' | 'visible' | 'below';

interface Line {
  text: string;
  region: Region;
}

export interface BuiltSnapshot {
  text: string;
  elements: Map<number, SnapshotElement>;
  tokens: number;
  /** Lines dropped because of `maxChars`. */
  omittedLines: number;
}

function stringValue(value: AXValue | undefined): string {
  if (!value || value.value === undefined || value.value === null) return '';
  return String(value.value).replace(/\s+/g, ' ').trim();
}

function propertyValue(node: AXNode, name: string): unknown {
  return node.properties?.find((p) => p.name === name)?.value.value;
}

function quote(text: string, max: number): string {
  return JSON.stringify(truncate(text, max));
}

function describeStates(node: AXNode): string {
  const parts: string[] = [];
  for (const name of STATE_PROPERTIES) {
    const value = propertyValue(node, name);
    if (value === true || value === 'true') parts.push(name);
    else if (value === 'mixed') parts.push(`${name}=mixed`);
    else if (name === 'checked' && (value === false || value === 'false')) parts.push('unchecked');
  }
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** The first image among a node's descendants (a few levels deep), if any. */
function imageInside(
  node: AXNode,
  byId: Map<string, AXNode>,
  depth = 0,
): { name: string } | undefined {
  if (depth > 3) return undefined;
  for (const id of node.childIds ?? []) {
    const child = byId.get(id);
    if (!child) continue;
    const role = stringValue(child.role);
    if (role === 'image' || role === 'img') return { name: stringValue(child.name) };
    const found = imageInside(child, byId, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** Text of a node and its descendants, up to `max` characters. */
function textInside(node: AXNode, byId: Map<string, AXNode>, max: number): string {
  const parts: string[] = [];
  let length = 0;
  const walk = (current: AXNode): void => {
    if (length > max) return;
    const role = stringValue(current.role);
    if (SKIPPED_ROLES.has(role)) return;
    const text =
      TEXT_ROLES.has(role) || role === 'image' || role === 'img' ? stringValue(current.name) : '';
    if (text && parts.at(-1) !== text) {
      parts.push(text);
      length += text.length + 1;
    }
    for (const id of current.childIds ?? []) {
      const child = byId.get(id);
      if (child) walk(child);
    }
  };
  walk(node);
  return parts.join(' ');
}

export function buildSnapshot(nodes: AXNode[], options: BuildSnapshotOptions = {}): BuiltSnapshot {
  const maxChars = options.maxChars ?? 12_000;
  const maxName = options.maxNameLength ?? 120;
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) ?? nodes[0];

  const collected: Line[] = [];
  const elements = new Map<number, SnapshotElement>();
  let nextRef = 1;
  let chars = 0;
  // Beyond this, lines are only counted: no screen could need them.
  const collectLimit = maxChars * 8;
  let uncollected = 0;
  let lastText = '';
  const layout = options.layout;
  // The region of the node being visited; modal dialogs count as on screen.
  let region: Region = 'visible';
  let pinned = false;

  const regionOf = (node: AXNode): Region | undefined => {
    if (!layout || node.backendDOMNodeId === undefined) return undefined;
    const box = layout.boxes.get(node.backendDOMNodeId);
    if (!box || box.bottom <= box.top) return undefined;
    if (box.bottom < layout.viewportTop) return 'above';
    if (box.top > layout.viewportBottom) return 'below';
    return 'visible';
  };

  const emit = (depth: number, line: string): void => {
    const full = `${'  '.repeat(depth)}${line}`;
    if (chars > collectLimit) {
      uncollected += 1;
      return;
    }
    collected.push({ text: full, region: pinned ? 'visible' : region });
    chars += full.length + 1;
  };

  // Options of the list being visited: how many were shown and how many left out.
  let list: { shown: number; hidden: number } | undefined;
  // Modal dialogs are shown first, then skipped where they sit in the tree.
  const skip = new Set<string>();

  // Track where each node is, for the lines it emits; children inherit their parent's region.
  const visit = (node: AXNode | undefined, depth: number, suppressText: boolean): void => {
    if (!node || skip.has(node.nodeId)) return;
    const outer = region;
    region = regionOf(node) ?? region;
    visitNode(node, depth, suppressText);
    region = outer;
  };

  const extras = options.extras;
  const isControl = (node: AXNode): boolean =>
    node.backendDOMNodeId !== undefined &&
    ((!node.ignored && INTERACTIVE_ROLES.has(stringValue(node.role))) ||
      Boolean(extras?.clickable.has(node.backendDOMNodeId)));
  const holdsControl = (node: AXNode): boolean =>
    (node.childIds ?? []).some((id) => {
      const child = byId.get(id);
      return child !== undefined && (isControl(child) || holdsControl(child));
    });

  const visitNode = (node: AXNode, depth: number, suppressText: boolean): void => {
    const children = (node.childIds ?? []).map((id) => byId.get(id));
    const role = stringValue(node.role);
    const domId = node.backendDOMNodeId;

    if (domId !== undefined && extras?.decoys.has(domId)) return;

    // Something the site made clickable without a role: give it a ref, or the model cannot use it.
    // A box that holds other controls is only their container.
    if (
      domId !== undefined &&
      extras?.clickable.has(domId) &&
      !INTERACTIVE_ROLES.has(role) &&
      !TEXT_ROLES.has(role) &&
      !holdsControl(node)
    ) {
      const label = textInside(node, byId, maxName * 2) || extras.hints.get(domId) || '';
      if (label && label.length <= maxName * 2) {
        const ref = nextRef++;
        elements.set(ref, { ref, role: 'clickable', name: label, backendNodeId: domId });
        emit(depth, `[${ref}] clickable ${quote(label, maxName)}`);
        lastText = label;
        return;
      }
    }

    if (node.ignored || SKIPPED_ROLES.has(role)) {
      if (!SKIPPED_ROLES.has(role)) for (const child of children) visit(child, depth, suppressText);
      return;
    }

    const name = stringValue(node.name);

    if (TEXT_ROLES.has(role)) {
      // Skip text already carried by an ancestor's name, and immediate repeats.
      if (!suppressText && name && name !== lastText) {
        emit(depth, `text ${quote(name, maxName * 2)}`);
        lastText = name;
      }
      return;
    }

    if (INTERACTIVE_ROLES.has(role) && node.backendDOMNodeId !== undefined) {
      if (role === 'option' && list) {
        const selected = propertyValue(node, 'selected');
        if (list.shown >= MAX_LIST_OPTIONS && selected !== true && selected !== 'true') {
          list.hidden += 1;
          return;
        }
        list.shown += 1;
      }
      const ref = nextRef++;
      const value = stringValue(node.value);
      const element: SnapshotElement = { ref, role, name, backendNodeId: node.backendDOMNodeId };
      if (value) element.value = value;
      const checked = propertyValue(node, 'checked');
      if (checked !== undefined && checked !== 'mixed') {
        element.checked = checked === true || checked === 'true';
      }
      elements.set(ref, element);
      const valuePart =
        role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton'
          ? ` value=${quote(value, maxName)}`
          : '';
      // Say when a link or button is a picture: goals often say "click the image".
      const image = LEAF_INTERACTIVE_ROLES.has(role) ? imageInside(node, byId) : undefined;
      const hint = name || image?.name ? undefined : extras?.hints.get(node.backendDOMNodeId);
      const label = name || image?.name || hint || '';
      const imagePart = `${image ? ' (image)' : ''}${hint ? ' (no label)' : ''}`;
      if (!name && label) element.name = label;
      emit(
        depth,
        `[${ref}] ${role} ${quote(label, maxName)}${imagePart}${valuePart}${describeStates(node)}`,
      );
      lastText = name;
      if (!LEAF_INTERACTIVE_ROLES.has(role)) {
        const outer = list;
        if (OPTION_LIST_ROLES.has(role)) list = { shown: 0, hidden: 0 };
        for (const child of children) visit(child, depth + 1, true);
        if (list && list !== outer && list.hidden > 0) {
          emit(
            depth + 1,
            role === 'combobox'
              ? `… ${list.hidden} more options (select takes any option's name)`
              : `… ${list.hidden} more options`,
          );
        }
        list = outer;
      }
      return;
    }

    if (role === 'heading') {
      const level = propertyValue(node, 'level');
      emit(depth, `heading${level ? ` ${String(level)}` : ''} ${quote(name, maxName)}`);
      lastText = name;
      for (const child of children) visit(child, depth + 1, true);
      return;
    }

    if (role === 'image' || role === 'img') {
      if (name) emit(depth, `image ${quote(name, maxName)}`);
      return;
    }

    // A drawing surface: its content is pixels only, but its presence tells the agent that
    // something is there (a map, a chart, a game) that only a mouse model can act on.
    if (role === 'Canvas' || role === 'canvas') {
      emit(depth, name ? `canvas ${quote(name, maxName)}` : 'canvas');
      return;
    }

    if (CONTAINER_ROLES.has(role)) {
      emit(depth, name ? `${role} ${quote(name, maxName)}` : role);
      const holdsText = NAME_HOLDS_TEXT_ROLES.has(role) && name !== '';
      for (const child of children) visit(child, depth + 1, suppressText || holdsText);
      return;
    }

    // Generic wrappers (div, span, paragraph, cell...) add no information: flatten them.
    for (const child of children) visit(child, depth, suppressText);
  };

  if (root) {
    // A modal dialog (cookie prompt, sign-in box...) blocks the page behind it: show it first, so
    // the model sees it and a long page cannot push it past the size limit.
    const modals = nodes.filter((n) => {
      const role = stringValue(n.role);
      const modal = propertyValue(n, 'modal');
      return (
        !n.ignored &&
        (role === 'dialog' || role === 'alertdialog') &&
        (modal === true || modal === 'true')
      );
    });
    pinned = true;
    for (const modal of modals) {
      const name = stringValue(modal.name);
      emit(0, `${stringValue(modal.role)}${name ? ` ${quote(name, maxName)}` : ''} (modal)`);
      for (const id of modal.childIds ?? []) visit(byId.get(id), 1, false);
      skip.add(modal.nodeId);
    }
    if (modals.length > 0) {
      emit(0, 'Behind the dialog (usable once the dialog is closed):');
    }
    pinned = false;
    // The root web area's name is the page title, shown separately by the driver.
    for (const id of root.childIds ?? []) visit(byId.get(id), 0, false);
  }

  const { lines, omittedLines } = fitLines(collected, maxChars, uncollected, Boolean(layout));
  const text = lines.join('\n');
  return { text, elements, tokens: estimateTokens(text), omittedLines };
}

/**
 * Keep the lines that fit in `maxChars`. Without a layout, the top of the page wins. With one,
 * what is on screen wins, then the lines just below it, then the lines just above it; each run of
 * left-out lines becomes one line that says where they are.
 */
function fitLines(
  all: Line[],
  maxChars: number,
  uncollected: number,
  hasLayout: boolean,
): { lines: string[]; omittedLines: number } {
  const total = all.reduce((sum, line) => sum + line.text.length + 1, 0);
  if (total <= maxChars && uncollected === 0) {
    return { lines: all.map((line) => line.text), omittedLines: 0 };
  }

  const keep = new Array<boolean>(all.length).fill(false);
  // Room for the lines that say what was left out.
  let budget = maxChars - Math.min(160, Math.floor(maxChars / 10));
  const take = (i: number): boolean => {
    const cost = all[i]!.text.length + 1;
    if (cost > budget) return false;
    budget -= cost;
    keep[i] = true;
    return true;
  };
  if (!hasLayout) {
    for (let i = 0; i < all.length && take(i); i++);
  } else {
    for (let i = 0; i < all.length; i++) if (all[i]!.region === 'visible' && !take(i)) break;
    for (let i = 0; i < all.length; i++) if (all[i]!.region === 'below' && !take(i)) break;
    for (let i = all.length - 1; i >= 0; i--) if (all[i]!.region === 'above' && !take(i)) break;
  }

  const lines: string[] = [];
  let omittedLines = uncollected;
  for (let i = 0; i < all.length;) {
    if (keep[i]) {
      lines.push(all[i]!.text);
      i++;
      continue;
    }
    let j = i;
    while (j < all.length && !keep[j]) j++;
    const count = j - i + (j === all.length ? uncollected : 0);
    omittedLines += j - i;
    const where = all[i]!.region;
    lines.push(
      !hasLayout || where === 'visible'
        ? `… ${count} more lines not shown. Scroll or narrow the task to see them.`
        : where === 'above'
          ? `… ${count} lines above the visible part of the page (scroll up to see them)`
          : `… ${count} more lines below the visible part of the page (scroll down to see them)`,
    );
    i = j;
  }
  if (all.length > 0 && keep[all.length - 1] && uncollected > 0) {
    lines.push(`… ${uncollected} more lines not shown. Scroll or narrow the task to see them.`);
  }
  return { lines, omittedLines };
}

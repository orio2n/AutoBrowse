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

export function buildSnapshot(nodes: AXNode[], options: BuildSnapshotOptions = {}): BuiltSnapshot {
  const maxChars = options.maxChars ?? 12_000;
  const maxName = options.maxNameLength ?? 120;
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) ?? nodes[0];

  const lines: string[] = [];
  const elements = new Map<number, SnapshotElement>();
  let nextRef = 1;
  let chars = 0;
  let omittedLines = 0;
  let lastText = '';

  const emit = (depth: number, line: string): void => {
    const full = `${'  '.repeat(depth)}${line}`;
    if (chars + full.length + 1 > maxChars) {
      omittedLines += 1;
      return;
    }
    lines.push(full);
    chars += full.length + 1;
  };

  // Options of the list being visited: how many were shown and how many left out.
  let list: { shown: number; hidden: number } | undefined;
  // Modal dialogs are shown first, then skipped where they sit in the tree.
  const skip = new Set<string>();

  const visit = (node: AXNode | undefined, depth: number, suppressText: boolean): void => {
    if (!node || skip.has(node.nodeId)) return;
    const children = (node.childIds ?? []).map((id) => byId.get(id));
    const role = stringValue(node.role);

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
      elements.set(ref, element);
      const valuePart =
        role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton'
          ? ` value=${quote(value, maxName)}`
          : '';
      // Say when a link or button is a picture: goals often say "click the image".
      const image = LEAF_INTERACTIVE_ROLES.has(role) ? imageInside(node, byId) : undefined;
      const label = name || image?.name || '';
      const imagePart = image ? ' (image)' : '';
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
    for (const modal of modals) {
      const name = stringValue(modal.name);
      emit(0, `${stringValue(modal.role)}${name ? ` ${quote(name, maxName)}` : ''} (modal)`);
      for (const id of modal.childIds ?? []) visit(byId.get(id), 1, false);
      skip.add(modal.nodeId);
    }
    if (modals.length > 0) {
      emit(0, 'Behind the dialog (usable once the dialog is closed):');
    }
    // The root web area's name is the page title, shown separately by the driver.
    for (const id of root.childIds ?? []) visit(byId.get(id), 0, false);
  }

  if (omittedLines > 0) {
    lines.push(`… ${omittedLines} more lines not shown. Scroll or narrow the task to see them.`);
  }

  const text = lines.join('\n');
  return { text, elements, tokens: estimateTokens(text), omittedLines };
}

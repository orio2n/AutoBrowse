import type { PageExtras, PageLayout } from './snapshot';

/**
 * What the accessibility tree leaves out (ADR-020). Many sites build buttons from plain <div>s: a
 * person sees them, the tree does not say they can be clicked, so the agent could not either. The
 * DOM snapshot tells, from the hand cursor, along with where things are and what a control without
 * an accessible name could be called.
 *
 * Pure functions over CDP `DOMSnapshot.captureSnapshot` output.
 */

/** Computed styles to ask for, in the order they are read below. */
export const PAGE_DOM_STYLES = ['cursor', 'visibility', 'opacity'];

/** Subset of `DOMSnapshot.captureSnapshot` we rely on. Text is stored as indexes in `strings`. */
export interface DomSnapshot {
  strings: string[];
  documents: {
    nodes: {
      parentIndex?: number[];
      nodeName?: number[];
      backendNodeId?: number[];
      attributes?: number[][];
    };
    layout: { nodeIndex: number[]; bounds: number[][]; styles?: number[][] };
  }[];
}

export interface PageDom {
  extras: PageExtras;
  /** Boxes of the main document's nodes. */
  boxes: PageLayout['boxes'];
}

/** Attributes that say what a control is for, from the most to the least telling. */
const HINT_ATTRIBUTES = [
  'title',
  'data-tooltip',
  'placeholder',
  'data-e2e',
  'data-testid',
  'data-test-id',
  'data-test',
  'name',
  'id',
];
/** Generated names ("css-1x2y3z", ":r5:", "a8f3e01") say nothing. */
const TELLING = /^(?=.*[a-zà-ÿ]{3})(?!.*\d{3})(?!css-|:|radix-)[^{}<>]{3,60}$/i;

export function readPageDom(snapshot: DomSnapshot): PageDom | undefined {
  if (!snapshot.documents[0]) return undefined;
  const clickable = new Set<number>();
  const decoys = new Set<number>();
  const hints = new Map<number, string>();
  const boxes: PageDom['boxes'] = new Map();
  const text = (index: number | undefined) =>
    index === undefined || index < 0 ? '' : (snapshot.strings[index] ?? '');

  snapshot.documents.forEach(({ nodes, layout }, document) => {
    const ids = nodes.backendNodeId ?? [];
    const parents = nodes.parentIndex ?? [];
    const names = (nodes.nodeName ?? []).map((n) => text(n).toUpperCase());
    const attributes = (node: number): Map<string, string> => {
      const flat = nodes.attributes?.[node] ?? [];
      const found = new Map<string, string>();
      for (let i = 0; i + 1 < flat.length; i += 2) found.set(text(flat[i]), text(flat[i + 1]));
      return found;
    };

    const laidOut = new Map<number, { width: number; height: number; hand: boolean }>();
    layout.nodeIndex.forEach((node, i) => {
      const [, top = 0, width = 0, height = 0] = layout.bounds[i] ?? [];
      const [cursor, visibility, opacity] = (layout.styles?.[i] ?? []).map(text);
      const id = ids[node];
      if (document === 0 && id !== undefined && !boxes.has(id)) {
        boxes.set(id, { top, bottom: top + height });
      }
      if (laidOut.has(node)) return;
      const shown = visibility !== 'hidden' && opacity !== '0' && width > 4 && height > 4;
      laidOut.set(node, { width, height, hand: cursor === 'pointer' && shown });
    });

    // The controls that labels stand for: a label counts only when its control is not displayed.
    const byHtmlId = new Map<string, number>();
    const inLabel = new Map<number, number>();
    names.forEach((name, node) => {
      if (name !== 'INPUT' && name !== 'SELECT' && name !== 'TEXTAREA') return;
      const htmlId = attributes(node).get('id');
      if (htmlId) byHtmlId.set(htmlId, node);
      for (let up = parents[node] ?? -1; up >= 0; up = parents[up] ?? -1) {
        if (names[up] === 'LABEL') inLabel.set(up, node);
      }
    });

    names.forEach((name, node) => {
      const id = ids[node];
      if (id === undefined || !name || name.startsWith('#')) return;
      const box = laidOut.get(node);
      const own = attributes(node);

      for (const attribute of HINT_ATTRIBUTES) {
        const value = (own.get(attribute) ?? '').trim();
        if (TELLING.test(value)) {
          hints.set(id, value.replace(/[-_]+/g, ' '));
          break;
        }
      }
      if (name === 'INPUT') {
        const type = (own.get('type') ?? 'text').toLowerCase();
        if (!hints.has(id) && (type === 'password' || type === 'file')) hints.set(id, type);
        if (
          box &&
          ['text', 'password', 'email', 'tel'].includes(type) &&
          (box.width < 6 || box.height < 6)
        ) {
          decoys.add(id);
        }
      }

      if (name === 'SUMMARY' && box) clickable.add(id);
      if (!box?.hand || name === 'HTML' || name === 'BODY') return;
      if (name === 'LABEL') {
        const control = byHtmlId.get(own.get('for') ?? '') ?? inLabel.get(node);
        if (control === undefined || !laidOut.has(control)) clickable.add(id);
        return;
      }
      // The hand cursor is inherited: only the outermost element that shows it is the control.
      let up = parents[node] ?? -1;
      while (up >= 0 && !laidOut.has(up)) up = parents[up] ?? -1;
      if (up < 0 || !laidOut.get(up)!.hand) clickable.add(id);
    });
  });
  return { extras: { clickable, hints, decoys }, boxes };
}

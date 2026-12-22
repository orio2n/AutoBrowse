import { describe, expect, it } from 'vitest';
import { buildSnapshot, type AXNode } from './snapshot';

let counter = 0;

/** Tiny builder for accessibility trees: node(role, name, children, extra). */
function node(
  role: string,
  name = '',
  children: AXNode[][] = [],
  extra: Partial<AXNode> = {},
): AXNode[] {
  const id = String(++counter);
  const flat = children.flat();
  const directChildren = children.map((c) => c[0]!);
  for (const child of directChildren) child.parentId = id;
  const self: AXNode = {
    nodeId: id,
    ignored: false,
    role: { type: 'role', value: role },
    name: { type: 'computedString', value: name },
    childIds: directChildren.map((c) => c.nodeId),
    backendDOMNodeId: 1000 + counter,
    ...extra,
  };
  return [self, ...flat];
}

function tree(...children: AXNode[][]): AXNode[] {
  return node('RootWebArea', 'Example Shop', children);
}

describe('buildSnapshot', () => {
  it('numbers interactive elements and keeps structure', () => {
    const nodes = tree(
      node('heading', 'Example Shop', [node('StaticText', 'Example Shop')], {
        properties: [{ name: 'level', value: { type: 'integer', value: 1 } }],
      }),
      node('navigation', '', [node('link', 'Home'), node('link', 'Invoices')]),
      node('form', 'Search', [
        node('searchbox', 'Search products', [], { value: { type: 'string', value: 'cats' } }),
        node('button', 'Search', [node('StaticText', 'Search')]),
      ]),
      node('generic', '', [node('StaticText', 'Showing 20 results')]),
    );

    const snapshot = buildSnapshot(nodes);

    expect(snapshot.text).toBe(
      [
        'heading 1 "Example Shop"',
        'navigation',
        '  [1] link "Home"',
        '  [2] link "Invoices"',
        'form "Search"',
        '  [3] searchbox "Search products" value="cats"',
        '  [4] button "Search"',
        'text "Showing 20 results"',
      ].join('\n'),
    );
    expect(snapshot.elements.get(3)).toMatchObject({ role: 'searchbox', value: 'cats' });
    expect(snapshot.elements.size).toBe(4);
    expect(snapshot.tokens).toBeGreaterThan(0);
  });

  it('skips ignored wrappers but keeps their children', () => {
    const nodes = tree(node('generic', '', [node('button', 'OK')], { ignored: true }));
    expect(buildSnapshot(nodes).text).toBe('[1] button "OK"');
  });

  it('does not repeat row text but keeps the actions inside rows', () => {
    const nodes = tree(
      node('table', 'Invoices', [
        node('row', 'INV-11 2026-11-30 €42.00 Download PDF', [
          node('cell', '', [node('StaticText', 'INV-11')]),
          node('cell', '', [node('link', 'Download PDF')]),
        ]),
      ]),
    );
    expect(buildSnapshot(nodes).text).toBe(
      [
        'table "Invoices"',
        '  row "INV-11 2026-11-30 €42.00 Download PDF"',
        '    [1] link "Download PDF"',
      ].join('\n'),
    );
  });

  it('reports checkbox and disabled states', () => {
    const nodes = tree(
      node('checkbox', 'Remember me', [], {
        properties: [{ name: 'checked', value: { type: 'tristate', value: 'false' } }],
      }),
      node('button', 'Pay', [], {
        properties: [{ name: 'disabled', value: { type: 'boolean', value: true } }],
      }),
    );
    expect(buildSnapshot(nodes).text).toBe(
      ['[1] checkbox "Remember me" (unchecked)', '[2] button "Pay" (disabled)'].join('\n'),
    );
  });

  it('stops at the character budget and says how much was left out', () => {
    const links = Array.from({ length: 50 }, (_, i) => node('link', `Article number ${i}`));
    const snapshot = buildSnapshot(tree(...links), { maxChars: 200 });
    expect(snapshot.text.length).toBeLessThan(300);
    expect(snapshot.omittedLines).toBeGreaterThan(0);
    expect(snapshot.text).toMatch(/more lines not shown/);
  });

  it('ignores interactive nodes without a DOM node, since they cannot be acted on', () => {
    const nodes = tree(node('button', 'Ghost', [], { backendDOMNodeId: undefined }));
    expect(buildSnapshot(nodes).elements.size).toBe(0);
  });

  it('marks links that are pictures, and names them after the picture', () => {
    const nodes = tree(
      node('link', 'Blason de Lyon', [node('image', 'Blason de Lyon')]),
      node('link', '', [node('generic', '', [node('image', 'Vue de Fourvière')])]),
      node('link', 'Histoire'),
    );
    const snapshot = buildSnapshot(nodes);
    expect(snapshot.text).toBe(
      [
        '[1] link "Blason de Lyon" (image)',
        '[2] link "Vue de Fourvière" (image)',
        '[3] link "Histoire"',
      ].join('\n'),
    );
    expect(snapshot.elements.get(2)?.name).toBe('Vue de Fourvière');
  });
});

describe('canvas', () => {
  it('shows that a drawing surface is there, without a number', () => {
    const { text, elements } = buildSnapshot(
      tree(node('heading', 'Target', [node('StaticText', 'Target')]), node('Canvas')),
    );
    expect(text).toContain('canvas');
    expect(elements.size).toBe(0);
  });

  it('shows a modal dialog first, ahead of a long page', () => {
    const modal = { properties: [{ name: 'modal', value: { type: 'boolean', value: true } }] };
    const links = Array.from({ length: 40 }, (_, i) => node('link', `Footer link ${i + 1}`));
    const nodes = tree(
      node('main', '', [node('textbox', 'User name')]),
      ...links,
      node(
        'dialog',
        'Cookies',
        [node('button', 'Allow all cookies'), node('button', 'Decline optional cookies')],
        modal,
      ),
    );

    const lines = buildSnapshot(nodes, { maxChars: 300 }).text.split('\n');

    expect(lines.slice(0, 4)).toEqual([
      'dialog "Cookies" (modal)',
      '  [1] button "Allow all cookies"',
      '  [2] button "Decline optional cookies"',
      'Behind the dialog (usable once the dialog is closed):',
    ]);
    expect(lines[5]).toBe('  [3] textbox "User name" value=""');
  });

  it('cuts long option lists short but keeps the selected option', () => {
    const selected = {
      properties: [{ name: 'selected', value: { type: 'boolean', value: true } }],
    };
    const options = Array.from({ length: 30 }, (_, i) =>
      node('option', `Language ${i + 1}`, [], i === 24 ? selected : {}),
    );
    const nodes = tree(node('combobox', 'Language', [node('MenuListPopup', '', options)]));

    const text = buildSnapshot(nodes).text;

    expect(text).toContain('[11] option "Language 10"');
    expect(text).not.toContain('Language 11"');
    expect(text).toContain('[12] option "Language 25" (selected)');
    expect(text).toContain("… 19 more options (select takes any option's name)");
  });

  it('keeps what is on screen when a long page does not fit', () => {
    // 60 paragraphs of 100 px each; the screen shows paragraphs 40 to 47.
    const paragraphs = Array.from({ length: 60 }, (_, i) =>
      node('paragraph', '', [node('StaticText', `Paragraph ${i + 1} ${'words '.repeat(12)}`)]),
    );
    const nodes = tree(...paragraphs);
    const boxes = new Map<number, { top: number; bottom: number }>();
    paragraphs.forEach((p, i) =>
      boxes.set(p[0]!.backendDOMNodeId!, { top: i * 100, bottom: i * 100 + 90 }),
    );

    const text = buildSnapshot(nodes, {
      maxChars: 1500,
      layout: { boxes, viewportTop: 3950, viewportBottom: 4750 },
    }).text;

    expect(text).toContain('Paragraph 41 ');
    expect(text).toContain('Paragraph 48 ');
    expect(text).not.toContain('Paragraph 1 ');
    expect(text).toMatch(/^… \d+ lines above the visible part of the page/);
    expect(text).toMatch(/… \d+ more lines below the visible part of the page \(scroll down/);
  });
});

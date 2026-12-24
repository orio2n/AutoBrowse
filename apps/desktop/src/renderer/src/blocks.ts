import type { TaskNode, WorkflowNode, WorkflowNodeKind } from '../../shared/ipc';

/** The blocks of the editor: their names, their first content, and how a card sums them up. */

export interface BlockInfo {
  kind: WorkflowNodeKind;
  label: string;
  icon: string;
  hint: string;
}

export const BLOCK_GROUPS: { title: string; blocks: BlockInfo[] }[] = [
  {
    title: 'In the page',
    blocks: [
      { kind: 'open', label: 'Open a page', icon: '↗', hint: 'Go to an address' },
      { kind: 'fill', label: 'Fill in fields', icon: '✎', hint: 'A form, or a search box' },
      { kind: 'click', label: 'Click', icon: '◉', hint: 'A button or a link, by its name' },
      { kind: 'extract', label: 'Get information', icon: '▤', hint: 'A price, a date, a list…' },
      { kind: 'check', label: 'Check the page', icon: '☑', hint: 'Go on if yes, or if no' },
      { kind: 'summarize', label: 'Summarize', icon: '≡', hint: 'A few sentences' },
    ],
  },
  {
    title: 'Around it',
    blocks: [
      { kind: 'condition', label: 'Only continue if…', icon: '◇', hint: 'Compare a value' },
      { kind: 'notify', label: 'Notify me', icon: '🔔', hint: 'A desktop notification' },
      { kind: 'wait', label: 'Wait', icon: '⏳', hint: 'Pause for a few minutes' },
    ],
  },
  {
    title: 'Experimental',
    blocks: [
      {
        kind: 'run',
        label: 'Let the agent improvise',
        icon: '▶',
        hint: 'It finds its own way to a goal: slower, and less sure',
      },
    ],
  },
];

export const blockInfo = (kind: WorkflowNodeKind): BlockInfo =>
  BLOCK_GROUPS.flatMap((g) => g.blocks).find((b) => b.kind === kind)!;

let localId = 0;
export const newId = () => `n${Date.now().toString(36)}${(localId++).toString(36)}`;

export function newNode(kind: WorkflowNodeKind): WorkflowNode {
  const id = newId();
  const onFailure = 'stop';
  switch (kind) {
    case 'open':
      return { id, kind, url: '', onFailure };
    case 'fill':
      return { id, kind, fields: [{ field: '', value: '' }], onFailure };
    case 'click':
      return { id, kind, what: '', onFailure };
    case 'extract':
      return { id, kind, values: [{ name: '' }], onFailure };
    case 'check':
      return { id, kind, question: '', expect: 'yes', onFailure };
    case 'summarize':
      return { id, kind, source: 'page', onFailure };
    case 'run':
      return { id, kind, goal: '', mode: 'direct', onFailure };
    case 'wait':
      return { id, kind, minutes: 10 };
    case 'condition':
      return { id, kind, check: 'contains', text: '' };
    case 'notify':
      return { id, kind, message: '{{previous}}' };
  }
}

export function isTaskNode(node: WorkflowNode): node is TaskNode {
  return !['run', 'wait', 'condition', 'notify'].includes(node.kind);
}

/** Blocks that cannot do their job without a model. The others ask it only when in doubt. */
export function needsModel(node: WorkflowNode): boolean {
  if (node.kind === 'run') return node.mode !== 'replay' || !node.recording;
  return node.kind === 'check' || node.kind === 'extract' || node.kind === 'summarize';
}

/** Names of the values that blocks before `index` copy from the pages. */
export function copiedValues(nodes: readonly WorkflowNode[], index = nodes.length): string[] {
  return nodes
    .slice(0, index)
    .flatMap((n) => (n.kind === 'extract' ? n.values.map((v) => v.name.trim()) : []))
    .filter(Boolean);
}

export function nodeSummary(node: WorkflowNode): string {
  switch (node.kind) {
    case 'open':
      return `Open ${node.url.replace(/^https?:\/\/(www\.)?/, '')}`;
    case 'fill':
      return `Fill in ${node.fields.map((f) => f.field).join(', ')}`;
    case 'click':
      return `Click ${node.what}${node.optional ? ', if it is there' : ''}`;
    case 'extract':
      return `Get ${node.values.map((v) => v.name).join(', ')}`;
    case 'check':
      return `If ${node.expect}: ${node.question}`;
    case 'summarize':
      return node.source === 'page' ? 'Summarize the page' : 'Summarize the results';
    case 'run':
      return node.goal || 'Let the agent improvise';
    case 'wait':
      return `Wait ${node.minutes} min`;
    case 'condition':
      switch (node.check) {
        case 'succeeded':
          return 'If the previous block succeeded';
        case 'failed':
          return 'If the previous block failed';
        case 'contains':
          return `If ${node.of ?? 'the result'} contains “${node.text ?? ''}”`;
        case 'below':
          return `If ${node.of ?? 'the result'} is below ${node.text ?? ''}`;
        case 'above':
          return `If ${node.of ?? 'the result'} is above ${node.text ?? ''}`;
      }
      break;
    case 'notify':
      return 'Notify me';
  }
  return '';
}

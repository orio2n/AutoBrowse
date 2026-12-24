import {
  describeTask,
  fillVariables,
  isTask,
  normalizeDomain,
  variableNames,
  type Task,
} from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import type { TaskNode, WorkflowNode } from '../shared/ipc';

/** What the workflow engine works out about blocks by itself, without the model. */

export type Values = Readonly<Record<string, string>>;

/** The texts of a task that may hold `{{values}}`. */
function mapTask(task: Task, change: (text: string) => string): Task {
  switch (task.kind) {
    case 'open':
      return { kind: 'open', url: change(task.url) };
    case 'fill':
      return {
        kind: 'fill',
        fields: task.fields.map((f) => ({ field: change(f.field), value: change(f.value) })),
        ...(task.enter ? { enter: true } : {}),
      };
    case 'click':
      return {
        kind: 'click',
        what: change(task.what),
        ...(task.optional ? { optional: true } : {}),
      };
    case 'check':
      return { kind: 'check', question: change(task.question), expect: task.expect };
    case 'extract':
      return {
        kind: 'extract',
        values: task.values.map((v) => ({ ...v, ...(v.what ? { what: change(v.what) } : {}) })),
      };
    case 'summarize':
      return {
        kind: 'summarize',
        source: task.source,
        ...(task.focus ? { focus: change(task.focus) } : {}),
      };
  }
}

export const fillTask = (node: TaskNode, values: Values): Task =>
  mapTask(node, (text) => fillVariables(text, values));

/** The first `{{name}}` of a task that has no value. */
export function missingValue(node: TaskNode, values: Values): string | undefined {
  const known = new Set(Object.keys(values).map((name) => name.trim().toLowerCase()));
  let missing: string | undefined;
  mapTask(node, (text) => {
    missing ??= variableNames(text).find((name) => !known.has(name.toLowerCase()));
    return text;
  });
  return missing;
}

/** One line for a block, for the run log and for other apps. */
export function describeNode(node: WorkflowNode): string {
  if (isTask(node)) return describeTask(node);
  switch (node.kind) {
    case 'run':
      return node.goal;
    case 'wait':
      return `Wait ${node.minutes} min`;
    case 'condition':
      return node.check === 'succeeded' || node.check === 'failed'
        ? `Go on only if the previous block ${node.check}`
        : `Go on only if ${node.of ?? 'the result'} ${{ contains: 'contains', below: 'is below', above: 'is above' }[node.check]} ${node.text ?? ''}`;
    case 'notify':
      return `Notify: ${node.message}`;
  }
}

/**
 * The sites an automation opens by itself: those the user wrote, or put in the table. An address
 * made of something read on a page may lead anywhere, so it asks first.
 */
export function sitesOf(nodes: readonly WorkflowNode[], row: Values): string[] {
  const sites = nodes.flatMap((node) => {
    const url = node.kind === 'open' ? node.url : node.kind === 'run' ? (node.startUrl ?? '') : '';
    const filled = fillVariables(url, row);
    const site =
      url && variableNames(filled).length === 0 ? normalizeDomain(normalizeUrl(filled)) : null;
    return site ? [site] : [];
  });
  // An empty list would mean "anywhere": this name exists nowhere, so every address asks.
  return sites.length > 0 ? [...new Set(sites)] : ['none.invalid'];
}

/**
 * The first number of a text, as people write amounts: "1 234,56 €", "$1,234.56", "1.234 €".
 * Null when there is none.
 */
export function readAmount(text: string): number | null {
  const match = /-?(?:\d{1,3}(?:[\s'’]\d{3})+(?!\d)(?:[.,]\d+)?|\d[\d.,]*)/u.exec(
    text.normalize('NFKC'),
  );
  if (!match) return null;
  let digits = match[0].replace(/[\s'’]/g, '').replace(/[.,]+$/, '');
  const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
  if (last >= 0) {
    const mark = digits[last]!;
    const whole = digits.slice(0, last);
    const rest = digits.slice(last + 1);
    // "1,234" and "1.234.567" count thousands; "1,23", "0.125" and "1.234,5" have decimals.
    const thousands =
      rest.length === 3 &&
      /^-?[1-9]/.test(whole) &&
      !(mark === '.' ? whole.includes(',') : whole.includes('.'));
    digits = thousands ? digits.replace(/[.,]/g, '') : `${whole.replace(/[.,]/g, '')}.${rest}`;
  }
  const amount = Number(digits);
  return Number.isFinite(amount) ? amount : null;
}

export type Verdict = { met: boolean; why: string } | { error: string };

/** Whether a "below", "above" or "contains" condition holds for a value. */
export function compare(
  check: 'contains' | 'below' | 'above',
  name: string,
  value: string,
  text: string,
): Verdict {
  if (check === 'contains') {
    const met = value.toLowerCase().includes(text.toLowerCase());
    return { met, why: `${name} ${met ? 'contains' : 'does not contain'} "${text}"` };
  }
  const amount = readAmount(value);
  const limit = readAmount(text);
  if (amount === null) return { error: `there is no number in ${name} ("${value.slice(0, 80)}")` };
  if (limit === null) return { error: `"${text}" is not a number to compare with` };
  const met = check === 'below' ? amount < limit : amount > limit;
  return { met, why: `${name} is ${value.slice(0, 80)}, ${met ? '' : 'not '}${check} ${text}` };
}

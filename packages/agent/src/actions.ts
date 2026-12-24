import { KEY_NAMES } from '@autobrowse/browser';
import { z } from 'zod';

/**
 * Action schema v1 (ADR-005): the model returns exactly one of these per turn, constrained by the
 * JSON schema generated below. Keep descriptions short and concrete: they end up in the prompt.
 */

const ref = z.number().int().min(0).describe('The [number] of the element in the page snapshot');

export const navigateAction = z.object({
  type: z.literal('navigate'),
  url: z.string().min(1).describe('Absolute URL to open'),
});

export const clickAction = z.object({
  type: z.literal('click'),
  ref,
});

export const typeAction = z.object({
  type: z.literal('type'),
  ref,
  text: z.string().describe('Text to type; replaces the current value'),
  submit: z.boolean().optional().describe('Press Enter after typing'),
});

export const selectAction = z.object({
  type: z.literal('select'),
  ref,
  value: z.string().describe('Visible label or value of the option to choose'),
});

export const pressAction = z.object({
  type: z.literal('press'),
  key: z.enum(KEY_NAMES),
});

export const scrollAction = z.object({
  type: z.literal('scroll'),
  direction: z.enum(['up', 'down']),
  ref: ref.optional().describe('Scrollable element; omit to scroll the page'),
});

export const waitAction = z.object({
  type: z.literal('wait'),
  text: z.string().optional().describe('Wait until this text appears'),
  seconds: z.number().min(0.5).max(30).describe('Maximum time to wait'),
});

export const extractAction = z.object({
  type: z.literal('extract'),
  instruction: z.string().min(1).describe('What information to collect from the page'),
});

export const askUserAction = z.object({
  type: z.literal('ask_user'),
  question: z.string().min(1),
  options: z
    .array(z.string().min(1).max(80))
    .max(5)
    .optional()
    .describe('Short answers to choose from, taken from the page'),
});

export const doneAction = z.object({
  type: z.literal('done'),
  result: z.string().describe('Short summary of what was achieved, or the requested answer'),
});

export const failAction = z.object({
  type: z.literal('fail'),
  reason: z.string().min(1),
});

/** Handed to the mouse model (Dexter-1) when one is running; never offered otherwise. */
export const gestureAction = z.object({
  type: z.literal('gesture'),
  instruction: z
    .string()
    .min(3)
    .max(160)
    .describe('One short English sentence: the mouse task and the thing on screen it applies to'),
});

const folder = z.string().min(1).describe('Name of the folder');

/** Offered only when the user gave access to a folder and the goal needs it (connectors). */
export const listFilesAction = z.object({
  type: z.literal('list_files'),
  folder,
  contains: z.string().optional().describe('Only files whose name contains this'),
});

export const readFileAction = z.object({
  type: z.literal('read_file'),
  folder,
  file: z.string().min(1).describe('Name of a text file'),
});

export const uploadAction = z.object({
  type: z.literal('upload'),
  folder,
  files: z
    .array(z.string().min(1))
    .min(1)
    .max(30)
    .describe('File names, or "images" for all pictures, or a pattern such as "*.pdf"'),
  ref: ref.optional().describe('The button or field that takes the files, if it has a [number]'),
});

const fileActions = [listFilesAction, readFileAction, uploadAction] as const;

const coreActions = [
  navigateAction,
  clickAction,
  typeAction,
  selectAction,
  pressAction,
  scrollAction,
  waitAction,
  extractAction,
  askUserAction,
  doneAction,
  failAction,
] as const;

export const action = z.discriminatedUnion('type', [...coreActions, gestureAction, ...fileActions]);

export type Action = z.infer<typeof action>;
export type ActionType = Action['type'];

/**
 * One model turn: first what is already done (small models skip this check otherwise and keep
 * acting after the goal is reached), then a short reasoning note, then one action.
 */
export const decision = z.object({
  progress: z
    .string()
    .max(200)
    .describe('Which parts of the goal are already done, judging from "Done so far"'),
  thought: z.string().max(300).describe('One or two sentences: what you see and why you act'),
  action,
});

export type Decision = z.infer<typeof decision>;

export interface DecisionSchemaOptions {
  /** Offer the `gesture` action (only when a mouse model is running). */
  gesture?: boolean;
  /** Offer the actions on the user's files (only when the goal needs a folder). */
  files?: boolean;
  /** Actions that lead nowhere on this page (never `done` nor `fail`). */
  without?: readonly ActionType[];
  /** The numbers each action may name. An action with none is not offered. */
  refs?: Partial<Record<'click' | 'type' | 'select', readonly number[]>>;
}

/** The parts of the generated schema that are adjusted to the page. */
interface DecisionSchema {
  properties: {
    action: Partial<Record<'oneOf' | 'anyOf', ActionSchema[]>>;
  };
}
interface ActionSchema {
  properties: { type: { const: ActionType }; ref?: unknown };
}

/** JSON Schema of a decision, for grammar-constrained or `response_format` generation. */
export function decisionJsonSchema(options: DecisionSchemaOptions = {}): Record<string, unknown> {
  const offered = decision.extend({
    action: z.discriminatedUnion('type', [
      ...coreActions,
      ...(options.gesture ? [gestureAction] : []),
      ...(options.files ? fileActions : []),
    ]),
  });
  const schema = z.toJSONSchema(offered, { target: 'draft-7' }) as unknown as DecisionSchema;
  const action = schema.properties.action;
  const branches = action.oneOf ?? action.anyOf ?? [];
  const kept = branches.flatMap((branch) => {
    const type = branch.properties.type.const;
    if (type !== 'done' && type !== 'fail' && options.without?.includes(type)) return [];
    const refs = options.refs?.[type as 'click'];
    if (!refs) return [branch];
    if (refs.length === 0) return [];
    return [{ ...branch, properties: { ...branch.properties, ref: { enum: refs } } }];
  });
  schema.properties.action = { ...action, [action.oneOf ? 'oneOf' : 'anyOf']: kept };
  return schema as unknown as Record<string, unknown>;
}

/** Actions that touch the page, as opposed to control actions the agent loop handles itself. */
export const BROWSER_ACTION_TYPES = [
  'navigate',
  'click',
  'type',
  'select',
  'press',
  'scroll',
  'wait',
] as const satisfies readonly ActionType[];

export type BrowserAction = Extract<Action, { type: (typeof BROWSER_ACTION_TYPES)[number] }>;

export function isBrowserAction(value: Action): value is BrowserAction {
  return (BROWSER_ACTION_TYPES as readonly string[]).includes(value.type);
}

/** One-line, human-readable description of an action for logs and the run view. */
export function describeAction(
  value: Action,
  /** The element it acts on: its name says more than its number, which changes with the page. */
  target?: { role: string; name: string },
): string {
  const on = (ref: number) =>
    target?.name
      ? `"${target.name.length > 60 ? `${target.name.slice(0, 59)}…` : target.name}"`
      : `[${ref}]`;
  switch (value.type) {
    case 'navigate':
      return `Open ${value.url}`;
    case 'click':
      return `Click ${on(value.ref)}`;
    case 'type':
      return `Type "${value.text}" into ${on(value.ref)}${value.submit ? ' and press Enter' : ''}`;
    case 'select':
      return `Choose "${value.value}" in ${on(value.ref)}`;
    case 'press':
      return `Press ${value.key}`;
    case 'scroll':
      return `Scroll ${value.direction}${value.ref === undefined ? '' : ` in ${on(value.ref)}`}`;
    case 'wait':
      return value.text
        ? `Wait up to ${value.seconds}s for "${value.text}"`
        : `Wait ${value.seconds}s`;
    case 'extract':
      return `Extract: ${value.instruction}`;
    case 'ask_user':
      return `Ask: ${value.question}`;
    case 'done':
      return `Done: ${value.result}`;
    case 'fail':
      return `Give up: ${value.reason}`;
    case 'gesture':
      return `Gesture: ${value.instruction}`;
    case 'list_files':
      return `Look in the folder "${value.folder}"${value.contains ? ` for "${value.contains}"` : ''}`;
    case 'read_file':
      return `Read "${value.file}" from the folder "${value.folder}"`;
    case 'upload':
      return `Upload ${value.files.join(', ')} from the folder "${value.folder}"`;
  }
}

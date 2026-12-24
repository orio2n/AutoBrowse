import { runGoal, type RunGoalOptions, type RunStatus } from './agent';
import type { Action } from './actions';
import { detectLanguage } from './language';
import { renderExtraction, type HistoryEntry } from './prompts';
import {
  choosesFromPage,
  findTarget,
  isInformation,
  learnRead,
  readAgain,
  type RecordedAction,
  type RecordedStep,
  type Recording,
} from './recording';
import { relevantPassages } from './feedback';
import type { PlanEvent, StepStatus } from './run-plan';
import { maskSecrets } from './secrets';

/**
 * Replay (ADR-016): does again what a recording holds, through the same loop as a run with the
 * model, so the same gates, secrets, sign-in and cookie rules apply. Only the choice of each
 * action differs. When the page is no longer as it was, the model does that step, and only that
 * one; what it did is returned as a correction for the user to accept.
 */

export interface ReplayOptions extends Omit<
  RunGoalOptions,
  'goal' | 'step' | 'maxSteps' | 'firstActionNumber' | 'onEvent' | 'allowedDomains' | 'decide'
> {
  /** With its variables filled in (`withValues`). */
  recording: Recording;
  onEvent?: (event: PlanEvent) => void;
}

export interface ReplayResult {
  status: RunStatus;
  message: string;
  actions: number;
  tokens: number;
  /** The recording as it should be from now on, when the model had to step in. */
  healed?: Recording;
  /** What changed in it, one line each. */
  changes: string[];
}

/** How many times to look again (every 0.4 s) for an element that is not on the page yet. */
const LOOKS = 10;

/** Actions the model may take to do a step again. */
const MODEL_ACTIONS = 12;

interface Player {
  decide: NonNullable<RunGoalOptions['decide']>;
  /** Actions that ran and did what they did before. */
  readonly played: RecordedAction[];
  /** The action that did not work out, once there is one. */
  missed: RecordedAction | undefined;
}

function player(actions: readonly RecordedAction[]): Player {
  let next = 0;
  let looks = 0;
  let running: RecordedAction | undefined;
  const self: Player = {
    played: [],
    missed: undefined,
    decide(page, last) {
      if (running) {
        // The last action must have done what it did when it was recorded.
        const expected = running.effect;
        const worked =
          last?.ok === true &&
          (expected !== 'page' || last.effect === undefined || last.effect === 'page') &&
          (expected !== 'change' || last.effect !== 'none');
        if (!worked) {
          self.missed = running;
          return null;
        }
        self.played.push(running);
        running = undefined;
      }
      for (;;) {
        const action = actions[next];
        if (!action) return { type: 'done', result: 'Replayed' };
        const chosen = toAction(action, page);
        if (chosen === 'skip') {
          self.played.push(action);
          next += 1;
          continue;
        }
        if (chosen === null) {
          if (action.type !== 'model' && looks++ < LOOKS) return 'wait';
          self.missed = action;
          return null;
        }
        looks = 0;
        next += 1;
        running = action;
        return chosen;
      }
    },
  };
  return self;
}

function toAction(
  action: RecordedAction,
  page: Parameters<Player['decide']>[0],
): Action | 'skip' | null {
  if (action.type === 'model') return null;
  if (action.type === 'upload') {
    const target = action.target ? findTarget(action.target, page) : undefined;
    if (action.target && !target) return null;
    return {
      type: 'upload',
      folder: action.folder,
      files: action.files,
      ...(target ? { ref: target.ref } : {}),
    };
  }
  if (!('target' in action)) {
    const { effect: _effect, ...rest } = action;
    return rest as Action;
  }
  const target = findTarget(action.target, page);
  if (!target) return null;
  switch (action.type) {
    case 'click':
      // A box already as it must be is left alone: a click would undo it.
      if (action.checked !== undefined && target.checked === action.checked) return 'skip';
      return { type: 'click', ref: target.ref };
    case 'type':
      return {
        type: 'type',
        ref: target.ref,
        text: action.text,
        ...(action.submit ? { submit: true } : {}),
      };
    case 'select':
      return { type: 'select', ref: target.ref, value: action.value };
  }
}

/** One line for a recorded action: `Click "Add to cart"`. */
export function describeRecorded(action: RecordedAction): string {
  switch (action.type) {
    case 'navigate':
      return `Open ${action.url}`;
    case 'click':
      return `Click "${action.target.name}"`;
    case 'type':
      return `Type "${action.text}" into "${action.target.name}"`;
    case 'select':
      return `Choose "${action.value}" in "${action.target.name}"`;
    case 'press':
      return `Press ${action.key}`;
    case 'scroll':
      return `Scroll ${action.direction}`;
    case 'wait':
      return `Wait ${action.seconds}s`;
    case 'upload':
      return `Upload ${action.files.join(', ')} from "${action.folder}"`;
    case 'model':
      return action.description;
  }
}

export async function runReplay(options: ReplayOptions): Promise<ReplayResult> {
  const { recording, driver, provider, signal } = options;
  const { goal } = recording;
  const secrets = [...(options.secrets ?? []), ...(options.accounts?.secrets ?? [])];
  const emit = options.onEvent ?? (() => undefined);
  const steps: RecordedStep[] = recording.steps.map((s) => ({ ...s }));
  const results: string[] = [];
  const changes: string[] = [];
  let actions = 0;
  let tokens = 0;
  let read = recording.read;

  const finish = (status: RunStatus, text: string): ReplayResult => {
    const message = maskSecrets(text, secrets);
    emit({ type: 'finished', status, message, steps: actions, tokens });
    const healed =
      status === 'done' && changes.length > 0
        ? { ...recording, steps, ...(read ? { read } : {}), at: new Date().toISOString() }
        : undefined;
    return { status, message, actions, tokens, changes, ...(healed ? { healed } : {}) };
  };
  const setStatus = (index: number, status: StepStatus, message?: string) =>
    emit({ type: 'plan-step', index, status, ...(message ? { message } : {}) });

  for (const [index, step] of steps.entries()) {
    setStatus(index, 'running');
    const common = {
      ...options,
      goal,
      ...(recording.domains.length > 0 ? { allowedDomains: recording.domains } : {}),
    };
    const relay = (recorded?: RecordedAction[]): RunGoalOptions['onEvent'] => {
      return (event) => {
        if (event.type === 'outcome' && event.recorded) recorded?.push(event.recorded);
        if (event.type !== 'finished') emit({ ...event, planStep: index });
      };
    };
    const play = player(step.actions);
    const replayed = await runGoal({
      ...common,
      maxSteps: step.actions.length + 2,
      firstActionNumber: actions + 1,
      decide: play.decide,
      onEvent: relay(),
    });
    // The turn that only says "done" is not an action.
    actions += Math.max(0, replayed.steps - 1);
    if (replayed.status === 'stopped') return finish('stopped', replayed.message);
    // The model would only ask more of a site that refuses.
    if (replayed.status === 'refused') {
      setStatus(index, 'failed', replayed.message);
      return finish('refused', replayed.message);
    }
    if (replayed.status === 'done') {
      results.push('done');
      setStatus(index, 'done');
      continue;
    }
    // What the user refused stays refused: the model must not find another way to do it.
    const last: HistoryEntry | undefined = replayed.history.at(-1);
    if (last && /^The user refused/.test(last.message)) {
      setStatus(index, 'failed', last.message);
      return finish('failed', 'You refused an action of this automation');
    }

    // The page is no longer as it was: the model does this step from here.
    const taken: RecordedAction[] = [];
    const whole = steps.length === 1;
    const run = await runGoal({
      ...common,
      maxSteps: MODEL_ACTIONS,
      firstActionNumber: actions + 1,
      history: replayed.history,
      ...(play.missed
        ? {
            note: `"${describeRecorded(play.missed)}" worked before but not this time: the page has changed. Find what replaces it.`,
          }
        : {}),
      ...(whole
        ? {}
        : {
            step: {
              number: index + 1,
              total: steps.length,
              instruction: step.instruction,
              expect: step.expect,
              earlier: steps
                .slice(0, index)
                .map((s, i) => ({ instruction: s.instruction, result: results[i] ?? 'done' })),
            },
          }),
      onEvent: relay(taken),
    });
    actions += run.steps;
    tokens += run.tokens;
    if (run.status !== 'done') {
      setStatus(index, 'failed', run.message);
      return finish(run.status, run.message);
    }
    results.push(run.message);
    step.actions = [...play.played, ...taken];
    const was = play.missed ? describeRecorded(play.missed) : step.instruction;
    const now = taken.map(describeRecorded).join(', then ') || 'nothing to do any more';
    changes.push(`Step ${index + 1}: ${was} → ${now}`);
    setStatus(index, 'done', run.message);
  }

  if (recording.result !== undefined) return finish('done', recording.result);

  // The answer is information: read it again, never repeat the old one.
  try {
    const pageText = (await driver.pageText?.()) ?? (await driver.snapshot()).text;
    const again = read ? readAgain(read, pageText) : null;
    if (again !== null) return finish('done', again);
    const response = await provider.chat({
      messages: renderExtraction(
        goal,
        maskSecrets(relevantPassages(pageText, goal, 9000), secrets),
        detectLanguage(goal),
      ),
      maxTokens: 300,
      ...(signal ? { signal } : {}),
    });
    tokens += (response.usage?.promptTokens ?? 0) + (response.usage?.completionTokens ?? 0);
    const answer = response.content.trim();
    const learned = learnRead(answer, pageText);
    if (learned) {
      read = learned;
      changes.push(`The answer is read from a new place on the page: ${answer}`);
    }
    return finish('done', answer);
  } catch (error) {
    if (signal?.aborted) return finish('stopped', 'Stopped by the user');
    return finish('error', error instanceof Error ? error.message : String(error));
  }
}

/** Build the recording of a run that ended well. Undefined when there is nothing to repeat. */
export function makeRecording(input: {
  goal: string;
  /** The page open when the run started, when the automation does not set one. */
  startedOn?: string;
  /** Steps of the plan, if the run had one, with how each ended. */
  steps?: readonly { instruction: string; expect: string; status: StepStatus }[];
  domains?: readonly string[];
  /** Actions that worked, in order, with their step. */
  actions: readonly { planStep?: number; recorded: RecordedAction }[];
  answer: string;
  /** Text of the page the run ended on. */
  pageText: string;
}): Recording | undefined {
  if (input.actions.length === 0 && !input.startedOn) return undefined;
  const steps: RecordedStep[] = [];
  let carried: RecordedAction[] = [];
  const plan = input.steps?.length
    ? input.steps
    : [{ instruction: input.goal, expect: '', status: 'done' as const }];
  plan.forEach((step, index) => {
    const own = input.actions.filter((a) => (a.planStep ?? 0) === index).map((a) => a.recorded);
    // What a wrong turn did still counts: the next step started from there.
    if (step.status !== 'done') {
      carried.push(...own);
      return;
    }
    const actions = [...carried, ...own];
    carried = [];
    if (actions.length > 0) {
      steps.push({ instruction: step.instruction, expect: step.expect, actions });
    }
  });
  if (steps.length === 0) steps.push({ instruction: input.goal, expect: '', actions: [] });
  const first = steps[0]!;
  if (
    input.startedOn &&
    /^https?:/i.test(input.startedOn) &&
    first.actions[0]?.type !== 'navigate'
  ) {
    first.actions.unshift({ type: 'navigate', url: input.startedOn, effect: 'page' });
  }
  const information = isInformation(input.goal, input.answer);
  const read = information ? learnRead(input.answer, input.pageText) : undefined;
  return {
    goal: input.goal,
    steps,
    domains: [...(input.domains ?? [])],
    ...(information ? (read ? { read } : {}) : { result: input.answer }),
    ...(choosesFromPage(input.goal) ? { choice: true as const } : {}),
    at: new Date().toISOString(),
  };
}

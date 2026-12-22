import { isPointerSurface, type BrowserDriver, type PointerSurface } from '@autobrowse/browser';
import { chatJson, type LlmProvider } from '@autobrowse/inference';
import { errorMessage } from '@autobrowse/shared';
import {
  decision as decisionSchema,
  decisionJsonSchema,
  describeAction,
  isBrowserAction,
  type Action,
  type Decision,
} from './actions';
import { goalAcceptsCookies } from './cookies';
import { executeAction } from './execute';
import { gateFor, type Gate } from './gates';
import { gestureSucceeded, newPageText, pressGuard, type Hands } from './hands';
import { detectLanguage } from './language';
import { renderExtraction, renderTurn, type HistoryEntry, type StepContext } from './prompts';
import { fillSecrets, maskDeep, maskSecrets, secretNames, type AgentSecret } from './secrets';

/**
 * The M1 agent loop: observe → decide → (gate) → act → repeat, one schema-constrained action per
 * turn (ADR-005), until the model says done or fail, the user stops, or the step budget runs out.
 */

export type RunStatus = 'done' | 'failed' | 'stopped' | 'max-steps' | 'error';

export type AgentEvent =
  | { type: 'thinking'; step: number }
  | { type: 'decision'; step: number; thought: string; action: Action; description: string }
  | { type: 'gate'; step: number; gate: Gate; description: string }
  | { type: 'outcome'; step: number; ok: boolean; message: string }
  /** Something the browser did by itself before the step, such as refusing cookies. */
  | { type: 'notice'; step: number; message: string }
  | { type: 'finished'; status: RunStatus; message: string; steps: number; tokens: number };

export interface ConfirmRequest {
  gate: Gate;
  action: Action;
  description: string;
}

export interface RunGoalOptions {
  goal: string;
  driver: BrowserDriver;
  provider: LlmProvider;
  /** Ask the user to allow a gated action; resolve `false` to refuse it. */
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** Ask the user a question; resolve `null` if nobody answers. */
  askUser?: (question: string) => Promise<string | null>;
  onEvent?: (event: AgentEvent) => void;
  signal?: AbortSignal;
  maxSteps?: number;
  allowedDomains?: string[];
  /** A mouse model for the `gesture` action. Offered to the planner only when set. */
  hands?: Hands;
  /** Where the hands act; defaults to the driver when it offers pixel-level access. */
  pointerSurface?: PointerSurface;
  /**
   * Cookie banners: "refuse" (the default) closes them with their most privacy-preserving button
   * before each step; "leave" lets the model deal with them. A goal that asks to accept cookies
   * counts as "leave".
   */
  cookieBanners?: 'refuse' | 'leave';
  /**
   * The user's stored secrets. The goal names the ones the agent may type, as `{{secret:name}}`;
   * all of them are masked in what the model, the events and the result can see.
   */
  secrets?: readonly AgentSecret[];
  /**
   * Sampling temperature for decisions. 0 (the default) picks the most likely action; the bench
   * uses a little more to measure how often a task succeeds rather than one fixed sample.
   */
  temperature?: number;
  /** When running a plan: the step this run works on. `maxSteps` then counts its actions. */
  step?: StepContext;
  /** Number of the first action, so a plan's actions are numbered across its steps. */
  firstActionNumber?: number;
  /** Awaited before each action: a plan run waits here while the user has paused it. */
  checkpoint?: () => Promise<void>;
  /** Actions already done towards this goal or step (a retry continues from them). */
  history?: readonly HistoryEntry[];
  /** A note for the first turn, such as why a step must be tried again. */
  note?: string;
}

export interface RunResult {
  status: RunStatus;
  /** The model's answer or summary for `done`, otherwise why the run ended. */
  message: string;
  steps: number;
  tokens: number;
  history: HistoryEntry[];
}

/** Same action this many times in a row without progress: nudge, then stop. */
const REPEAT_NUDGE = 3;
const REPEAT_STOP = 5;

export async function runGoal(options: RunGoalOptions): Promise<RunResult> {
  const { goal, driver, provider, signal } = options;
  const maxSteps = options.maxSteps ?? 20;
  const secrets = options.secrets ?? [];
  const named = secretNames(`${goal} ${options.step?.instruction ?? ''}`);
  const offered = secrets.filter((s) => named.includes(s.name));
  // Every event leaves masked: the step log and the session history never hold a secret value.
  const emit = (event: AgentEvent) => options.onEvent?.(maskDeep(event, secrets));
  const history: HistoryEntry[] = [...(options.history ?? [])];
  const surface = options.pointerSurface ?? (isPointerSurface(driver) ? driver : undefined);
  const hands = surface ? options.hands : undefined;
  const schema = { name: 'decision', schema: decisionJsonSchema({ gesture: Boolean(hands) }) };
  let tokens = 0;
  // `step` numbers actions for the events; `offset` makes a plan's numbering continue.
  const offset = Math.max(0, (options.firstActionNumber ?? 1) - 1);
  let step = offset;
  let repeats = 0;
  let note: string | undefined = options.note;
  const refuseCookies =
    (options.cookieBanners ?? 'refuse') === 'refuse' && !goalAcceptsCookies(goal)
      ? driver.refuseCookies?.bind(driver)
      : undefined;
  let lastPageUrl: string | undefined;

  const finish = (status: RunStatus, result: string): RunResult => {
    const message = maskSecrets(result, secrets);
    emit({ type: 'finished', status, message, steps: step - offset, tokens });
    return { status, message, steps: step - offset, tokens, history };
  };
  const record = (raw: HistoryEntry) => {
    const entry = maskDeep(raw, secrets);
    const previous = history.at(-1);
    // Count the same action in a row, whatever it returned: retrying it is rarely progress.
    repeats = previous && previous.description === entry.description ? repeats + 1 : 1;
    history.push(entry);
    emit({ type: 'outcome', step, ok: entry.ok, message: entry.message });
  };

  try {
    while (step - offset < maxSteps) {
      if (signal?.aborted) return finish('stopped', 'Stopped by the user');
      if (options.checkpoint) {
        await options.checkpoint();
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
      }
      step += 1;
      emit({ type: 'thinking', step });

      const pageUrl = refuseCookies ? await driver.currentUrl().catch(() => '') : '';
      // Only web pages have cookie banners (not a blank tab or the app's own pages).
      if (refuseCookies && /^https?:/i.test(pageUrl)) {
        // Consent scripts often load after the page: give a new page a moment to show its banner.
        const waitMs = pageUrl !== lastPageUrl ? 800 : 0;
        lastPageUrl = pageUrl;
        const refusal = await refuseCookies({ waitMs }).catch(() => null);
        if (refusal) {
          const message = `Refused optional cookies: clicked "${refusal.label}"`;
          emit({ type: 'notice', step, message });
          history.push({
            description: 'Cookie banner (handled by the browser)',
            ok: true,
            message: `${message}; the banner is closed`,
          });
        }
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
      }

      const seen = await driver.snapshot();
      // What the model reads: a page that shows a secret (a text field, an echo) shows its placeholder.
      const snapshot = {
        ...seen,
        text: maskSecrets(seen.text, secrets),
        title: maskSecrets(seen.title, secrets),
        url: maskSecrets(seen.url, secrets),
      };
      if (repeats >= REPEAT_STOP) {
        return finish('failed', 'The agent kept repeating the same action without progress');
      }
      if (repeats >= REPEAT_NUDGE) {
        note =
          'You repeated the same action several times without progress. Do something different, or reply done or fail.';
      }

      const { value, responses } = await chatJson<Decision>(
        provider,
        {
          messages: renderTurn({
            goal,
            page: snapshot.text,
            location: `${snapshot.title || '(untitled)'} — ${snapshot.url}`,
            elementCount: snapshot.elements.size,
            history,
            note,
            gesture: Boolean(hands),
            ...(options.step ? { step: options.step } : {}),
            secrets: offered.map((secret) => ({
              name: secret.name,
              ...(secret.site ? { site: secret.site } : {}),
            })),
          }),
          jsonSchema: schema,
          maxTokens: 400,
          ...(options.temperature ? { temperature: options.temperature } : {}),
          ...(signal ? { signal } : {}),
        },
        (raw) => {
          const parsed = decisionSchema.safeParse(raw);
          return parsed.success
            ? { ok: true, value: parsed.data }
            : {
                ok: false,
                error: parsed.error.issues
                  .map((i) => `${i.path.join('.')}: ${i.message}`)
                  .join('; '),
              };
        },
      );
      note = undefined;
      for (const r of responses)
        tokens += (r.usage?.promptTokens ?? 0) + (r.usage?.completionTokens ?? 0);
      if (signal?.aborted) return finish('stopped', 'Stopped by the user');

      const { action, thought } = value;
      const description = describeAction(action);
      emit({ type: 'decision', step, thought, action, description });

      switch (action.type) {
        case 'done':
          return finish('done', action.result);
        case 'fail':
          return finish('failed', action.reason);
        case 'ask_user': {
          const answer = (await options.askUser?.(action.question)) ?? null;
          record({
            description,
            ok: answer !== null,
            message: answer === null ? 'No answer from the user' : `The user answered: ${answer}`,
          });
          continue;
        }
        case 'extract': {
          const response = await provider.chat({
            messages: renderExtraction(action.instruction, snapshot.text, detectLanguage(goal)),
            maxTokens: 300,
            ...(signal ? { signal } : {}),
          });
          tokens += (response.usage?.promptTokens ?? 0) + (response.usage?.completionTokens ?? 0);
          record({ description, ok: true, message: `Found: ${response.content.trim()}` });
          continue;
        }
      }

      if (action.type === 'gesture') {
        if (!hands || !surface) {
          record({
            description,
            ok: false,
            message: 'No mouse model is running: use click, type or select',
          });
          continue;
        }
        // An instruction that names something irreversible is approved up front, like a click.
        const gate = gateFor(
          { type: 'click', ref: 0 },
          { target: { role: 'button', name: action.instruction } },
        );
        let approved = false;
        if (gate) {
          emit({ type: 'gate', step, gate, description });
          approved = await options.confirm({ gate, action, description });
          if (signal?.aborted) return finish('stopped', 'Stopped by the user');
          if (!approved) {
            record({
              description,
              ok: false,
              message: 'The user refused this action. Do not try it again.',
            });
            continue;
          }
        }
        const before = await driver.currentUrl().catch(() => '');
        const result = await hands.perform(action.instruction, surface, {
          ...(signal ? { signal } : {}),
          checkPress: pressGuard(surface, {
            approved,
            ...(options.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
          }),
        });
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        const after = await driver.currentUrl().catch(() => '');
        let change: string;
        if (after && after !== before) {
          change = ` → the page is now ${after}`;
        } else {
          // Small models miss what a gesture changed: say which text appeared ("Delivered!").
          const appeared = await driver
            .snapshot()
            .then((next) => newPageText(snapshot.text, maskSecrets(next.text, secrets)))
            .catch(() => []);
          change =
            appeared.length > 0
              ? ` → same address; the page now shows: ${appeared.map((t) => `"${t}"`).join(', ')}`
              : ' → same address; the page text did not change';
        }
        record({
          description,
          ok: gestureSucceeded(result),
          message: `${result.message}${change}`,
        });
        continue;
      }

      if (!isBrowserAction(action)) continue;

      // An action that already ran twice in a row without effect is not run a third time.
      const last = history.at(-1);
      if (repeats >= 2 && last?.description === description && /same address/.test(last.message)) {
        record({
          description,
          ok: false,
          message:
            'Not done: this exact action already ran twice and changed nothing. Choose a different action, or reply done if the goal is already achieved.',
        });
        continue;
      }
      const ref = 'ref' in action ? action.ref : undefined;
      const target = ref === undefined ? undefined : driver.element(ref);
      if (ref !== undefined && !target) {
        record({ description, ok: false, message: `There is no element [${ref}] on this page` });
        continue;
      }

      // Secrets: fill the placeholders on the secret's own site, after the user allows any secret
      // that has no site. The action and its description keep the placeholder.
      let toRun: typeof action = action;
      if (action.type === 'type' && secretNames(action.text).length > 0) {
        const pageAddress = await driver.currentUrl().catch(() => '');
        const fill = fillSecrets(action.text, offered, pageAddress);
        if (!fill.ok) {
          record({ description, ok: false, message: fill.message });
          continue;
        }
        let refused = false;
        for (const secret of fill.unrestricted) {
          const secretGate: Gate = {
            kind: 'secret',
            reason: `The secret "${secret.name}" has no site set. Type it on ${hostOf(pageAddress)}?`,
          };
          emit({ type: 'gate', step, gate: secretGate, description });
          if (!(await options.confirm({ gate: secretGate, action, description }))) refused = true;
          if (signal?.aborted) return finish('stopped', 'Stopped by the user');
          if (refused) break;
        }
        if (refused) {
          record({
            description,
            ok: false,
            message: 'The user refused to type this secret here. Do not try it again.',
          });
          continue;
        }
        toRun = { ...action, text: fill.text };
      }

      const gate = gateFor(action, {
        ...(target ? { target } : {}),
        ...(options.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
      });
      if (target) await driver.highlight(target.ref).catch(() => undefined);
      if (gate) {
        emit({ type: 'gate', step, gate, description });
        const allowed = await options.confirm({ gate, action, description });
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        if (!allowed) {
          await driver.highlight(null).catch(() => undefined);
          record({
            description,
            ok: false,
            message: 'The user refused this action. Do not try it again.',
          });
          continue;
        }
      } else if (target) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }

      const before = await driver.currentUrl().catch(() => '');
      const outcome = await executeAction(driver, toRun);
      await driver.highlight(null).catch(() => undefined);
      // Tell the model what changed: small models often miss that a click opened something.
      const after = await driver.currentUrl().catch(() => '');
      const change =
        outcome.ok && action.type !== 'navigate'
          ? after && after !== before
            ? ` → the page is now ${after}`
            : ' → same address'
          : '';
      record({ description, ok: outcome.ok, message: `${outcome.message}${change}` });
    }
    return finish('max-steps', `Stopped after ${maxSteps} steps without finishing`);
  } catch (error) {
    if (signal?.aborted) return finish('stopped', 'Stopped by the user');
    return finish('error', errorMessage(error));
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url || 'this page';
  }
}

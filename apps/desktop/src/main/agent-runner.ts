import {
  describeSignIn,
  makeRecording,
  maskSecrets,
  planGoal,
  runGoal,
  runPlan,
  runReplay,
  type AgentEvent,
  type AskDetails,
  type Plan,
  type PlanEvent,
  type RecordedAction,
  type Recording,
  type RunStatus,
} from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import type { LlmProvider } from '@autobrowse/inference';
import { errorMessage } from '@autobrowse/shared';
import type {
  AccountSignInView,
  AgentEventView,
  AgentRequest,
  RunGoalOptions,
} from '../shared/ipc';
import type { AccountVault } from './accounts';
import type { AutomationBrowser } from './automation-browser';
import type { ConnectorStore } from './connectors';
import type { DexterService } from './dexter';
import type { ModelService } from './models';
import type { SecretVault } from './secrets';
import type { SessionStore } from './store';

/** How a run ended, for workflows. */
export interface RunOutcome {
  status: RunStatus;
  message: string;
  sessionId?: string;
  /** What it did, to replay it; after a replay, only when the model had to correct it. */
  recording?: Recording;
  changes?: string[];
}

type RequestInput =
  | Omit<Extract<AgentRequest, { kind: 'confirm' }>, 'id'>
  | Omit<Extract<AgentRequest, { kind: 'ask' }>, 'id'>
  | Omit<Extract<AgentRequest, { kind: 'step-failed' }>, 'id'>;

/** Actions one plan step may take; a goal run without a plan gets more. */
const ACTIONS_PER_STEP = 12;
const ACTIONS_PER_GOAL = 25;

/**
 * Runs one goal at a time, directly or as a plan of steps, relays the agent's events and
 * questions to the UI, and records every run as a session (and, for automations, as one of its
 * runs). A run can be paused between two actions.
 */
export class AgentRunner {
  private controller: AbortController | null = null;
  /** A goal is waiting for its model to load. */
  private starting = false;
  /** A sign-in started from the Accounts section is using the browser. */
  private signingIn = false;
  private nextRequestId = 1;
  private pending = new Map<number, (value: boolean | string | null) => void>();
  /** While paused: resolves when the user resumes or stops. */
  private pauseGate: { promise: Promise<void>; release: () => void } | null = null;

  constructor(
    private readonly browser: AutomationBrowser,
    private readonly models: ModelService,
    private readonly dexter: DexterService,
    private readonly sessions: SessionStore,
    private readonly secrets: SecretVault,
    private readonly accounts: AccountVault,
    private readonly connectors: ConnectorStore,
    private readonly send: (event: AgentEventView) => void,
  ) {}

  get running(): boolean {
    return this.controller !== null || this.signingIn;
  }

  /** Ask the model for a plan of the goal, for the user to read and edit before it runs. */
  async plan(typedGoal: string): Promise<Plan> {
    const provider = await this.readyProvider();
    const goal = maskSecrets(typedGoal, [
      ...this.secrets.reveal(),
      ...this.accounts.forRun().secrets,
    ]);
    const { plan } = await planGoal(goal, provider);
    return plan;
  }

  /** Run a goal, or its plan, to the end; resolves with how it ended and its session. */
  async run(typedGoal: string, options: RunGoalOptions = {}): Promise<RunOutcome> {
    if (this.controller || this.starting) {
      throw new Error('A goal is already running. Stop it first.');
    }
    if (this.signingIn) throw new Error('A sign-in is in progress. Try again in a moment.');
    const { recording } = options;
    let provider: LlmProvider;
    try {
      // A replay loads the model only if the page has changed.
      provider = recording ? this.providerIfNeeded() : await this.readyProvider();
    } catch (error) {
      const message = errorMessage(error);
      this.send({ type: 'finished', status: 'error', message, steps: 0, tokens: 0 });
      return { status: 'error', message };
    }

    const controller = new AbortController();
    this.controller = controller;
    // A stored secret typed in full in the goal becomes its placeholder: the model, the session
    // history and the step log never see it.
    const secrets = this.secrets.reveal();
    const accounts = this.accounts.forRun();
    const goal = maskSecrets(typedGoal, [...secrets, ...accounts.secrets]);
    // A replay shows its steps like a plan.
    const steps = recording?.steps.map(({ instruction, expect }) => ({ instruction, expect }));
    const plan = steps
      ? { goal, steps, domains: recording!.domains }
      : options.plan
        ? { ...options.plan, goal }
        : undefined;
    const hands = this.dexter.hands;
    const model = hands && !recording ? `${provider.model} + ${hands.name}` : provider.model;
    const session = this.sessions.start({
      goal,
      model,
      ...(options.startUrl ? { startUrl: options.startUrl } : {}),
      ...(options.automationId ? { automationId: options.automationId } : {}),
      ...(plan ? { plan } : {}),
    });
    const sentTo = this.models.state().active?.sentTo;
    this.send({
      type: 'started',
      goal,
      model,
      sessionId: session.id,
      ...(sentTo ? { sentTo } : {}),
      ...(plan ? { plan } : {}),
      ...(plan && options.fromStep ? { fromStep: options.fromStep } : {}),
    });

    const actions: { planStep?: number; recorded: RecordedAction }[] = [];
    const record = (event: AgentEvent | PlanEvent) => {
      if (event.type === 'plan-step') {
        this.sessions.updatePlanStep(session.id, event.index, {
          status: event.status,
          ...(event.status === 'done' && event.message ? { result: event.message } : {}),
        });
      } else if (event.type === 'plan-add') {
        this.sessions.addPlanStep(session.id, event.index, event.step);
      } else if (event.type === 'plan-checks') {
        this.sessions.setPlanChecks(session.id, event.checks, event.domains);
      } else if (event.type === 'decision') {
        this.sessions.updateStep(session.id, event.step, {
          action: event.description,
          thought: event.thought,
          ...('planStep' in event ? { planStep: event.planStep } : {}),
        });
      } else if (event.type === 'outcome') {
        this.sessions.updateStep(session.id, event.step, { ok: event.ok, outcome: event.message });
        if (event.recorded) {
          actions.push({
            recorded: event.recorded,
            ...('planStep' in event ? { planStep: event.planStep } : {}),
          });
        }
      } else if (event.type === 'notice') {
        this.sessions.addNote(session.id, event.step, event.message);
      } else if (event.type === 'finished') {
        void this.browser.driver
          .currentUrl()
          .catch(() => '')
          .then((endUrl) => {
            this.sessions.finish(session.id, {
              status: event.status,
              message: event.message,
              tokens: event.tokens,
              ...(endUrl ? { endUrl } : {}),
            });
          });
      }
    };
    let outcome: RunOutcome = {
      status: 'error',
      message: 'The run ended without a result',
      sessionId: session.id,
    };
    const relay = (event: AgentEvent | PlanEvent) => {
      if (event.type === 'finished') {
        outcome = { status: event.status, message: event.message, sessionId: session.id };
      }
      record(event);
      this.send(event);
    };

    const common = {
      driver: this.browser.driver,
      provider,
      signal: controller.signal,
      secrets,
      accounts,
      connectors: this.connectors.forRun(),
      ...(sentTo ? { sentTo } : {}),
      ...(hands ? { hands } : {}),
      askWhenStuck: options.askWhenStuck ?? true,
      checkpoint: () => this.pauseGate?.promise ?? Promise.resolve(),
      confirm: async (request: Parameters<Parameters<typeof runGoal>[0]['confirm']>[0]) =>
        (await this.request({
          kind: 'confirm',
          gate: request.gate,
          description: request.description,
          ...(request.action ? { action: request.action } : {}),
        })) === true,
      askUser: async (question: string, details: AskDetails = {}) => {
        const answer = await this.request({ kind: 'ask', question, ...details });
        return typeof answer === 'string' && answer.trim() ? answer : null;
      },
    };

    try {
      if (options.startUrl) {
        try {
          const start = normalizeUrl(options.startUrl);
          if (!/^https?:/i.test(start)) throw new Error('it is not a web address');
          await this.browser.driver.navigate(start);
        } catch (error) {
          relay({
            type: 'finished',
            status: 'error',
            message: `Could not open ${options.startUrl}: ${errorMessage(error)}`,
            steps: 0,
            tokens: 0,
          });
          return outcome;
        }
      }
      if (recording) {
        const replayed = await runReplay({
          ...common,
          recording: { ...recording, goal },
          onEvent: relay,
        });
        if (replayed.healed) {
          outcome = { ...outcome, recording: replayed.healed, changes: replayed.changes };
        }
        return outcome;
      }
      const startedOn = options.startUrl
        ? undefined
        : await this.browser.driver.currentUrl().catch(() => undefined);
      if (plan) {
        await runPlan({
          ...common,
          plan,
          maxActionsPerStep: ACTIONS_PER_STEP,
          ...(options.fromStep ? { fromStep: options.fromStep } : {}),
          ...(options.earlierResults
            ? { earlierResults: options.earlierResults.map((r) => r ?? undefined) }
            : {}),
          onEvent: relay,
          onStepFailed: async ({ index, message }) => {
            const answer = await this.request({ kind: 'step-failed', index, message });
            if (answer === 'retry' || answer === 'skip') return answer;
            if (typeof answer !== 'string' || answer === 'stop' || !answer.trim()) return 'stop';
            return { tell: maskSecrets(answer.trim(), [...secrets, ...accounts.secrets]) };
          },
        });
      } else {
        await runGoal({ ...common, goal, maxSteps: ACTIONS_PER_GOAL, onEvent: relay });
      }
      if (outcome.status === 'done') {
        const known = [...secrets, ...accounts.secrets];
        const pageText = await this.browser.driver.pageText().catch(() => '');
        const ran = this.sessions.get(session.id)?.plan;
        const made = makeRecording({
          goal,
          ...(startedOn ? { startedOn: maskSecrets(startedOn, known) } : {}),
          ...(ran ? { steps: ran.steps, domains: ran.domains } : {}),
          actions,
          answer: outcome.message,
          pageText: maskSecrets(pageText, known),
        });
        if (made) {
          this.sessions.setRecording(session.id, made);
          outcome = { ...outcome, recording: made };
        }
      }
    } finally {
      this.controller = null;
      this.setPaused(false);
      this.closeAll();
    }
    return outcome;
  }

  /** Open an account's sign-in page and sign in, for the Accounts section. No model is involved. */
  async signIn(id: string): Promise<AccountSignInView> {
    if (this.running || this.starting) {
      throw new Error('The browser is busy with a goal. Stop it or wait for it to end.');
    }
    const account = this.accounts.reveal().find((a) => a.id === id);
    if (!account) throw new Error('The password of this account cannot be read. Type it again.');
    this.signingIn = true;
    const { driver } = this.browser;
    try {
      await driver.navigate(account.loginUrl ?? `https://${account.site}`);
      await driver.refuseCookies({ waitMs: 1500 }).catch(() => null);
      const { site, username, password } = account;
      const found = await driver.hasSignInForm({ waitMs: 5000 });
      const result = found ? await driver.signIn({ site, username, password }) : null;
      if (!result) {
        return {
          ok: false,
          message: `No sign-in form on this page of ${site}. You may be signed in already, or the site wants to check you are human: look at the page. If it is the wrong page, edit the account.`,
        };
      }
      this.accounts.record(id, result.status);
      return { ok: result.status === 'signed-in', message: describeSignIn(account, result.status) };
    } finally {
      this.signingIn = false;
    }
  }

  /** Hold the run before its next action, or let it go on. */
  setPaused(paused: boolean): void {
    if (paused && !this.pauseGate && this.controller) {
      let release = () => undefined as void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.pauseGate = { promise, release };
      this.send({ type: 'paused', paused: true });
    } else if (!paused && this.pauseGate) {
      this.pauseGate.release();
      this.pauseGate = null;
      this.send({ type: 'paused', paused: false });
    }
  }

  stop(): void {
    this.controller?.abort();
    this.setPaused(false);
    this.closeAll();
  }

  answer(id: number, value: boolean | string | null): void {
    const resolve = this.pending.get(id);
    if (!resolve) return;
    this.pending.delete(id);
    this.send({ type: 'request-closed', id });
    resolve(value);
  }

  /** The chosen model, loaded if it was not yet. Throws a message for the user otherwise. */
  private async readyProvider(): Promise<LlmProvider> {
    this.starting = true;
    const provider = await this.models.ensureReady().finally(() => {
      this.starting = false;
    });
    if (provider) return provider;
    const active = this.models.state().active;
    throw new Error(
      active?.status === 'error'
        ? `Could not load ${active.label}: ${active.detail ?? 'unknown error'}`
        : 'No model is ready. Download one and press Use in the Models tab.',
    );
  }

  /** Stands for the model during a replay: loads the chosen one on the first question to it. */
  private providerIfNeeded(): LlmProvider {
    let ready: Promise<LlmProvider> | undefined;
    return {
      id: 'replay',
      label: 'Replay',
      model: 'Replay, no model',
      chat: async (request) => {
        ready ??= this.readyProvider();
        return (await ready).chat(request);
      },
      listModels: async () => [],
    };
  }

  private request(input: RequestInput): Promise<boolean | string | null> {
    const id = this.nextRequestId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.send({ type: 'request', request: { ...input, id } as AgentRequest });
    });
  }

  /** Refuse whatever is still waiting: stopping must never leave a gate open. */
  private closeAll(): void {
    for (const [id, resolve] of this.pending) {
      this.send({ type: 'request-closed', id });
      resolve(null);
    }
    this.pending.clear();
  }
}

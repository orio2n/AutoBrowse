import {
  describeSignIn,
  draftAutomation,
  makeRecording,
  maskSecrets,
  planGoal,
  runGoal,
  runPlan,
  runReplay,
  runTask,
  type AgentEvent,
  type AskDetails,
  type AutomationDraft,
  type Plan,
  type PlanEvent,
  type RecordedAction,
  type Recording,
  type RecordedTarget,
  type RunStatus,
  type Task,
  type TaskResult,
  type UserAnswer,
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

/** The blocks of an automation, run one by one as a single session. */
export interface BlockRun {
  readonly sessionId: string;
  /** Do block `index` of the ones it was started with. Never throws. */
  run(index: number, task: Task, input: BlockInput): Promise<TaskResult>;
  /** Must be called once, whatever happened: until then, no other run can start. */
  end(status: RunStatus, message: string): void;
}

export interface BlockInput {
  /** What the blocks before it found. */
  results: string;
  targets?: Record<string, RecordedTarget>;
}

export interface BlockRunOptions {
  automationId: string;
  /** Sites it may open without asking. */
  allowedDomains: string[];
  startedBy?: 'mcp';
}

type RequestInput =
  | Omit<Extract<AgentRequest, { kind: 'confirm' }>, 'id'>
  | Omit<Extract<AgentRequest, { kind: 'ask' }>, 'id'>
  | Omit<Extract<AgentRequest, { kind: 'step-failed' }>, 'id'>;

/** Actions one plan step may take; a goal run without a plan gets more. */
const ACTIONS_PER_STEP = 12;
const ACTIONS_PER_GOAL = 25;

/** Who gets the result of a run started over MCP, and so whatever text it read. */
const MCP_CLIENT = 'the app that started this run';

/**
 * Runs one goal or one automation's blocks at a time, a goal directly or as a plan of steps, relays the agent's events and
 * questions to the UI, and records every run as a session (and, for automations, as one of its
 * runs). A run can be paused between two actions.
 */
export class AgentRunner {
  private controller: AbortController | null = null;
  /** A goal is waiting for its model to load. */
  private starting = false;
  /** A sign-in started from the Accounts section is using the browser. */
  private signingIn = false;
  /** The user has the browser for themselves, to record a task. */
  private held = false;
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

  /** The browser is taken: by a run, a sign-in or a recording. */
  get running(): boolean {
    return this.controller !== null || this.starting || this.signingIn || this.held;
  }

  /** Keep runs off the browser while the user records a task, until the result is called. */
  hold(): () => void {
    if (this.running) {
      throw new Error('The browser is busy with a run. Stop it, or wait for it to end.');
    }
    this.held = true;
    return () => {
      this.held = false;
    };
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

  /** Ask the model for the blocks of an automation, for the user to correct and save. */
  async draft(description: string): Promise<AutomationDraft> {
    if (this.running && !this.held) {
      throw new Error('The model is busy with a run. Try again when it is over.');
    }
    const provider = await this.readyProvider();
    const known = [...this.secrets.reveal(), ...this.accounts.forRun().secrets];
    return draftAutomation(maskSecrets(description, known), provider);
  }

  /** Start the blocks of an automation. The model loads on the first question to it, if any. */
  startBlocks(name: string, steps: readonly string[], options: BlockRunOptions): BlockRun {
    if (this.running) throw new Error('Another run is in progress');
    const controller = new AbortController();
    this.controller = controller;
    const secrets = this.secrets.reveal();
    const accounts = this.accounts.forRun();
    const known = [...secrets, ...accounts.secrets];
    const { automationId, allowedDomains, startedBy } = options;
    const active = this.models.state().active;
    const model = active?.label ?? 'No model';
    const plan: Plan = {
      goal: name,
      steps: steps.map((step) => ({ instruction: maskSecrets(step, known), expect: '' })),
      domains: allowedDomains,
    };
    const from = { automationId, ...(startedBy ? { startedBy } : {}) };
    const session = this.sessions.start({ goal: name, model, ...from, plan, blocks: true });
    this.send({
      type: 'started',
      goal: name,
      model,
      sessionId: session.id,
      ...(active?.sentTo ? { sentTo: active.sentTo } : {}),
      ...(startedBy ? { startedBy } : {}),
      plan,
      blocks: true,
    });
    const relay = (event: AgentEvent | PlanEvent) => {
      this.record(session.id, event);
      this.send(event);
    };
    const common = this.context(controller.signal, secrets, accounts, active?.sentTo, startedBy);
    const provider = this.providerIfNeeded(model);
    // Kept from one block to the next: "go on without signing in", and the page already looked at.
    const told: UserAnswer[] = [];
    let page: string | undefined;
    let actions = 0;
    let tokens = 0;

    return {
      sessionId: session.id,
      run: async (index, task, { results, targets }) => {
        relay({ type: 'plan-step', index, status: 'running' });
        const result = await runTask({
          ...common,
          provider,
          task,
          results,
          told,
          allowedDomains,
          ...(targets ? { targets } : {}),
          ...(page ? { knownPage: page } : {}),
          firstActionNumber: actions + 1,
          onEvent: (event) => {
            if (event.type !== 'finished') relay({ ...event, planStep: index });
          },
        }).catch((error: unknown): TaskResult => ({
          status: controller.signal.aborted ? 'stopped' : 'error',
          message: maskSecrets(errorMessage(error), known),
          found: {},
          actions: 0,
          tokens: 0,
        }));
        actions += result.actions;
        tokens += result.tokens;
        page = result.page;
        relay({
          type: 'plan-step',
          index,
          status: result.status === 'done' ? 'done' : 'failed',
          ...(result.text || result.status !== 'done' ? { message: result.message } : {}),
        });
        return result;
      },
      end: (status, message) => {
        relay({ type: 'finished', status, message, steps: actions, tokens });
        this.release();
      },
    };
  }

  /** Run a goal, or its plan, to the end; resolves with how it ended and its session. */
  async run(typedGoal: string, options: RunGoalOptions = {}): Promise<RunOutcome> {
    if (this.controller || this.starting) {
      throw new Error('A goal is already running. Stop it first.');
    }
    if (this.signingIn) throw new Error('A sign-in is in progress. Try again in a moment.');
    if (this.held) throw new Error('A recording is in progress. Stop it first.');
    const { recording } = options;
    let provider: LlmProvider;
    try {
      // A replay loads the model only if the page has changed.
      provider = recording ? this.providerIfNeeded('Replay, no model') : await this.readyProvider();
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
    const { startedBy } = options;
    const session = this.sessions.start({
      ...(options.sessionId ? { id: options.sessionId } : {}),
      goal,
      model,
      ...(options.startUrl ? { startUrl: options.startUrl } : {}),
      ...(options.automationId ? { automationId: options.automationId } : {}),
      ...(startedBy ? { startedBy } : {}),
      ...(plan ? { plan } : {}),
    });
    const sentTo = this.models.state().active?.sentTo;
    this.send({
      type: 'started',
      goal,
      model,
      sessionId: session.id,
      ...(sentTo ? { sentTo } : {}),
      ...(startedBy ? { startedBy } : {}),
      ...(plan ? { plan } : {}),
      ...(plan && options.fromStep ? { fromStep: options.fromStep } : {}),
    });

    const actions: { planStep?: number; recorded: RecordedAction }[] = [];
    let outcome: RunOutcome = {
      status: 'error',
      message: 'The run ended without a result',
      sessionId: session.id,
    };
    const relay = (event: AgentEvent | PlanEvent) => {
      if (event.type === 'finished') {
        outcome = { status: event.status, message: event.message, sessionId: session.id };
      }
      if (event.type === 'outcome' && event.recorded) {
        actions.push({
          recorded: event.recorded,
          ...('planStep' in event ? { planStep: event.planStep } : {}),
        });
      }
      this.record(session.id, event);
      this.send(event);
    };

    const common = {
      ...this.context(controller.signal, secrets, accounts, sentTo, startedBy),
      provider,
      ...(hands ? { hands } : {}),
      askWhenStuck: options.askWhenStuck ?? true,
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
        await runGoal({
          ...common,
          goal,
          maxSteps: ACTIONS_PER_GOAL,
          ...(options.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
          onEvent: relay,
        });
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
      this.release();
    }
    return outcome;
  }

  /** What every run gets from the app: the browser, what it may use, and how to ask the user. */
  private context(
    signal: AbortSignal,
    secrets: ReturnType<SecretVault['reveal']>,
    accounts: ReturnType<AccountVault['forRun']>,
    sentTo: string | undefined,
    startedBy: 'mcp' | undefined,
  ) {
    // Reading a file asks first when its text may leave this PC.
    const readers = [sentTo, startedBy === 'mcp' ? MCP_CLIENT : undefined].filter(Boolean);
    return {
      driver: this.browser.driver,
      signal,
      secrets,
      accounts,
      connectors: this.connectors.forRun(),
      ...(readers.length > 0 ? { sentTo: readers.join(' and ') } : {}),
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
  }

  /** Keep what happens during a run in its session. */
  private record(id: string, event: AgentEvent | PlanEvent): void {
    if (event.type === 'plan-step') {
      this.sessions.updatePlanStep(id, event.index, {
        status: event.status,
        ...(event.status === 'done' && event.message ? { result: event.message } : {}),
      });
    } else if (event.type === 'plan-add') {
      this.sessions.addPlanStep(id, event.index, event.step);
    } else if (event.type === 'plan-checks') {
      this.sessions.setPlanChecks(id, event.checks, event.domains);
    } else if (event.type === 'decision') {
      this.sessions.updateStep(id, event.step, {
        action: event.description,
        thought: event.thought,
        ...('planStep' in event ? { planStep: event.planStep } : {}),
      });
    } else if (event.type === 'outcome') {
      this.sessions.updateStep(id, event.step, { ok: event.ok, outcome: event.message });
    } else if (event.type === 'notice') {
      this.sessions.addNote(id, event.step, event.message);
    } else if (event.type === 'finished') {
      void this.browser.driver
        .currentUrl()
        .catch(() => '')
        .then((endUrl) => {
          this.sessions.finish(id, {
            status: event.status,
            message: event.message,
            tokens: event.tokens,
            ...(endUrl ? { endUrl } : {}),
          });
        });
    }
  }

  /** The run is over: another one may start, and nothing it asked stays open. */
  private release(): void {
    this.controller = null;
    this.setPaused(false);
    this.closeAll();
  }

  /** Open an account's sign-in page and sign in, for the Accounts section. No model is involved. */
  async signIn(id: string): Promise<AccountSignInView> {
    if (this.running) {
      throw new Error(
        this.held
          ? 'A recording is in progress. Stop it first.'
          : 'The browser is busy with a goal. Stop it or wait for it to end.',
      );
    }
    const account = this.accounts.reveal().find((a) => a.id === id);
    if (!account) throw new Error('The password of this account cannot be read. Type it again.');
    this.signingIn = true;
    const { driver } = this.browser;
    try {
      await driver.navigate(account.loginUrl ?? `https://${account.site}`);
      await driver.refuseCookies({ waitMs: 1500 }).catch(() => null);
      const { site, username, password } = account;
      const found =
        (await driver.hasSignInForm({ waitMs: 5000, login: username })) ||
        (await driver.openSignInForm({ login: username }));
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

  /** Stands for the model of a run that may not need it: loads it on the first question. */
  private providerIfNeeded(model: string): LlmProvider {
    let ready: Promise<LlmProvider> | undefined;
    return {
      id: 'if-needed',
      label: model,
      model,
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

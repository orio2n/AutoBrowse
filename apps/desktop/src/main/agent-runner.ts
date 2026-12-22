import {
  maskSecrets,
  planGoal,
  runGoal,
  runPlan,
  type AgentEvent,
  type Plan,
  type PlanEvent,
  type RunStatus,
  type StepDecision,
} from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import type { LlmProvider } from '@autobrowse/inference';
import { errorMessage } from '@autobrowse/shared';
import type { AgentEventView, AgentRequest, RunGoalOptions } from '../shared/ipc';
import type { AutomationBrowser } from './automation-browser';
import type { DexterService } from './dexter';
import type { ModelService } from './models';
import type { SecretVault } from './secrets';
import type { SessionStore } from './store';

/** How a run ended, for workflows. */
export interface RunOutcome {
  status: RunStatus;
  message: string;
  sessionId?: string;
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
    private readonly send: (event: AgentEventView) => void,
  ) {}

  get running(): boolean {
    return this.controller !== null;
  }

  /** Ask the model for a plan of the goal, for the user to read and edit before it runs. */
  async plan(typedGoal: string): Promise<Plan> {
    const provider = await this.readyProvider();
    const goal = maskSecrets(typedGoal, this.secrets.reveal());
    const { plan } = await planGoal(goal, provider);
    return plan;
  }

  /** Run a goal, or its plan, to the end; resolves with how it ended and its session. */
  async run(typedGoal: string, options: RunGoalOptions = {}): Promise<RunOutcome> {
    if (this.controller || this.starting) {
      throw new Error('A goal is already running. Stop it first.');
    }
    let provider: LlmProvider;
    try {
      provider = await this.readyProvider();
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
    const goal = maskSecrets(typedGoal, secrets);
    const plan = options.plan ? { ...options.plan, goal } : undefined;
    const hands = this.dexter.hands;
    const model = hands ? `${provider.model} + ${hands.name}` : provider.model;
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

    const record = (event: AgentEvent | PlanEvent) => {
      if (event.type === 'plan-step') {
        this.sessions.updatePlanStep(session.id, event.index, {
          status: event.status,
          ...(event.status === 'done' && event.message ? { result: event.message } : {}),
        });
      } else if (event.type === 'decision') {
        this.sessions.updateStep(session.id, event.step, {
          action: event.description,
          thought: event.thought,
          ...('planStep' in event ? { planStep: event.planStep } : {}),
        });
      } else if (event.type === 'outcome') {
        this.sessions.updateStep(session.id, event.step, { ok: event.ok, outcome: event.message });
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
      ...(hands ? { hands } : {}),
      checkpoint: () => this.pauseGate?.promise ?? Promise.resolve(),
      confirm: async (request: Parameters<Parameters<typeof runGoal>[0]['confirm']>[0]) =>
        (await this.request({
          kind: 'confirm',
          gate: request.gate,
          description: request.description,
          action: request.action,
        })) === true,
      askUser: async (question: string) => {
        const answer = await this.request({ kind: 'ask', question });
        return typeof answer === 'string' && answer.trim() ? answer : null;
      },
    };

    try {
      if (options.startUrl) {
        try {
          await this.browser.driver.navigate(normalizeUrl(options.startUrl));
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
            return answer === 'retry' || answer === 'skip' ? (answer as StepDecision) : 'stop';
          },
        });
      } else {
        await runGoal({ ...common, goal, maxSteps: ACTIONS_PER_GOAL, onEvent: relay });
      }
    } finally {
      this.controller = null;
      this.setPaused(false);
      this.closeAll();
    }
    return outcome;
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

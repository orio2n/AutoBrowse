import { maskSecrets, runGoal, type AgentEvent } from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import { errorMessage } from '@autobrowse/shared';
import type { AgentEventView, AgentRequest, RunGoalOptions } from '../shared/ipc';
import type { AutomationBrowser } from './automation-browser';
import type { DexterService } from './dexter';
import type { ModelService } from './models';
import type { SecretVault } from './secrets';
import type { AutomationStore, SessionStore } from './store';

type RequestInput =
  | Omit<Extract<AgentRequest, { kind: 'confirm' }>, 'id'>
  | Omit<Extract<AgentRequest, { kind: 'ask' }>, 'id'>;

/**
 * Runs one goal at a time, relays the agent's events and questions to the UI, and records every
 * run as a session (and, for automations, as one of its runs).
 */
export class AgentRunner {
  private controller: AbortController | null = null;
  /** A goal is waiting for its model to load. */
  private starting = false;
  private nextRequestId = 1;
  private pending = new Map<number, (value: boolean | string | null) => void>();

  constructor(
    private readonly browser: AutomationBrowser,
    private readonly models: ModelService,
    private readonly dexter: DexterService,
    private readonly sessions: SessionStore,
    private readonly automations: AutomationStore,
    private readonly secrets: SecretVault,
    private readonly send: (event: AgentEventView) => void,
  ) {}

  get running(): boolean {
    return this.controller !== null;
  }

  async run(typedGoal: string, options: RunGoalOptions = {}): Promise<void> {
    if (this.controller || this.starting) {
      throw new Error('A goal is already running. Stop it first.');
    }
    // The chosen model loads now if it was not loaded at start-up.
    this.starting = true;
    const provider = await this.models.ensureReady().finally(() => {
      this.starting = false;
    });
    if (!provider) {
      const active = this.models.state().active;
      this.send({
        type: 'finished',
        status: 'error',
        message:
          active?.status === 'error'
            ? `Could not load ${active.label}: ${active.detail ?? 'unknown error'}`
            : 'No model is ready. Download one and press Use in the Models tab.',
        steps: 0,
        tokens: 0,
      });
      return;
    }

    const controller = new AbortController();
    this.controller = controller;
    // A stored secret typed in full in the goal becomes its placeholder: the model, the session
    // history and the step log never see it.
    const secrets = this.secrets.reveal();
    const goal = maskSecrets(typedGoal, secrets);
    const hands = this.dexter.hands;
    const model = hands ? `${provider.model} + ${hands.name}` : provider.model;
    const session = this.sessions.start({
      goal,
      model,
      ...(options.startUrl ? { startUrl: options.startUrl } : {}),
      ...(options.automationId ? { automationId: options.automationId } : {}),
    });
    const sentTo = this.models.state().active?.sentTo;
    this.send({
      type: 'started',
      goal,
      model,
      sessionId: session.id,
      ...(sentTo ? { sentTo } : {}),
    });
    const record = (event: AgentEvent) => {
      if (event.type === 'decision') {
        this.sessions.updateStep(session.id, event.step, {
          action: event.description,
          thought: event.thought,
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
        if (options.automationId) {
          this.automations.recordRun(options.automationId, {
            sessionId: session.id,
            status: event.status,
          });
        }
      }
    };
    try {
      if (options.startUrl) {
        try {
          await this.browser.driver.navigate(normalizeUrl(options.startUrl));
        } catch (error) {
          const message = `Could not open ${options.startUrl}: ${errorMessage(error)}`;
          const finished: AgentEvent = {
            type: 'finished',
            status: 'error',
            message,
            steps: 0,
            tokens: 0,
          };
          record(finished);
          this.send(finished);
          return;
        }
      }
      await runGoal({
        goal,
        driver: this.browser.driver,
        provider,
        signal: controller.signal,
        maxSteps: 25,
        secrets,
        ...(hands ? { hands } : {}),
        onEvent: (event) => {
          record(event);
          this.send(event);
        },
        confirm: async (request) =>
          (await this.request({
            kind: 'confirm',
            gate: request.gate,
            description: request.description,
            action: request.action,
          })) === true,
        askUser: async (question) => {
          const answer = await this.request({ kind: 'ask', question });
          return typeof answer === 'string' && answer.trim() ? answer : null;
        },
      });
    } finally {
      this.controller = null;
      this.closeAll();
    }
  }

  stop(): void {
    this.controller?.abort();
    this.closeAll();
  }

  answer(id: number, value: boolean | string | null): void {
    const resolve = this.pending.get(id);
    if (!resolve) return;
    this.pending.delete(id);
    this.send({ type: 'request-closed', id });
    resolve(value);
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

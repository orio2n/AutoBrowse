import { runGoal } from '@autobrowse/agent';
import type { AgentEventView, AgentRequest } from '../shared/ipc';
import type { AutomationBrowser } from './automation-browser';
import type { DexterService } from './dexter';
import type { ModelService } from './models';

type RequestInput =
  | Omit<Extract<AgentRequest, { kind: 'confirm' }>, 'id'>
  | Omit<Extract<AgentRequest, { kind: 'ask' }>, 'id'>;

/** Runs one goal at a time and relays the agent's events and questions to the UI. */
export class AgentRunner {
  private controller: AbortController | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, (value: boolean | string | null) => void>();

  constructor(
    private readonly browser: AutomationBrowser,
    private readonly models: ModelService,
    private readonly dexter: DexterService,
    private readonly send: (event: AgentEventView) => void,
  ) {}

  get running(): boolean {
    return this.controller !== null;
  }

  async run(goal: string): Promise<void> {
    if (this.controller) throw new Error('A goal is already running. Stop it first.');
    const provider = this.models.currentProvider();
    if (!provider) {
      this.send({
        type: 'finished',
        status: 'error',
        message: 'No model is ready. Download one and press Use in the Models tab.',
        steps: 0,
        tokens: 0,
      });
      return;
    }

    const controller = new AbortController();
    this.controller = controller;
    const hands = this.dexter.hands;
    this.send({
      type: 'started',
      goal,
      model: hands ? `${provider.model} + ${hands.name}` : provider.model,
    });
    try {
      await runGoal({
        goal,
        driver: this.browser.driver,
        provider,
        signal: controller.signal,
        maxSteps: 25,
        ...(hands ? { hands } : {}),
        onEvent: (event) => this.send(event),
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

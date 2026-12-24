import { randomUUID } from 'node:crypto';
import { DONE_BY_USER, type RunStatus } from '@autobrowse/agent';
import { errorMessage, truncate } from '@autobrowse/shared';
import type {
  AgentEventView,
  AgentRequest,
  AutomationView,
  RunGoalOptions,
  SessionStepView,
} from '../shared/ipc';
import type { AgentRunner } from './agent-runner';
import type { AutomationStore, SessionStore } from './store';
import { rowValues, type TableStore } from './table';
import type { WorkflowEngine } from './workflows';

/** What runs started over MCP need from the app's window. */
export interface McpServices {
  agent: AgentRunner;
  sessions: SessionStore;
  automations: AutomationStore;
  workflows: WorkflowEngine;
  tables: TableStore;
}

interface Run {
  end?: { status: RunStatus; message: string };
}

type RunState =
  /** The model is loading. */
  | 'starting'
  | 'running'
  /** The other app may answer it. */
  | 'question'
  /** Only the user can settle it, in the AutoBrowse window. */
  | 'waiting_for_user'
  | RunStatus;

const LAST_ACTIONS = 15;
const MAX_TEXT = 1500;
/** Characters of rows in one answer; the next ones are asked for with `from_row`. */
const MAX_ROWS_TEXT = 20_000;

const NEXT: Partial<Record<RunState | 'queued', string>> = {
  starting: 'The model is loading. Call wait with this id.',
  queued: 'Another run goes first. Call wait with this id.',
  running: 'Call wait with this id.',
  question:
    "Call answer_question if the user's request settles it. Otherwise ask the user first. Then call wait.",
  waiting_for_user:
    'You cannot settle this. Tell the user what AutoBrowse asks and that they must answer in its window, then call wait.',
};

function describeStep({ step, action, ok, outcome }: SessionStepView): string {
  const how = ok === undefined ? '' : ok ? ' → ok' : ' → failed';
  return truncate(
    `${step}. ${action ?? 'Thinking'}${how}${outcome ? `: ${outcome}` : ''}`,
    MAX_TEXT,
  );
}

/** Whether another app may answer it: never an approval, nor something to do in the browser. */
function answerable(request: AgentRequest): boolean {
  return request.kind === 'step-failed' || (request.kind === 'ask' && !request.handoff);
}

function describeRequest(request: AgentRequest) {
  switch (request.kind) {
    case 'confirm':
      return { asks: `Allow this action? ${request.description}`, because: request.gate.reason };
    case 'step-failed':
      return {
        question_id: request.id,
        asks: `Step ${request.index + 1} did not work: ${request.message}`,
        options: ['retry', 'skip', 'stop'],
        or: 'what to do instead, in your words',
      };
    case 'ask': {
      if (request.handoff) return { asks: request.question };
      const options = request.options?.filter((o) => o !== DONE_BY_USER);
      return {
        question_id: request.id,
        asks: request.question,
        ...(options?.length ? { options } : {}),
      };
    }
  }
}

/**
 * Runs and automations that other apps start over MCP. A call answers within a minute, so a run
 * is started, then waited for in several calls. Every gate stays with the user: another app can
 * only answer the agent's questions, and only for what it started.
 */
export class McpRuns {
  private services: McpServices | null = null;
  /** Runs started since the app opened, and how they ended. Their id is their session's. */
  private readonly runs = new Map<string, Run>();
  /** The session in progress, or the last one. */
  private session: string | undefined;
  private request: AgentRequest | null = null;
  /** The last request each run was told about: waiting again waits for something new. */
  private readonly told = new Map<string, number>();
  private readonly waiters = new Set<() => void>();

  /** Call when the window opens; the result, when it closes. */
  connect(services: McpServices): () => void {
    this.services = services;
    const unsubscribe = services.automations.onChange(() => this.wake());
    return () => {
      unsubscribe();
      this.services = null;
      this.request = null;
      this.wake();
    };
  }

  onAgentEvent(event: AgentEventView): void {
    if (event.type === 'started') this.session = event.sessionId;
    if (event.type === 'request') this.request = event.request;
    else if (event.type === 'started' || event.type === 'finished') this.request = null;
    else if (event.type === 'request-closed' && this.request?.id === event.id) this.request = null;
    else return;
    this.wake();
  }

  get app(): McpServices {
    if (!this.services)
      throw new Error('The AutoBrowse window is closed. Ask the user to open it.');
    return this.services;
  }

  /** Start a goal; resolves with its id at once. */
  start(goal: string, options: RunGoalOptions): string {
    const { agent } = this.app;
    const id = randomUUID();
    const run: Run = {};
    this.runs.set(id, run);
    void agent
      .run(goal, { ...options, sessionId: id, startedBy: 'mcp' })
      .then(
        ({ status, message }) => (run.end = { status, message }),
        (error: unknown) => (run.end = { status: 'error', message: errorMessage(error) }),
      )
      .then(() => this.wake());
    return id;
  }

  startAutomation(id: string, rows: 'all' | 'left'): void {
    const { automations, workflows } = this.app;
    if (!automations.get(id)) throw new Error(`There is no automation with the id ${id}`);
    if (workflows.triggerOf(id)) throw new Error('This automation is already running or waiting');
    workflows.enqueue(id, 'mcp', rows);
  }

  /** Wait until it ends or asks something new, for `seconds` at most, then say where it is. */
  async wait(
    id: string,
    seconds: number,
    options: { fromRow?: number; signal?: AbortSignal } = {},
  ) {
    this.view(id);
    await this.until(() => this.ended(id) || this.hasNews(id), seconds * 1000, options.signal);
    const view = this.view(id, options.fromRow);
    const request = this.requestOf(id);
    if (request) this.told.set(id, request.id);
    return view;
  }

  answer(id: string, questionId: number, answer: string | undefined): void {
    this.mustBeOurs(id);
    const request = this.requestOf(id);
    if (request?.id !== questionId) throw new Error('This question is no longer open. Call wait.');
    if (!answerable(request)) {
      throw new Error('Only the user can settle this, in the AutoBrowse window.');
    }
    const text = answer?.trim();
    if (text === DONE_BY_USER)
      throw new Error('Only the user can say this. Say what to do instead.');
    this.app.agent.answer(questionId, text || null);
  }

  stop(id: string): void {
    this.mustBeOurs(id);
    if (this.ended(id)) return;
    const { agent, workflows, sessions } = this.app;
    if (!this.runs.has(id)) workflows.stop(id);
    else if (sessions.get(id)) agent.stop();
    else throw new Error('The model is still loading. Call stop again once the run has started.');
  }

  /** Runs and automations the user started are theirs: another app may not touch them. */
  private mustBeOurs(id: string): void {
    this.view(id);
    if (!this.runs.has(id) && this.app.workflows.triggerOf(id) !== 'mcp') {
      throw new Error('This run is over, or the user started it: only they can answer or stop it.');
    }
  }

  private view(id: string, fromRow?: number) {
    const automation = this.app.automations.get(id);
    return automation ? this.automationView(automation, fromRow) : this.runView(id);
  }

  private runView(id: string) {
    const run = this.runs.get(id);
    const session = this.app.sessions.get(id);
    // Goals the user ran by hand are not for other apps to read.
    if (!run && session?.startedBy !== 'mcp') throw new Error(`There is no run with the id ${id}`);
    const over = run ? run.end : session?.status === 'running' ? undefined : session;
    const request = this.requestOf(id);
    const status = (over?.status ??
      (request ? this.stateFor(request) : session ? 'running' : 'starting')) as RunState;
    return {
      run_id: id,
      status,
      ...(over?.message ? { result: over.message } : {}),
      ...(request ? { asks: describeRequest(request) } : {}),
      ...(NEXT[status] ? { next: NEXT[status] } : {}),
      ...(session?.plan
        ? {
            steps: session.plan.steps.map((s) => ({
              instruction: s.instruction,
              status: s.status,
              ...(s.result ? { result: truncate(s.result, MAX_TEXT) } : {}),
            })),
          }
        : {}),
      ...(session ? { last_actions: session.steps.slice(-LAST_ACTIONS).map(describeStep) } : {}),
      ...(session?.endUrl && /^https?:/i.test(session.endUrl) ? { ended_on: session.endUrl } : {}),
    };
  }

  private automationView(automation: AutomationView, fromRow = 1) {
    const { id, name, table, lastRun, runningNode, runningRow, queued } = automation;
    const request = this.requestOf(id);
    const status = request
      ? this.stateFor(request)
      : runningNode !== undefined
        ? 'running'
        : queued
          ? 'queued'
          : 'idle';
    const over = status === 'idle';
    return {
      automation_id: id,
      name,
      status,
      ...(request ? { asks: describeRequest(request) } : {}),
      ...(status !== 'idle' && NEXT[status] ? { next: NEXT[status] } : {}),
      ...(runningNode === undefined ? {} : { running_block: runningNode + 1 }),
      ...(runningRow === undefined ? {} : { running_row: runningRow + 1 }),
      ...(over && lastRun
        ? {
            last_run: {
              at: lastRun.at,
              status: lastRun.status,
              result: lastRun.message,
              ...(lastRun.found ? { found: lastRun.found } : {}),
            },
          }
        : {}),
      ...(table
        ? { rows_done: table.done, rows_failed: table.failed, rows_total: table.total }
        : {}),
      ...(table && over ? this.rowsView(id, fromRow) : {}),
      ...(over && automation.proposal
        ? { note: 'The user can accept, in Automations, to replay this run without the model.' }
        : {}),
    };
  }

  /** The rows from `fromRow` (1-based) on, as many as fit in an answer. */
  private rowsView(id: string, fromRow: number) {
    const table = this.app.tables.get(id);
    if (!table) return {};
    const rows: unknown[] = [];
    let size = 0;
    for (let i = fromRow - 1; i < table.rows.length; i++) {
      const row = table.rows[i]!;
      const view = {
        row: i + 1,
        values: rowValues(table, row),
        status: row.status ?? 'not run',
        ...(row.result ? { result: truncate(row.result, MAX_TEXT) } : {}),
        ...(row.found ? { found: row.found } : {}),
      };
      size += JSON.stringify(view).length;
      if (rows.length > 0 && size > MAX_ROWS_TEXT) return { rows, next_from_row: i + 1 };
      rows.push(view);
    }
    return { rows };
  }

  private stateFor(request: AgentRequest): 'question' | 'waiting_for_user' {
    return answerable(request) ? 'question' : 'waiting_for_user';
  }

  /** What the run, or the automation's run in progress, waits for. */
  private requestOf(id: string): AgentRequest | null {
    if (!this.request || !this.session) return null;
    const session = this.app.sessions.get(this.session);
    return this.session === id || session?.automationId === id ? this.request : null;
  }

  private ended(id: string): boolean {
    if (!this.services) return true;
    const run = this.runs.get(id);
    if (run) return run.end !== undefined;
    const automation = this.services.automations.get(id);
    if (automation) return !automation.queued && automation.runningNode === undefined;
    return this.services.sessions.get(id)?.status !== 'running';
  }

  private hasNews(id: string): boolean {
    const request = this.requestOf(id);
    return request !== null && this.told.get(id) !== request.id;
  }

  private until(ready: () => boolean, ms: number, signal?: AbortSignal): Promise<void> {
    if (ready() || ms <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        this.waiters.delete(check);
        signal?.removeEventListener('abort', end);
        resolve();
      };
      const check = () => {
        if (ready()) end();
      };
      const timer = setTimeout(end, ms);
      this.waiters.add(check);
      signal?.addEventListener('abort', end, { once: true });
    });
  }

  private wake(): void {
    for (const check of [...this.waiters]) check();
  }
}

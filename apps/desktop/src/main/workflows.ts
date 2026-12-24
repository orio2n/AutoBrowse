import {
  fillVariables,
  unusedVariables,
  variableNames,
  withValues,
  withVariables,
  type Plan,
  type Recording,
  type RunStatus,
} from '@autobrowse/agent';
import { errorMessage } from '@autobrowse/shared';
import type { AutomationView, RunGoalOptions, WorkflowNode, WorkflowRunView } from '../shared/ipc';
import { nextRun } from './schedule';
import type { AutomationStore } from './store';
import { rowValues, summarizeTable, type TableStore } from './table';

/**
 * Workflows (M4): an automation's blocks run one after another, one workflow at a time, and a
 * scheduler starts them at their planned times while the app runs (in the tray when its window
 * is closed). Scheduled runs never approve a gate by themselves: the run waits for the user.
 */

/** How a run ended. With `recording`: what to replay next time, and what was corrected in it. */
export interface AgentRunOutcome {
  status: RunStatus;
  message: string;
  sessionId?: string;
  recording?: Recording;
  changes?: string[];
}

/** What the engine needs from the agent runner. */
export interface WorkflowAgent {
  readonly running: boolean;
  run(goal: string, options: RunGoalOptions): Promise<AgentRunOutcome>;
  plan(goal: string): Promise<Plan>;
  stop(): void;
}

/** What the engine needs from the app: telling the user, even with the window closed. */
export interface WorkflowHost {
  notify(title: string, body: string): void;
}

type RunTrigger = WorkflowRunView['trigger'];

const STATUS_TEXT: Record<WorkflowRunView['status'], string> = {
  done: 'done',
  failed: 'could not finish',
  stopped: 'stopped',
  'max-steps': 'ran out of steps',
  error: 'error',
  refused: 'stopped, the site refused',
  skipped: 'stopped by a condition',
};

type Values = Record<string, string>;

/**
 * `{{previous}}`: the previous run's result; `{{today}}` and `{{now}}`: the local date and time;
 * then the columns of the row it runs for.
 */
function valuesFor(previous: string | undefined, row: Values, now = new Date()): Values {
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return {
    previous: previous ?? '',
    today,
    now: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    ...row,
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** For an automation with a table: every row, or only those not done yet. */
export type RowChoice = 'all' | 'left';

export class WorkflowEngine {
  private queue: { id: string; trigger: RunTrigger; rows: RowChoice }[] = [];
  private current: { id: string; controller: AbortController } | null = null;
  /** The loop that works through the queue, while there is one. */
  private pumping: Promise<void> | null = null;

  constructor(
    private readonly store: AutomationStore,
    private readonly agent: WorkflowAgent,
    private readonly host: WorkflowHost,
    private readonly options: {
      idlePollMs?: number;
      now?: () => Date;
      tables?: TableStore;
      /** Time to wait between two rows. */
      rowPauseMs?: () => number;
    } = {},
  ) {}

  /** Run an automation now, or after the one in progress. */
  enqueue(id: string, trigger: RunTrigger, rows: RowChoice = 'all'): void {
    if (this.current?.id === id || this.queue.some((q) => q.id === id)) return;
    if (!this.store.get(id)) return;
    this.queue.push({ id, trigger, rows });
    this.store.setRuntime(id, { queued: true });
    this.pumping ??= this.pump().finally(() => {
      this.pumping = null;
    });
  }

  /** Stop an automation that runs, or take it out of the queue. */
  stop(id: string): void {
    if (this.current?.id === id) {
      this.current.controller.abort();
      this.agent.stop();
      return;
    }
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.id !== id);
    if (this.queue.length !== before) this.store.setRuntime(id, {});
  }

  /** Resolves once the queue is empty (for tests). */
  async settled(): Promise<void> {
    while (this.pumping) await this.pumping;
  }

  private async pump(): Promise<void> {
    while (!this.current) {
      const next = this.queue.shift();
      if (!next) return;
      const automation = this.store.get(next.id);
      if (!automation) continue;
      const controller = new AbortController();
      this.current = { id: next.id, controller };
      let run: WorkflowRunView;
      try {
        run = await this.runAll(automation, next.trigger, next.rows, controller.signal);
      } catch (error) {
        run = this.result(next.trigger, 'error', errorMessage(error), []);
      } finally {
        this.current = null;
        this.store.setRuntime(next.id, {});
      }
      this.store.recordRun(next.id, run);
      if (next.trigger === 'schedule' || run.status !== 'done') {
        this.host.notify(`${automation.name}: ${STATUS_TEXT[run.status]}`, run.message);
      }
    }
  }

  private result(
    trigger: RunTrigger,
    status: WorkflowRunView['status'],
    message: string,
    sessionIds: string[],
  ): WorkflowRunView {
    return {
      at: (this.options.now?.() ?? new Date()).toISOString(),
      trigger,
      status,
      message,
      sessionIds,
    };
  }

  /** Run the blocks once, or once per row of the automation's table. A failed row stops no other. */
  private async runAll(
    automation: AutomationView,
    trigger: RunTrigger,
    choice: RowChoice,
    signal: AbortSignal,
  ): Promise<WorkflowRunView> {
    const recordings = new Map<string, Recording>();
    const { tables } = this.options;
    const table = automation.table ? tables?.get(automation.id) : null;
    if (!table || !tables) return this.runWorkflow(automation, trigger, signal, {}, recordings);

    if (choice === 'all') table.rows = table.rows.map(({ values }) => ({ values }));
    const sessionIds: string[] = [];
    const save = () => {
      tables.save(automation.id, table);
      this.store.setTable(automation.id, summarizeTable(table));
    };
    save();
    let started = false;
    for (const [index, row] of table.rows.entries()) {
      if (row.status === 'done') continue;
      if (started) await sleep(this.options.rowPauseMs?.() ?? 0, signal);
      if (signal.aborted) break;
      started = true;
      const run = await this.runWorkflow(
        automation,
        trigger,
        signal,
        rowValues(table, row),
        recordings,
        index,
      );
      sessionIds.push(...run.sessionIds);
      // Stopped by the user in the middle: this row still has to be done.
      if (signal.aborted) break;
      row.status = run.status;
      row.result = run.message;
      row.at = run.at;
      save();
      if (run.status === 'stopped') break;
    }
    const { total, done, failed } = summarizeTable(table);
    const left = total - done - failed;
    return this.result(
      trigger,
      done === total ? 'done' : left > 0 ? 'stopped' : 'failed',
      [
        `${done} of ${total} rows done`,
        ...(failed > 0 ? [`${failed} did not work`] : []),
        ...(left > 0 ? [`${left} not run`] : []),
      ].join(', '),
      sessionIds.slice(-20),
    );
  }

  private async runWorkflow(
    automation: AutomationView,
    trigger: RunTrigger,
    signal: AbortSignal,
    row: Values,
    /** Recordings made during this run, for its next rows. */
    recordings: Map<string, Recording>,
    rowIndex?: number,
  ): Promise<WorkflowRunView> {
    const sessionIds: string[] = [];
    let previous: AgentRunOutcome | undefined;
    const nodes = automation.workflow.nodes;

    for (let index = 0; index < nodes.length; index++) {
      if (signal.aborted) return this.result(trigger, 'stopped', 'Stopped by the user', sessionIds);
      this.store.setRuntime(automation.id, {
        runningNode: index,
        ...(rowIndex === undefined ? {} : { runningRow: rowIndex }),
      });
      const node = nodes[index]!;
      switch (node.kind) {
        case 'run': {
          // A goal the user started by hand finishes first.
          while (this.agent.running && !signal.aborted) {
            await sleep(this.options.idlePollMs ?? 1000, signal);
          }
          if (signal.aborted) break;
          previous = await this.runNode(automation, node, previous?.message, row, recordings, {
            // A schedule or a table goes on without the user: a stuck run ends, and the next starts.
            askWhenStuck: trigger === 'manual' && rowIndex === undefined,
          });
          if (previous.sessionId) sessionIds.push(previous.sessionId);
          if (signal.aborted || previous.status === 'stopped') {
            return this.result(trigger, 'stopped', previous.message, sessionIds);
          }
          if (previous.status !== 'done' && node.onFailure === 'stop') {
            return this.result(
              trigger,
              previous.status,
              `Block ${index + 1}: ${previous.message}`,
              sessionIds,
            );
          }
          break;
        }
        case 'wait':
          await sleep(Math.max(1, node.minutes) * 60_000, signal);
          break;
        case 'condition': {
          const result = previous?.message ?? '';
          const met =
            node.check === 'succeeded'
              ? previous?.status === 'done'
              : node.check === 'failed'
                ? previous !== undefined && previous.status !== 'done'
                : result.toLowerCase().includes((node.text ?? '').toLowerCase());
          if (!met) {
            const what =
              node.check === 'contains'
                ? `the result does not contain "${node.text ?? ''}"`
                : `the previous run ${node.check === 'succeeded' ? 'did not succeed' : 'succeeded'}`;
            return this.result(
              trigger,
              'skipped',
              `Stopped at block ${index + 1}: ${what}`,
              sessionIds,
            );
          }
          break;
        }
        case 'notify':
          this.host.notify(
            automation.name,
            fillVariables(node.message, valuesFor(previous?.message, row, this.options.now?.())) ||
              'Done',
          );
          break;
      }
    }
    if (signal.aborted) return this.result(trigger, 'stopped', 'Stopped by the user', sessionIds);
    const status = previous && previous.status !== 'done' ? previous.status : 'done';
    return this.result(trigger, status, previous?.message ?? 'Done', sessionIds);
  }

  private async runNode(
    automation: AutomationView,
    node: Extract<WorkflowNode, { kind: 'run' }>,
    previous: string | undefined,
    row: Values,
    recordings: Map<string, Recording>,
    asking: { askWhenStuck: boolean },
  ): Promise<AgentRunOutcome> {
    const values = valuesFor(previous, row, this.options.now?.());
    const goal = fillVariables(node.goal, values);
    const startUrl = node.startUrl ? fillVariables(node.startUrl, values) : undefined;
    const unknown = variableNames(`${node.goal} ${node.startUrl ?? ''}`).filter(
      (name) => !Object.keys(values).some((v) => v.toLowerCase() === name.toLowerCase()),
    );
    if (unknown.length > 0) {
      return { status: 'error', message: `There is no column named "${unknown[0]}"` };
    }
    // Only the values this goal uses: another column may hold a word that a button also has.
    const used = Object.fromEntries(
      variableNames(node.goal).map((name) => [
        name,
        Object.entries(values).find(([v]) => v.toLowerCase() === name.toLowerCase())![1],
      ]),
    );
    const known = recordings.get(node.id) ?? node.recording;
    const recording = known && canReplay(known, node.goal) ? known : undefined;
    try {
      const base = {
        automationId: automation.id,
        ...asking,
        ...(startUrl ? { startUrl } : {}),
      };
      if (node.mode === 'replay' && recording) {
        const outcome = await this.agent.run(goal, {
          ...base,
          recording: { ...withValues(recording, used), goal },
        });
        if (outcome.recording && outcome.status === 'done') {
          this.keep(automation, node, outcome.recording, used, recordings, outcome.changes ?? []);
        }
        return outcome;
      }
      let plan: Plan | undefined;
      if (node.mode === 'saved' && node.plan) plan = { ...node.plan, goal };
      else if (node.mode === 'plan') plan = await this.agent.plan(goal);
      const outcome = await this.agent.run(goal, { ...base, ...(plan ? { plan } : {}) });
      if (outcome.recording && outcome.status === 'done') {
        this.keep(automation, node, outcome.recording, used, recordings, []);
      }
      return outcome;
    } catch (error) {
      return { status: 'error', message: errorMessage(error) };
    }
  }

  /**
   * Use what a run did for the next rows of the same run, and propose it for the next runs. It is
   * saved only once the user accepts it.
   */
  private keep(
    automation: AutomationView,
    node: Extract<WorkflowNode, { kind: 'run' }>,
    made: Recording,
    values: Values,
    recordings: Map<string, Recording>,
    changes: string[],
  ): void {
    const recording = { ...withVariables(made, values), goal: node.goal };
    if (!canReplay(recording, node.goal)) return;
    if (node.mode === 'replay') recordings.set(node.id, recording);
    else if (recording.choice) return;
    this.store.propose(automation.id, { nodeId: node.id, recording, changes });
  }
}

/** A recording fits the goal as it is written now, and every value of the goal is used in it. */
function canReplay(recording: Recording, goal: string): boolean {
  return recording.goal === goal && unusedVariables(recording).length === 0;
}

/** Runs that are late by more than this (the computer slept, the app was closed) are missed. */
const LATE_MS = 2 * 60_000;
/** A missed run is caught up if the automation allows it and it is not older than this. */
const CATCH_UP_MS = 12 * 60 * 60_000;

/**
 * Starts scheduled workflows at their times. It checks every few seconds rather than setting one
 * long timer, so it stays right across sleep, clock changes and edits.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  private soon: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;
  private paused = false;

  constructor(
    private readonly store: AutomationStore,
    private readonly engine: Pick<WorkflowEngine, 'enqueue'>,
    private readonly options: { pollMs?: number; now?: () => Date } = {},
  ) {}

  start(): void {
    this.tick();
    this.timer = setInterval(() => this.tick(), this.options.pollMs ?? 20_000);
    // An edited or new automation gets its next run planned right away.
    this.unsubscribe = this.store.onChange(() => {
      clearTimeout(this.soon);
      this.soon = setTimeout(() => this.tick(), 100);
    });
  }

  dispose(): void {
    clearInterval(this.timer);
    clearTimeout(this.soon);
    this.unsubscribe?.();
  }

  /** Hold every schedule (from the tray menu); planned times keep moving on. */
  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Whether some enabled automation runs by itself. */
  hasSchedules(): boolean {
    return this.store.list().some((a) => a.enabled && a.workflow.trigger.kind === 'schedule');
  }

  /** Start what is due, then plan each automation's next run. */
  tick(): void {
    const now = this.options.now?.() ?? new Date();
    for (const automation of this.store.list()) {
      const trigger = automation.workflow.trigger;
      if (!automation.enabled || trigger.kind !== 'schedule') {
        this.store.setNextRun(automation.id, null);
        continue;
      }
      const planned = automation.nextRunAt ? new Date(automation.nextRunAt) : null;
      if (planned && planned <= now) {
        const late = now.getTime() - planned.getTime();
        const runIt = late <= LATE_MS || (automation.catchUp && late <= CATCH_UP_MS);
        if (runIt && !this.paused) this.engine.enqueue(automation.id, 'schedule');
      }
      if (!planned || planned <= now) {
        this.store.setNextRun(automation.id, nextRun(trigger.schedule, now));
      }
    }
  }
}

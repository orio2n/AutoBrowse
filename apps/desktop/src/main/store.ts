import { randomUUID } from 'node:crypto';
import type { Plan, PlanCheck, RecordedTarget, Recording, StepStatus } from '@autobrowse/agent';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  AutomationInput,
  AutomationPlan,
  AutomationView,
  RecordingProposal,
  SessionStepView,
  SessionSummaryView,
  SessionView,
  Workflow,
  WorkflowRunView,
} from '../shared/ipc';

/**
 * Sessions (every goal the agent ran, with its steps) and automations (saved goals to run again),
 * kept as JSON files in the data folder. Interim storage until runs move to SQLite (ADR-008):
 * small, readable, and written atomically so a crash never leaves half a file.
 */

const MAX_SESSIONS = 300;

export function readJson<T>(file: string, fallback: T): T {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf-8')) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2));
  renameSync(temporary, file);
}

class Listeners<T> {
  private readonly set = new Set<(value: T) => void>();
  add(listener: (value: T) => void): () => void {
    this.set.add(listener);
    return () => this.set.delete(listener);
  }
  emit(value: T): void {
    for (const listener of this.set) listener(value);
  }
}

export function summarize(session: SessionView): SessionSummaryView {
  const { steps, plan, recording: _recording, ...rest } = session;
  return {
    ...rest,
    stepCount: steps.length,
    ...(plan ? { planSteps: plan.steps.length } : {}),
  };
}

export class SessionStore {
  private sessions: SessionView[];
  private readonly listeners = new Listeners<SessionSummaryView[]>();
  private saveTimer: NodeJS.Timeout | undefined;

  constructor(private readonly file: string) {
    this.sessions = readJson<SessionView[]>(file, []);
    // A session still "running" in the file was cut short by a crash or a quit.
    for (const session of this.sessions) {
      if (session.status === 'running') {
        session.status = 'stopped';
        session.message = 'The app closed during this run';
      }
    }
  }

  onChange(listener: (sessions: SessionSummaryView[]) => void): () => void {
    return this.listeners.add(listener);
  }

  list(): SessionSummaryView[] {
    return this.sessions.map(summarize);
  }

  get(id: string): SessionView | undefined {
    return this.sessions.find((s) => s.id === id);
  }

  start(input: {
    id?: string;
    goal: string;
    model: string;
    startUrl?: string;
    automationId?: string;
    startedBy?: 'mcp';
    plan?: Plan;
    blocks?: true;
  }): SessionView {
    const session: SessionView = {
      id: input.id ?? randomUUID(),
      goal: input.goal,
      model: input.model,
      ...(input.startUrl ? { startUrl: input.startUrl } : {}),
      ...(input.automationId ? { automationId: input.automationId } : {}),
      ...(input.startedBy ? { startedBy: input.startedBy } : {}),
      ...(input.blocks ? { blocks: true } : {}),
      ...(input.plan
        ? {
            plan: {
              steps: input.plan.steps.map((step) => ({ ...step, status: 'pending' as const })),
              domains: input.plan.domains,
              ...(input.plan.live ? { live: true } : {}),
            },
          }
        : {}),
      startedAt: new Date().toISOString(),
      status: 'running',
      steps: [],
      tokens: 0,
    };
    this.sessions = [session, ...this.sessions].slice(0, MAX_SESSIONS);
    this.changed(true);
    return session;
  }

  updateStep(id: string, step: number, patch: Partial<SessionStepView>): void {
    const session = this.get(id);
    if (!session) return;
    const existing = session.steps.find((s) => s.step === step);
    if (existing) Object.assign(existing, patch);
    else session.steps.push({ step, ...patch });
    this.changed(false);
  }

  /** Record how a plan step ended, and what it found. */
  updatePlanStep(id: string, index: number, patch: { status: StepStatus; result?: string }): void {
    const step = this.get(id)?.plan?.steps[index];
    if (!step) return;
    step.status = patch.status;
    if (patch.result !== undefined) step.result = patch.result;
    this.changed(false);
  }

  /** A live plan grew by one step. */
  addPlanStep(id: string, index: number, step: { instruction: string; expect: string }): void {
    const plan = this.get(id)?.plan;
    if (!plan) return;
    plan.steps[index] = { ...step, status: 'pending' };
    this.changed(false);
  }

  /** What a live plan must achieve, what of it is achieved, and the sites it may visit. */
  setPlanChecks(id: string, checks: PlanCheck[], domains: string[]): void {
    const plan = this.get(id)?.plan;
    if (!plan) return;
    plan.checks = checks;
    plan.domains = domains;
    this.changed(false);
  }

  /** Add a note to a step: something the browser did by itself, such as refusing cookies. */
  addNote(id: string, step: number, note: string): void {
    const session = this.get(id);
    if (!session) return;
    let existing = session.steps.find((s) => s.step === step);
    if (!existing) {
      existing = { step };
      session.steps.push(existing);
    }
    existing.notes = [...(existing.notes ?? []), note];
    this.changed(false);
  }

  setRecording(id: string, recording: Recording): void {
    const session = this.get(id);
    if (!session) return;
    session.recording = recording;
    this.changed(true);
  }

  finish(
    id: string,
    result: { status: SessionView['status']; message: string; tokens: number; endUrl?: string },
  ): void {
    const session = this.get(id);
    if (!session) return;
    session.status = result.status;
    session.message = result.message;
    session.tokens = result.tokens;
    session.endedAt = new Date().toISOString();
    if (result.endUrl) session.endUrl = result.endUrl;
    this.changed(true);
  }

  delete(id: string): void {
    this.sessions = this.sessions.filter((s) => s.id !== id || s.status === 'running');
    this.changed(true);
  }

  clear(): void {
    this.sessions = this.sessions.filter((s) => s.status === 'running');
    this.changed(true);
  }

  /** Write now on start and end; during a run, at most every second. */
  private changed(now: boolean): void {
    this.listeners.emit(this.list());
    if (now) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      writeJson(this.file, this.sessions);
      return;
    }
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = undefined;
      writeJson(this.file, this.sessions);
    }, 1000);
  }
}

const MAX_HISTORY = 20;

/** A block id: short, unique enough within one workflow. */
export function nodeId(): string {
  return randomUUID().slice(0, 8);
}

/**
 * Bring an automation from the file up to date. Automations saved before workflows were a goal,
 * a start page and maybe a plan: they become a manual workflow with one run block.
 */
function migrate(raw: Record<string, unknown>): AutomationView {
  const base = raw as unknown as AutomationView & {
    goal?: string;
    startUrl?: string;
    plan?: AutomationPlan;
    lastRun?: { sessionId?: string; status: string; at: string } & Partial<WorkflowRunView>;
  };
  let workflow = base.workflow;
  if (!workflow) {
    workflow = {
      trigger: { kind: 'manual' },
      nodes: [
        {
          id: nodeId(),
          kind: 'run',
          goal: base.goal ?? '',
          ...(base.startUrl ? { startUrl: base.startUrl } : {}),
          mode: base.plan ? 'saved' : 'direct',
          ...(base.plan ? { plan: base.plan } : {}),
          onFailure: 'stop',
        },
      ],
    };
  }
  const lastRun: WorkflowRunView | undefined = base.lastRun
    ? {
        at: base.lastRun.at,
        trigger: base.lastRun.trigger ?? 'manual',
        status: (base.lastRun.status as WorkflowRunView['status']) ?? 'done',
        message: base.lastRun.message ?? '',
        sessionIds:
          base.lastRun.sessionIds ?? (base.lastRun.sessionId ? [base.lastRun.sessionId] : []),
      }
    : undefined;
  return {
    id: base.id,
    name: base.name,
    workflow,
    enabled: base.enabled ?? true,
    catchUp: base.catchUp ?? true,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    ...(base.fromSessionId ? { fromSessionId: base.fromSessionId } : {}),
    runs: base.runs ?? 0,
    ...(lastRun ? { lastRun } : {}),
    history: base.history ?? (lastRun ? [lastRun] : []),
    ...(base.nextRunAt ? { nextRunAt: base.nextRunAt } : {}),
    ...(base.table ? { table: base.table } : {}),
    ...(base.proposal ? { proposal: base.proposal } : {}),
    ...(base.declined ? { declined: base.declined } : {}),
  };
}

/** A one-block workflow from a past run: its goal, start page and the plan it followed. */
export function workflowFromSession(session: SessionView): Workflow {
  const plan = session.plan
    ? {
        steps: session.plan.steps
          // A live plan keeps its wrong turns: replay only what worked.
          .filter((s) => s.status !== 'skipped' && !(session.plan?.live && s.status === 'failed'))
          .map((step) => ({ instruction: step.instruction, expect: step.expect })),
        domains: session.plan.domains,
      }
    : undefined;
  const saved = plan && plan.steps.length > 0;
  const { recording } = session;
  // "The cheapest one" may be another one next time: those goals keep the model, unless asked.
  const replay = recording && !recording.choice;
  return {
    trigger: { kind: 'manual' },
    nodes: [
      {
        id: nodeId(),
        kind: 'run',
        goal: session.goal,
        ...(session.startUrl ? { startUrl: session.startUrl } : {}),
        mode: replay ? 'replay' : saved ? 'saved' : 'direct',
        ...(saved ? { plan } : {}),
        ...(recording ? { recording } : {}),
        onFailure: 'stop',
      },
    ],
  };
}

interface AutomationRuntime {
  runningNode?: number;
  runningRow?: number;
  queued?: boolean;
}

/** Automations: workflows with a trigger and blocks, their runs, and when they run next. */
export class AutomationStore {
  private automations: AutomationView[];
  private readonly listeners = new Listeners<AutomationView[]>();
  /** Runtime state, never written to the file. */
  private readonly runtime = new Map<string, AutomationRuntime>();

  constructor(private readonly file: string) {
    this.automations = readJson<Record<string, unknown>[]>(file, [])
      .filter((raw) => raw && typeof raw === 'object' && typeof raw.id === 'string')
      .map(migrate);
  }

  onChange(listener: (automations: AutomationView[]) => void): () => void {
    return this.listeners.add(listener);
  }

  list(): AutomationView[] {
    return this.automations.map((a) => ({ ...a, ...this.runtime.get(a.id) }));
  }

  get(id: string): AutomationView | undefined {
    const automation = this.automations.find((a) => a.id === id);
    return automation ? { ...automation, ...this.runtime.get(id) } : undefined;
  }

  /** Create (no id) or update an automation. */
  save(input: AutomationInput & { id?: string; fromSessionId?: string }): AutomationView {
    const now = new Date().toISOString();
    const existing = input.id ? this.automations.find((a) => a.id === input.id) : undefined;
    if (existing) {
      existing.name = input.name;
      existing.workflow = input.workflow;
      // A goal that was edited is no longer the one that was recorded.
      delete existing.proposal;
      existing.enabled = input.enabled;
      existing.catchUp = input.catchUp;
      existing.updatedAt = now;
      // The schedule may have changed: the scheduler plans the next run again.
      delete existing.nextRunAt;
      this.changed();
      return this.get(existing.id)!;
    }
    const automation: AutomationView = {
      id: randomUUID(),
      name: input.name,
      workflow: input.workflow,
      enabled: input.enabled,
      catchUp: input.catchUp,
      ...(input.fromSessionId ? { fromSessionId: input.fromSessionId } : {}),
      createdAt: now,
      updatedAt: now,
      runs: 0,
      history: [],
    };
    this.automations = [automation, ...this.automations];
    this.changed();
    return automation;
  }

  setEnabled(id: string, enabled: boolean): void {
    const automation = this.automations.find((a) => a.id === id);
    if (!automation) return;
    automation.enabled = enabled;
    delete automation.nextRunAt;
    this.changed();
  }

  /** Remember when the schedule runs next (kept in the file, to notice a missed run). */
  setNextRun(id: string, at: Date | null): void {
    const automation = this.automations.find((a) => a.id === id);
    if (!automation) return;
    const next = at?.toISOString();
    if (automation.nextRunAt === next) return;
    if (next) automation.nextRunAt = next;
    else delete automation.nextRunAt;
    this.changed();
  }

  /** The table it runs for (its rows live in the TableStore). */
  setTable(id: string, table: AutomationView['table'] | null): void {
    const automation = this.automations.find((a) => a.id === id);
    if (!automation) return;
    if (table) automation.table = table;
    else delete automation.table;
    this.changed();
  }

  /** Remember the controls the model found for a block, to go straight to them next time. */
  rememberTargets(id: string, nodeId: string, targets: Record<string, RecordedTarget>): void {
    const node = this.automations
      .find((a) => a.id === id)
      ?.workflow.nodes.find((n) => n.id === nodeId);
    if (node?.kind !== 'fill' && node?.kind !== 'click') return;
    node.targets = { ...node.targets, ...targets };
    this.changed();
  }

  /** Propose a recording for a block, unless the user already declined a first one. */
  propose(id: string, proposal: RecordingProposal): void {
    const automation = this.automations.find((a) => a.id === id);
    if (!automation) return;
    if (proposal.changes.length === 0 && automation.declined?.includes(proposal.nodeId)) return;
    automation.proposal = proposal;
    this.changed();
  }

  answerProposal(id: string, accept: boolean): void {
    const automation = this.automations.find((a) => a.id === id);
    const proposal = automation?.proposal;
    if (!automation || !proposal) return;
    delete automation.proposal;
    const node = automation.workflow.nodes.find((n) => n.id === proposal.nodeId);
    if (node?.kind === 'run') {
      if (accept) {
        node.recording = proposal.recording;
        node.mode = 'replay';
      } else if (proposal.changes.length === 0) {
        automation.declined = [...(automation.declined ?? []), node.id];
      }
    }
    this.changed();
  }

  setRuntime(id: string, state: AutomationRuntime): void {
    if (state.runningNode === undefined && !state.queued) this.runtime.delete(id);
    else this.runtime.set(id, state);
    this.listeners.emit(this.list());
  }

  recordRun(id: string, run: WorkflowRunView): void {
    const automation = this.automations.find((a) => a.id === id);
    if (!automation) return;
    automation.runs += 1;
    automation.lastRun = run;
    automation.history = [run, ...automation.history].slice(0, MAX_HISTORY);
    this.changed();
  }

  delete(id: string): void {
    this.automations = this.automations.filter((a) => a.id !== id);
    this.runtime.delete(id);
    this.changed();
  }

  private changed(): void {
    writeJson(this.file, this.automations);
    this.listeners.emit(this.list());
  }
}

/** A name for an automation saved from a goal: its first words. */
export function nameFromGoal(goal: string): string {
  const words = goal.replace(/\s+/g, ' ').trim().split(' ');
  const short = words.slice(0, 7).join(' ');
  return words.length > 7 ? `${short}…` : short;
}

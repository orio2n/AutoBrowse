import { randomUUID } from 'node:crypto';
import type { Plan, StepStatus } from '@autobrowse/agent';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  AutomationInput,
  AutomationView,
  SessionStepView,
  SessionSummaryView,
  SessionView,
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
  const { steps, plan, ...rest } = session;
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
    goal: string;
    model: string;
    startUrl?: string;
    automationId?: string;
    plan?: Plan;
  }): SessionView {
    const session: SessionView = {
      id: randomUUID(),
      goal: input.goal,
      model: input.model,
      ...(input.startUrl ? { startUrl: input.startUrl } : {}),
      ...(input.automationId ? { automationId: input.automationId } : {}),
      ...(input.plan
        ? {
            plan: {
              steps: input.plan.steps.map((step) => ({ ...step, status: 'pending' as const })),
              domains: input.plan.domains,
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

export class AutomationStore {
  private automations: AutomationView[];
  private readonly listeners = new Listeners<AutomationView[]>();

  constructor(private readonly file: string) {
    this.automations = readJson<AutomationView[]>(file, []);
  }

  onChange(listener: (automations: AutomationView[]) => void): () => void {
    return this.listeners.add(listener);
  }

  list(): AutomationView[] {
    return this.automations;
  }

  get(id: string): AutomationView | undefined {
    return this.automations.find((a) => a.id === id);
  }

  /** Create (no id) or update an automation. */
  /**
   * Create or update an automation. On update, `removePlan` drops the saved plan; otherwise the
   * plan is kept unless a new one is given.
   */
  save(
    input: AutomationInput & { id?: string; fromSessionId?: string; removePlan?: boolean },
  ): AutomationView {
    const now = new Date().toISOString();
    const existing = input.id ? this.get(input.id) : undefined;
    if (existing) {
      existing.name = input.name;
      existing.goal = input.goal;
      if (input.startUrl) existing.startUrl = input.startUrl;
      else delete existing.startUrl;
      if (input.plan) existing.plan = input.plan;
      else if (input.removePlan) delete existing.plan;
      existing.updatedAt = now;
      this.changed();
      return existing;
    }
    const automation: AutomationView = {
      id: randomUUID(),
      name: input.name,
      goal: input.goal,
      ...(input.startUrl ? { startUrl: input.startUrl } : {}),
      ...(input.plan ? { plan: input.plan } : {}),
      ...(input.fromSessionId ? { fromSessionId: input.fromSessionId } : {}),
      createdAt: now,
      updatedAt: now,
      runs: 0,
    };
    this.automations = [automation, ...this.automations];
    this.changed();
    return automation;
  }

  recordRun(id: string, run: { sessionId: string; status: string }): void {
    const automation = this.get(id);
    if (!automation) return;
    automation.runs += 1;
    automation.lastRun = { ...run, at: new Date().toISOString() };
    this.changed();
  }

  delete(id: string): void {
    this.automations = this.automations.filter((a) => a.id !== id);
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

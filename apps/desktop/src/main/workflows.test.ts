import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunStatus } from '@autobrowse/agent';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunGoalOptions, Workflow, WorkflowNode } from '../shared/ipc';
import { AutomationStore } from './store';
import { fillTemplate, Scheduler, WorkflowEngine, type WorkflowAgent } from './workflows';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const newStore = () => {
  dir = mkdtempSync(join(tmpdir(), 'autobrowse-workflows-'));
  return new AutomationStore(join(dir, 'automations.json'));
};

/** An agent that answers each goal with the next scripted result, one run at a time. */
function fakeAgent(results: { status: RunStatus; message: string }[]) {
  const goals: string[] = [];
  const options: RunGoalOptions[] = [];
  let busy = false;
  let overlapped = false;
  let n = 0;
  const agent: WorkflowAgent & { goals: string[]; options: RunGoalOptions[]; planned: string[] } = {
    goals,
    options,
    planned: [],
    get running() {
      return busy;
    },
    async run(goal, opts) {
      if (busy) overlapped = true;
      busy = true;
      goals.push(goal);
      options.push(opts);
      await new Promise((r) => setTimeout(r, 5));
      busy = false;
      const result = results[Math.min(n, results.length - 1)]!;
      n += 1;
      return { ...result, sessionId: `s${n}` };
    },
    async plan(goal) {
      agent.planned.push(goal);
      return { goal, steps: [{ instruction: goal, expect: '' }], domains: [] };
    },
    stop: () => undefined,
  };
  return { agent, overlapped: () => overlapped };
}

const run = (
  goal: string,
  extra: Partial<Extract<WorkflowNode, { kind: 'run' }>> = {},
): WorkflowNode => ({
  id: goal,
  kind: 'run',
  goal,
  mode: 'direct',
  onFailure: 'stop',
  ...extra,
});
const manual = (nodes: WorkflowNode[]): Workflow => ({ trigger: { kind: 'manual' }, nodes });

describe('WorkflowEngine', () => {
  it('runs the blocks in order and passes the previous result on', async () => {
    const store = newStore();
    const { agent } = fakeAgent([
      { status: 'done', message: '518 921' },
      { status: 'done', message: 'Sent' },
    ]);
    const notes: string[] = [];
    const engine = new WorkflowEngine(store, agent, {
      notify: (t, b) => notes.push(`${t} | ${b}`),
    });
    const a = store.save({
      name: 'Lyon',
      workflow: manual([
        run('Population of Lyon?'),
        { id: 'n', kind: 'notify', message: 'Lyon has {{previous}} people' },
        run('Write down {{previous}}', { mode: 'plan' }),
      ]),
      enabled: true,
      catchUp: true,
    });

    engine.enqueue(a.id, 'manual');
    await engine.settled();

    expect(agent.goals).toEqual(['Population of Lyon?', 'Write down 518 921']);
    expect(agent.planned).toEqual(['Write down 518 921']);
    expect(agent.options[1]?.plan?.steps).toHaveLength(1);
    expect(notes).toEqual(['Lyon | Lyon has 518 921 people']);
    expect(store.get(a.id)?.lastRun).toMatchObject({
      status: 'done',
      message: 'Sent',
      trigger: 'manual',
      sessionIds: ['s1', 's2'],
    });
    expect(store.get(a.id)?.runningNode).toBeUndefined();
  });

  it('stops on a condition that is not met, or on a failed run', async () => {
    const store = newStore();
    const { agent } = fakeAgent([{ status: 'done', message: 'Out of stock' }]);
    const engine = new WorkflowEngine(store, agent, { notify: () => undefined });
    const gated = store.save({
      name: 'Stock',
      workflow: manual([
        run('Is the lamp in stock?'),
        { id: 'c', kind: 'condition', check: 'contains', text: 'in stock now' },
        run('Buy the lamp'),
      ]),
      enabled: true,
      catchUp: true,
    });
    engine.enqueue(gated.id, 'manual');
    await engine.settled();
    expect(agent.goals).toEqual(['Is the lamp in stock?']);
    expect(store.get(gated.id)?.lastRun).toMatchObject({
      status: 'skipped',
      message: 'Stopped at block 2: the result does not contain "in stock now"',
    });

    const failing = fakeAgent([{ status: 'failed', message: 'No such page' }]);
    const engine2 = new WorkflowEngine(store, failing.agent, { notify: () => undefined });
    const chain = store.save({
      name: 'Chain',
      workflow: manual([run('First'), run('Second', { onFailure: 'continue' }), run('Third')]),
      enabled: true,
      catchUp: true,
    });
    engine2.enqueue(chain.id, 'manual');
    await engine2.settled();
    // "First" stops the workflow; with onFailure "continue" it would have gone on.
    expect(failing.agent.goals).toEqual(['First']);
    expect(store.get(chain.id)?.lastRun?.message).toBe('Block 1: No such page');
  });

  it('runs queued workflows one after another, never at the same time', async () => {
    const store = newStore();
    const { agent, overlapped } = fakeAgent([{ status: 'done', message: 'ok' }]);
    const engine = new WorkflowEngine(store, agent, { notify: () => undefined }, { idlePollMs: 2 });
    const a = store.save({ name: 'A', workflow: manual([run('A')]), enabled: true, catchUp: true });
    const b = store.save({ name: 'B', workflow: manual([run('B')]), enabled: true, catchUp: true });
    engine.enqueue(a.id, 'manual');
    engine.enqueue(b.id, 'schedule');
    engine.enqueue(a.id, 'manual'); // already queued: ignored
    expect(store.get(b.id)?.queued).toBe(true);
    await engine.settled();
    expect(agent.goals).toEqual(['A', 'B']);
    expect(overlapped()).toBe(false);
  });

  it('fills dates and times in templates', () => {
    const at = new Date(2026, 11, 22, 8, 5);
    expect(fillTemplate('Report of {{today}} at {{now}}: {{previous}}', 'all good', at)).toBe(
      'Report of 2026-12-22 at 08:05: all good',
    );
  });
});

describe('Scheduler', () => {
  const daily = (time: string): Workflow => ({
    trigger: { kind: 'schedule', schedule: { every: 'day', times: [time], days: [] } },
    nodes: [run('Check')],
  });

  it('plans the next run, and starts it once it is due', () => {
    const store = newStore();
    let now = new Date(2026, 11, 22, 8, 0);
    const started: string[] = [];
    const scheduler = new Scheduler(
      store,
      { enqueue: (id) => started.push(id) },
      { now: () => now },
    );
    const a = store.save({ name: 'A', workflow: daily('08:30'), enabled: true, catchUp: false });

    scheduler.tick();
    expect(new Date(store.get(a.id)!.nextRunAt!)).toEqual(new Date(2026, 11, 22, 8, 30));
    expect(started).toEqual([]);

    now = new Date(2026, 11, 22, 8, 30, 15);
    scheduler.tick();
    expect(started).toEqual([a.id]);
    expect(new Date(store.get(a.id)!.nextRunAt!)).toEqual(new Date(2026, 11, 23, 8, 30));
  });

  it('catches up a missed run only when allowed and recent', () => {
    const store = newStore();
    const now = new Date(2026, 11, 22, 14, 0);
    const started: string[] = [];
    const scheduler = new Scheduler(
      store,
      { enqueue: (id) => started.push(id) },
      { now: () => now },
    );
    const yes = store.save({ name: 'Yes', workflow: daily('08:30'), enabled: true, catchUp: true });
    const no = store.save({ name: 'No', workflow: daily('08:30'), enabled: true, catchUp: false });
    // The app was closed at 08:30.
    store.setNextRun(yes.id, new Date(2026, 11, 22, 8, 30));
    store.setNextRun(no.id, new Date(2026, 11, 22, 8, 30));

    scheduler.tick();
    expect(started).toEqual([yes.id]);
    expect(new Date(store.get(no.id)!.nextRunAt!)).toEqual(new Date(2026, 11, 23, 8, 30));
  });

  it('ignores manual and disabled automations, and holds everything while paused', () => {
    const store = newStore();
    let now = new Date(2026, 11, 22, 8, 0);
    const started: string[] = [];
    const scheduler = new Scheduler(
      store,
      { enqueue: (id) => started.push(id) },
      { now: () => now },
    );
    store.save({ name: 'Manual', workflow: manual([run('x')]), enabled: true, catchUp: true });
    const off = store.save({
      name: 'Off',
      workflow: daily('08:30'),
      enabled: false,
      catchUp: true,
    });
    const on = store.save({ name: 'On', workflow: daily('08:30'), enabled: true, catchUp: true });
    expect(scheduler.hasSchedules()).toBe(true);

    scheduler.tick();
    expect(store.get(off.id)?.nextRunAt).toBeUndefined();
    scheduler.setPaused(true);
    now = new Date(2026, 11, 22, 8, 31);
    scheduler.tick();
    expect(started).toEqual([]);
    expect(new Date(store.get(on.id)!.nextRunAt!)).toEqual(new Date(2026, 11, 23, 8, 30));
  });
});

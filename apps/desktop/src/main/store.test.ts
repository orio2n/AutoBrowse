import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Workflow } from '../shared/ipc';
import { AutomationStore, nameFromGoal, SessionStore } from './store';

let dir = '';
const fresh = () => (dir = mkdtempSync(join(tmpdir(), 'autobrowse-store-')));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('SessionStore', () => {
  it('records a run with its steps and persists it', () => {
    const file = join(fresh(), 'sessions.json');
    const store = new SessionStore(file);
    const seen: number[] = [];
    store.onChange((list) => seen.push(list.length));

    const session = store.start({ goal: 'Find the population of Lyon', model: 'Qwen' });
    store.updateStep(session.id, 1, { action: 'Open https://fr.wikipedia.org/wiki/Lyon' });
    store.updateStep(session.id, 1, { ok: true, outcome: 'Opened' });
    store.finish(session.id, { status: 'done', message: '518 921', tokens: 900 });

    expect(store.list()).toMatchObject([
      { goal: 'Find the population of Lyon', status: 'done', stepCount: 1 },
    ]);
    expect(store.get(session.id)?.steps).toEqual([
      { step: 1, action: 'Open https://fr.wikipedia.org/wiki/Lyon', ok: true, outcome: 'Opened' },
    ]);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    const saved = JSON.parse(readFileSync(file, 'utf-8'));
    expect(saved[0]).toMatchObject({ status: 'done', message: '518 921', tokens: 900 });
  });

  it('marks runs cut short by a quit as stopped when it loads', () => {
    const file = join(fresh(), 'sessions.json');
    new SessionStore(file).start({ goal: 'Something long', model: 'Qwen' });
    const reloaded = new SessionStore(file);
    expect(reloaded.list()[0]).toMatchObject({ status: 'stopped' });
  });

  it('deletes and clears, but never a running session', () => {
    const store = new SessionStore(join(fresh(), 'sessions.json'));
    const done = store.start({ goal: 'a', model: 'm' });
    store.finish(done.id, { status: 'done', message: '', tokens: 0 });
    const running = store.start({ goal: 'b', model: 'm' });
    store.delete(running.id);
    expect(store.list()).toHaveLength(2);
    store.clear();
    expect(store.list().map((s) => s.id)).toEqual([running.id]);
  });
});

describe('AutomationStore', () => {
  const workflow = (goal: string): Workflow => ({
    trigger: { kind: 'schedule', schedule: { every: 'day', times: ['08:30'], days: [] } },
    nodes: [{ id: 'a', kind: 'run', goal, mode: 'direct', onFailure: 'stop' }],
  });

  it('creates, edits, records runs and deletes automations', () => {
    const file = join(fresh(), 'automations.json');
    const store = new AutomationStore(file);
    const created = store.save({
      name: 'Lyon',
      workflow: workflow('Population of Lyon?'),
      enabled: true,
      catchUp: true,
    });
    expect(created).toMatchObject({ name: 'Lyon', runs: 0, history: [] });

    store.setNextRun(created.id, new Date(2026, 11, 23, 8, 30));
    store.save({
      id: created.id,
      name: 'Lyon population',
      workflow: workflow('Population of Lyon?'),
      enabled: false,
      catchUp: false,
    });
    const run = {
      at: '2026-12-22T08:30:00.000Z',
      trigger: 'schedule' as const,
      status: 'done' as const,
      message: '518 921',
      sessionIds: ['s1'],
    };
    store.recordRun(created.id, run);
    const reloaded = new AutomationStore(file).get(created.id);
    expect(reloaded).toMatchObject({
      name: 'Lyon population',
      enabled: false,
      runs: 1,
      lastRun: run,
    });
    expect(reloaded?.history).toEqual([run]);
    // Editing clears the planned run: the scheduler plans it again.
    expect(reloaded?.nextRunAt).toBeUndefined();

    store.delete(created.id);
    expect(new AutomationStore(file).list()).toEqual([]);
  });

  it('turns an automation saved before workflows into a one-block workflow', () => {
    const file = join(fresh(), 'automations.json');
    writeFileSync(
      file,
      JSON.stringify([
        {
          id: 'old',
          name: 'Shop',
          goal: 'Open the shop',
          startUrl: 'https://shop.test/',
          plan: { steps: [{ instruction: 'Open the shop', expect: '' }], domains: ['shop.test'] },
          createdAt: 'x',
          updatedAt: 'x',
          runs: 2,
          lastRun: { sessionId: 's9', status: 'done', at: '2026-12-01T10:00:00.000Z' },
        },
      ]),
    );
    const migrated = new AutomationStore(file).get('old')!;
    expect(migrated.workflow.trigger).toEqual({ kind: 'manual' });
    expect(migrated.workflow.nodes[0]).toMatchObject({
      kind: 'run',
      goal: 'Open the shop',
      startUrl: 'https://shop.test/',
      mode: 'saved',
      plan: { domains: ['shop.test'] },
    });
    expect(migrated).toMatchObject({ enabled: true, runs: 2, lastRun: { sessionIds: ['s9'] } });
  });

  it('keeps runtime state out of the file', () => {
    const file = join(fresh(), 'automations.json');
    const store = new AutomationStore(file);
    const created = store.save({
      name: 'A',
      workflow: workflow('x'),
      enabled: true,
      catchUp: true,
    });
    store.setRuntime(created.id, { runningNode: 0 });
    expect(store.get(created.id)?.runningNode).toBe(0);
    expect(readFileSync(file, 'utf-8')).not.toContain('runningNode');
  });

  it('names an automation after the first words of its goal', () => {
    expect(nameFromGoal('Find the cheapest keyboard')).toBe('Find the cheapest keyboard');
    expect(nameFromGoal('Open the shop, find the cheapest keyboard and add it to the cart')).toBe(
      'Open the shop, find the cheapest keyboard…',
    );
  });
});

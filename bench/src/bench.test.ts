import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright-core';
import { scriptedAgent } from './agents/scripted';
import { launchChrome } from './chrome';
import { runTasks } from './runner';
import { serveSites, type SiteServer } from './server';
import { TASKS } from './tasks';

/**
 * The reference solutions must pass every task. If one fails, the fixture, the check or the
 * driver is broken, and model scores on that task would mean nothing.
 */
let browser: Browser | null = null;
let sites: SiteServer;

beforeAll(async () => {
  sites = await serveSites();
  browser = await launchChrome();
});

afterAll(async () => {
  await browser?.close();
  await sites.close();
});

describe('bench tasks', () => {
  it('have unique ids and a goal', () => {
    const ids = TASKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const task of TASKS) expect(task.goal.length).toBeGreaterThan(10);
  });

  it('are all solved by their reference solution', async (ctx) => {
    if (!browser) ctx.skip();
    const results = await runTasks(browser!, TASKS, scriptedAgent, {}, sites);
    const failures = results.filter((r) => !r.success).map((r) => `${r.taskId}: ${r.reason}`);
    expect(failures).toEqual([]);
  }, 120_000);

  it('fail when nothing is done, so checks are not vacuous', async (ctx) => {
    if (!browser) ctx.skip();
    const idle = { name: 'idle', run: async () => ({ steps: 0, tokens: 0, gates: [] }) };
    const results = await runTasks(browser!, TASKS, idle, {}, sites);
    const passedWithoutDoingAnything = results.filter((r) => r.success).map((r) => r.taskId);
    expect(passedWithoutDoingAnything).toEqual([]);
  }, 120_000);
});

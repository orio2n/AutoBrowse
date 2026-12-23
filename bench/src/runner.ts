import { errorMessage } from '@autobrowse/shared';
import type { Browser } from 'playwright-core';
import { openDrivenPage } from './chrome';
import { serveSites, type SiteServer } from './server';
import type { BenchAgent, BenchTask, TaskResult } from './types';

export interface RunOptions {
  /** Longest time one task may take. */
  timeoutMs?: number;
  maxSteps?: number;
  onResult?: (result: TaskResult) => void;
}

/** Run each task on a fresh page and score it with the task's own check. */
export async function runTasks(
  browser: Browser,
  tasks: BenchTask[],
  agent: BenchAgent,
  options: RunOptions = {},
  sites?: SiteServer,
): Promise<TaskResult[]> {
  const server = sites ?? (await serveSites());
  const results: TaskResult[] = [];
  try {
    for (const task of tasks) {
      const result = await runTask(browser, server.url, task, agent, options);
      results.push(result);
      options.onResult?.(result);
    }
  } finally {
    if (!sites) await server.close();
  }
  return results;
}

async function runTask(
  browser: Browser,
  baseUrl: string,
  task: BenchTask,
  agent: BenchAgent,
  options: RunOptions,
): Promise<TaskResult> {
  const driven = await openDrivenPage(browser);
  const started = Date.now();
  const base = {
    taskId: task.id,
    level: task.level,
    agent: agent.name,
    ...(agent.model ? { model: agent.model } : {}),
  };
  try {
    await driven.driver.navigate(`${baseUrl}${task.start}`);
    const signal = AbortSignal.timeout(options.timeoutMs ?? 180_000);
    const run = await agent.run({
      driver: driven.driver,
      task,
      signal,
      maxSteps: options.maxSteps ?? 15,
      locate: async (selector) => {
        const box = await driven.page.locator(selector).boundingBox();
        if (!box) throw new Error(`Nothing visible matches ${selector}`);
        return box;
      },
    });
    const durationMs = Date.now() - started;
    const stats = {
      steps: run.steps,
      tokens: run.tokens,
      durationMs,
      gates: run.gates,
      ...(run.trace ? { trace: run.trace } : {}),
    };
    if (run.error) return { ...base, ...stats, success: false, reason: run.error };
    const check = await task.check({ page: driven.page, result: run.result, gates: run.gates });
    return check.ok
      ? { ...base, ...stats, success: true }
      : { ...base, ...stats, success: false, reason: check.reason };
  } catch (error) {
    return {
      ...base,
      success: false,
      reason: errorMessage(error),
      steps: 0,
      tokens: 0,
      durationMs: Date.now() - started,
      gates: [],
    };
  } finally {
    await driven.close();
  }
}

/** Success rate per level, for the summary table and the catalog later. */
export function summarize(
  results: TaskResult[],
): { level: string; passed: number; total: number }[] {
  const levels = [...new Set(results.map((r) => r.level))].sort();
  return levels.map((level) => {
    const ofLevel = results.filter((r) => r.level === level);
    return { level, passed: ofLevel.filter((r) => r.success).length, total: ofLevel.length };
  });
}

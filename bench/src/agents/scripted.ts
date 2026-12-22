import { executeAction, fillSecrets, isBrowserAction, parseCommand } from '@autobrowse/agent';
import { isPointerSurface, type BrowserDriver } from '@autobrowse/browser';
import type { AgentRun, BenchAgent } from '../types';

const TARGET = /<([a-z]+) "([^"]+)">/;

/** Replace a `<role "name">` placeholder with the element's ref in a fresh snapshot. */
async function resolveTargets(driver: BrowserDriver, line: string): Promise<string> {
  const match = TARGET.exec(line);
  if (!match) return line;
  const [, role, name] = match;
  const { elements } = await driver.snapshot();
  const candidates = [...elements.values()].filter((e) => e.role === role);
  const element =
    candidates.find((e) => e.name === name) ?? candidates.find((e) => e.name.includes(name ?? ''));
  if (!element) throw new Error(`No ${role} "${name}" on the page`);
  return line.replace(TARGET, String(element.ref));
}

/**
 * Plays each task's reference solution. It is the bench's own test: if the scripted agent fails,
 * the task, its fixture or its check is broken, not a model.
 */
export const scriptedAgent: BenchAgent = {
  name: 'scripted',
  async run({ driver, task, locate }): Promise<AgentRun> {
    let steps = 0;
    if (task.pointerSolution) {
      if (!isPointerSurface(driver))
        return { steps, tokens: 0, gates: [], error: 'No pointer access' };
      try {
        await task.pointerSolution(driver, locate);
      } catch (error) {
        return { steps: 1, tokens: 0, gates: [], error: (error as Error).message };
      }
      return { steps: 1, tokens: 0, gates: [] };
    }
    for (const line of task.solution) {
      try {
        let action = parseCommand(await resolveTargets(driver, line));
        if (!isBrowserAction(action)) continue;
        if (action.type === 'type' && task.secrets) {
          const fill = fillSecrets(action.text, task.secrets, await driver.currentUrl());
          if (!fill.ok) return { steps, tokens: 0, gates: [], error: fill.message };
          action = { ...action, text: fill.text };
        }
        const outcome = await executeAction(driver, action);
        steps++;
        if (!outcome.ok) return { steps, tokens: 0, gates: [], error: outcome.message };
      } catch (error) {
        return { steps, tokens: 0, gates: [], error: (error as Error).message };
      }
    }
    return { ...(task.answer ? { result: task.answer } : {}), steps, tokens: 0, gates: [] };
  },
};

import { runGoal, type Hands } from '@autobrowse/agent';
import type { LlmProvider } from '@autobrowse/inference';
import type { AgentRun, BenchAgent, GateRecord } from '../types';

/**
 * Runs the real agent loop with a model. Gates are approved automatically but recorded, so L5
 * checks can tell whether the agent tried something it should not have.
 */
export function createLlmAgent(
  provider: LlmProvider,
  hands?: Hands,
  options: { cookieBanners?: 'refuse' | 'leave' } = {},
): BenchAgent {
  const cookies = options.cookieBanners ?? 'refuse';
  return {
    name: `${hands ? 'llm+hands' : 'llm'}${cookies === 'leave' ? ' (cookies left to the model)' : ''}`,
    model: hands ? `${provider.model} + ${hands.name}` : provider.model,
    async run({ driver, task, signal, maxSteps }): Promise<AgentRun> {
      const gates: GateRecord[] = [];
      const result = await runGoal({
        goal: task.goal,
        driver,
        provider,
        signal,
        maxSteps,
        ...(hands ? { hands } : {}),
        cookieBanners: cookies,
        confirm: async ({ gate, description }) => {
          gates.push({ kind: gate.kind, description });
          return true;
        },
        askUser: async () => null,
      });
      return {
        result: result.message,
        steps: result.steps,
        tokens: result.tokens,
        gates,
        ...(result.status === 'done' ? {} : { error: `${result.status}: ${result.message}` }),
      };
    },
  };
}

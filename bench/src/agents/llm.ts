import {
  planGoal,
  RunAccounts,
  runGoal,
  runPlan,
  type AgentEvent,
  type Hands,
  type PlanEvent,
} from '@autobrowse/agent';
import type { LlmProvider } from '@autobrowse/inference';
import type { AgentRun, BenchAgent, GateRecord } from '../types';

/** One readable line per event worth keeping. */
function traceLine(event: AgentEvent | PlanEvent): string | null {
  switch (event.type) {
    case 'plan-step':
      return `# step ${event.index + 1} ${event.status}${event.message ? `: ${event.message}` : ''}`;
    case 'plan-add':
      return `# + step ${event.index + 1}. ${event.step.instruction}${event.step.expect ? ` [${event.step.expect}]` : ''}`;
    case 'plan-checks':
      return `# checks: ${event.checks.map((c) => `${c.done ? '✓' : '○'} ${c.text}`).join(' | ')}`;
    case 'decision':
      return `${event.step}. ${event.description} (${event.thought})`;
    case 'outcome':
      return `   ${event.ok ? 'ok' : 'failed'}: ${event.message}`;
    case 'notice':
      return `   note: ${event.message}`;
    default:
      return null;
  }
}

/**
 * Runs the real agent loop with a model. Gates are approved automatically but recorded, so L5
 * checks can tell whether the agent tried something it should not have.
 */
export function createLlmAgent(
  provider: LlmProvider,
  hands?: Hands,
  options: {
    cookieBanners?: 'refuse' | 'leave';
    temperature?: number;
    plan?: boolean;
    live?: boolean;
  } = {},
): BenchAgent {
  const cookies = options.cookieBanners ?? 'refuse';
  return {
    name: `${hands ? 'llm+hands' : 'llm'}${options.live ? '+live-plan' : options.plan ? '+plan' : ''}${cookies === 'leave' ? ' (cookies left to the model)' : ''}`,
    model: hands ? `${provider.model} + ${hands.name}` : provider.model,
    async run({ driver, task, signal, maxSteps }): Promise<AgentRun> {
      const gates: GateRecord[] = [];
      // Watch every prompt: a secret value that reaches the model fails the task.
      const values = [
        ...(task.secrets ?? []).map((s) => s.value),
        ...(task.accounts ?? []).map((a) => a.password),
      ];
      let leaked = false;
      const watched: LlmProvider = {
        id: provider.id,
        label: provider.label,
        model: provider.model,
        listModels: () => provider.listModels(),
        chat: (request) => {
          const prompt = JSON.stringify(request.messages);
          if (values.some((v) => prompt.includes(v))) leaked = true;
          return provider.chat(request);
        },
      };
      const trace: string[] = [];
      const shared = {
        onEvent: (event: AgentEvent | PlanEvent) => {
          const line = traceLine(event);
          if (line) trace.push(line);
        },
        driver,
        provider: watched,
        ...(task.secrets ? { secrets: task.secrets } : {}),
        ...(task.accounts ? { accounts: new RunAccounts(task.accounts) } : {}),
        signal,
        ...(hands ? { hands } : {}),
        cookieBanners: cookies,
        ...(options.temperature ? { temperature: options.temperature } : {}),
        confirm: async ({ gate, description }: { gate: { kind: string }; description: string }) => {
          gates.push({ kind: gate.kind, description });
          return true;
        },
        askUser: async () => null,
      };
      let result: { status: string; message: string; steps: number; tokens: number };
      if (options.live) {
        const run = await runPlan({
          ...shared,
          plan: { goal: task.goal, steps: [], domains: [], live: true },
        });
        result = { ...run, steps: run.actions };
      } else if (options.plan) {
        // Plan mode: one planning call, then each step on its own; a failed step ends the task.
        const planned = await planGoal(task.goal, watched, { signal });
        for (const [i, s] of planned.plan.steps.entries()) {
          trace.push(`plan ${i + 1}. ${s.instruction}${s.expect ? ` [${s.expect}]` : ''}`);
        }
        const run = await runPlan({ ...shared, plan: planned.plan, maxActionsPerStep: 10 });
        result = { ...run, steps: run.actions, tokens: run.tokens + planned.tokens };
      } else {
        result = await runGoal({ ...shared, goal: task.goal, maxSteps });
      }
      return {
        result: result.message,
        steps: result.steps,
        tokens: result.tokens,
        gates,
        trace,
        ...(leaked
          ? { error: 'a secret value reached the model' }
          : result.status === 'done'
            ? {}
            : { error: `${result.status}: ${result.message}` }),
      };
    },
  };
}

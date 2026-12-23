import { chatJson, type LlmProvider } from '@autobrowse/inference';
import { z } from 'zod';
import { detectLanguage } from './language';

/**
 * Plans (M2): a goal becomes a short list of steps the user can read and edit before and during a
 * run, plus the sites the plan may visit. Small models do better on one small step at a time than
 * on a long goal, and a visible plan is how the user catches a wrong turn early.
 */

export interface PlanStep {
  /** What to do, in the goal's language: "Open fr.wikipedia.org", "Search for Lyon". */
  instruction: string;
  /** What the page shows once the step is done; empty when there is nothing to check. */
  expect: string;
}

export interface Plan {
  goal: string;
  steps: PlanStep[];
  /** Sites the plan may visit (subdomains included). Empty: no restriction. */
  domains: string[];
  /**
   * Written while it runs (`runLivePlan`): `steps` are run first, as they are, then the model adds
   * the next ones from what the page shows. Otherwise `steps` is the whole plan.
   */
  live?: boolean;
  /** For a live plan: what must be true at the end. Missing: the model lists it. */
  checks?: string[];
}

export const MAX_PLAN_STEPS = 8;

const planReply = z.object({
  steps: z
    .array(
      z.object({
        instruction: z.string().min(3).max(200),
        expect: z.string().max(200),
      }),
    )
    .min(1)
    .max(MAX_PLAN_STEPS),
  domains: z.array(z.string().max(100)).max(6),
});

const PLAN_SCHEMA = {
  name: 'plan',
  schema: z.toJSONSchema(planReply, { target: 'draft-7' }) as Record<string, unknown>,
};

const PLANNER_PROMPT = `You plan tasks for a browser agent that carries them out one step at a time. Split the user's goal into the fewest steps that make sense, from 1 to ${MAX_PLAN_STEPS}.

Each step has:
- "instruction": one short sentence saying what to do, for example "Open https://fr.wikipedia.org", "Search for Lyon", "Open the first picture of the article".
- "expect": what the page shows once the step is done, for example "The article about Lyon is open". Leave it empty if there is nothing visible to check.

Also give "domains": the websites the plan needs, such as "wikipedia.org". Leave it empty if the goal does not say or imply a site.

Rules:
- Keep every detail of the goal (names, numbers, values, {{secret:...}} placeholders) in the step that uses it, written exactly as in the goal.
- Do not add steps, sites or details the goal does not ask for.
- A question becomes the steps that reach the page with the answer, and a last step that reads the answer.
- A goal of one action is one step.

Reply with JSON only: {"steps": [{"instruction": "...", "expect": "..."}], "domains": ["..."]}`;

/** "https://www.Example.com/x" or "example.com" → "example.com"; anything else → null. */
export function normalizeDomain(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`)
      .hostname;
    const domain = host.replace(/^www\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || domain === 'localhost' ? domain : null;
  } catch {
    return null;
  }
}

/** Domains written in the goal itself, as addresses or bare names such as "wikipedia.org". */
export function domainsInText(text: string): string[] {
  const pattern = /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\b/gi;
  const found = [...text.matchAll(pattern)]
    // Not the end of an email address, nor a file name.
    .filter((m) => text[m.index - 1] !== '@')
    .map((m) => m[0]);
  const domains = found
    .filter((m) => !/\.(png|jpe?g|pdf|zip|csv|txt|html?)$/i.test(m))
    .map((m) => normalizeDomain(m))
    .filter((d): d is string => d !== null);
  return [...new Set(domains)];
}

/** Ask the model for a plan. Throws when it cannot produce one. */
export async function planGoal(
  goal: string,
  provider: LlmProvider,
  options: { signal?: AbortSignal } = {},
): Promise<{ plan: Plan; tokens: number }> {
  const language = detectLanguage(goal);
  const inLanguage =
    language && language !== 'English'
      ? `\n\nWrite each "instruction" and "expect" in ${language}, the language of the goal.`
      : '';
  const { value, responses } = await chatJson(
    provider,
    {
      messages: [
        { role: 'system', content: PLANNER_PROMPT + inLanguage },
        { role: 'user', content: `Goal: ${goal}` },
      ],
      jsonSchema: PLAN_SCHEMA,
      maxTokens: 700,
      ...(options.signal ? { signal: options.signal } : {}),
    },
    (raw) => {
      const parsed = planReply.safeParse(raw);
      return parsed.success
        ? { ok: true, value: parsed.data }
        : {
            ok: false,
            error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          };
    },
  );
  const tokens = responses.reduce(
    (sum, r) => sum + (r.usage?.promptTokens ?? 0) + (r.usage?.completionTokens ?? 0),
    0,
  );
  const domains = [
    ...new Set([
      ...domainsInText(goal),
      ...value.domains.map((d) => normalizeDomain(d)).filter((d): d is string => d !== null),
    ]),
  ];
  const steps = value.steps.map((s) => ({
    instruction: s.instruction.trim(),
    expect: s.expect.trim(),
  }));
  return { plan: { goal, steps, domains }, tokens };
}

/** A plan of one step that is the goal itself: for "run without planning" and as a fallback. */
export function singleStepPlan(goal: string): Plan {
  return { goal, steps: [{ instruction: goal, expect: '' }], domains: domainsInText(goal) };
}

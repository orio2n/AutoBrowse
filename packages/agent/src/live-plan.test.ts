import type { BrowserDriver, PageSnapshot } from '@autobrowse/browser';
import type { ChatRequest, LlmProvider } from '@autobrowse/inference';
import { describe, expect, it } from 'vitest';
import type { Plan } from './plan';
import { runPlan, type PlanEvent, type PlanRunOptions } from './run-plan';

const snapshot: PageSnapshot = {
  url: 'https://shop.test/',
  title: 'Shop',
  text: 'Page: Shop — https://shop.test/\n[1] link "Mice"',
  elements: new Map(),
  tokens: 10,
};
const page: BrowserDriver = {
  navigate: async () => undefined,
  snapshot: async () => snapshot,
  click: async () => undefined,
  type: async () => undefined,
  select: async () => undefined,
  press: async () => undefined,
  scroll: async () => undefined,
  waitForText: async () => true,
  highlight: async () => undefined,
  element: () => undefined,
  currentUrl: async () => snapshot.url,
};

const act = (action: object) => ({ progress: 'p', thought: 't', action });
const done = (result: string) => act({ type: 'done', result });
const fail = (reason: string) => act({ type: 'fail', reason });
const look = (next: string, achieved: number[] = [], worked = true) => ({
  seen: 'what the page shows',
  last_step_worked: worked,
  achieved: { check_1: achieved.includes(1), check_2: achieved.includes(2) },
  next,
  expect: '',
});

/** Answers each kind of request from its own list, in order. */
function model(replies: { checks?: object[]; review?: object[]; decision?: object[] }) {
  const requests: ChatRequest[] = [];
  const left = { checks: [], review: [], decision: [], ...replies } as Record<string, object[]>;
  const provider: LlmProvider = {
    id: 'script',
    label: 'Script',
    model: 'script',
    chat: async (request) => {
      requests.push(request);
      const next = left[request.jsonSchema!.name]?.shift();
      if (!next) throw new Error(`No reply left for ${request.jsonSchema!.name}`);
      return { content: JSON.stringify(next), durationMs: 1, model: 'script' };
    },
    listModels: async () => [],
  };
  const prompts = (name: string) =>
    requests.filter((r) => r.jsonSchema?.name === name).map((r) => r.messages[1]!.content);
  return { provider, prompts };
}

const live = (goal: string, more: Partial<Plan> = {}): Plan => ({
  goal,
  steps: [],
  domains: [],
  live: true,
  ...more,
});

async function run(
  plan: Plan,
  replies: Parameters<typeof model>[0],
  extra: Partial<PlanRunOptions> = {},
) {
  const script = model(replies);
  const events: PlanEvent[] = [];
  const result = await runPlan({
    plan,
    driver: page,
    provider: script.provider,
    confirm: async () => true,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  const steps = events.flatMap((e) => (e.type === 'plan-add' ? [e.step.instruction] : []));
  return { result, events, steps, ...script };
}

const two = { checks: ['The lamp is in the cart', 'The mouse is in the cart'], domains: [] };

describe('a live plan', () => {
  it('writes one step at a time until every check is achieved', async () => {
    const r = await run(live('Put the lamp and the mouse in my cart'), {
      checks: [two],
      review: [look('Add the lamp'), look('Add the mouse', [1]), look('', [2])],
      decision: [done('Lamp added'), done('Mouse added')],
    });
    expect(r.result).toMatchObject({
      status: 'done',
      message: 'Mouse added',
      statuses: ['done', 'done'],
    });
    expect(r.steps).toEqual(['Add the lamp', 'Add the mouse']);
    const checks = r.events.flatMap((e) =>
      e.type === 'plan-checks' ? [e.checks.map((c) => c.done)] : [],
    );
    expect(checks).toEqual([
      [false, false],
      [true, false],
      [true, true],
    ]);
    expect(r.prompts('review')[1]).toContain('- Add the lamp → done: Lamp added');
  });

  it('looks for another way when a step fails', async () => {
    const r = await run(live('Put the lamp in my cart'), {
      checks: [{ checks: ['The lamp is in the cart'], domains: [] }],
      review: [
        look('Open the Lamps page'),
        look('Open the lamps page.', [], false),
        look('Search for lamp'),
        look('', [1]),
      ],
      decision: [fail('No such page'), done('Lamp added')],
    });
    expect(r.steps).toEqual(['Open the Lamps page', 'Search for lamp']);
    expect(r.result).toMatchObject({ status: 'done', statuses: ['failed', 'done'] });
    expect(r.prompts('review')[2]).toContain('already failed. Write a different one');
  });

  it('asks the user after three failures in a row, and can stop there', async () => {
    const asked: number[] = [];
    const r = await run(
      live('Put the lamp in my cart'),
      {
        checks: [{ checks: ['The lamp is in the cart'], domains: [] }],
        review: [look('a'), look('b', [], false), look('c', [], false), look('d', [], false)],
        decision: [fail('1'), fail('2'), fail('3')],
      },
      {
        onStepFailed: async ({ index }) => {
          asked.push(index);
          return 'stop';
        },
      },
    );
    expect(asked).toEqual([2]);
    expect(r.result).toMatchObject({ status: 'failed', message: '3' });
  });

  it('runs the steps the user wrote first, as they are, then goes on', async () => {
    const r = await run(
      live('Put the lamp and the mouse in my cart', {
        steps: [
          { instruction: 'Open the shop', expect: '' },
          { instruction: 'Use the red lamp', expect: '' },
        ],
        checks: two.checks,
        domains: ['shop.test'],
      }),
      {
        review: [look('something else', [1]), look('', [2])],
        decision: [done('Red lamp added'), done('Mouse added')],
      },
      { fromStep: 1, earlierResults: ['The shop is open'] },
    );
    expect(r.prompts('decision')[0]).toContain('Current step: Use the red lamp');
    expect(r.steps).toEqual(['something else']);
    expect(r.result.results).toEqual(['The shop is open', 'Red lamp added', 'Mouse added']);
  });

  it('asks before leaving the sites of the goal', async () => {
    const gates: string[] = [];
    await run(
      live('Find the lamp on shop.test'),
      {
        checks: [{ checks: ['The lamp is found'], domains: [] }],
        review: [look('Open the other site'), look('', [1])],
        decision: [act({ type: 'navigate', url: 'https://elsewhere.test' }), done('ok')],
      },
      {
        confirm: async ({ gate }) => {
          gates.push(gate.kind);
          return false;
        },
      },
    );
    expect(gates).toEqual(['off-allowlist']);
  });
});

import type { BrowserDriver, PageSnapshot } from '@autobrowse/browser';
import type { ChatRequest, LlmProvider } from '@autobrowse/inference';
import { describe, expect, it } from 'vitest';
import { domainsInText, normalizeDomain, planGoal, singleStepPlan, type Plan } from './plan';
import { runPlan, type PlanEvent } from './run-plan';

function page(): BrowserDriver {
  const snapshot: PageSnapshot = {
    url: 'https://shop.test/',
    title: 'Shop',
    text: 'Page: Shop — https://shop.test/\n[1] link "Mice"',
    elements: new Map(),
    tokens: 10,
  };
  return {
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
}

/** Answers agent turns from `decisions` in order, and step checks from `verdicts` in order. */
function model(
  decisions: object[],
  verdicts: object[] = [],
): LlmProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let turn = 0;
  let check = 0;
  return {
    id: 'script',
    label: 'Script',
    model: 'script',
    requests,
    chat: async (request) => {
      requests.push(request);
      const checking = request.messages[0]!.content.startsWith('You check the work');
      const next = checking
        ? (verdicts[check++] ?? { achieved: true, reason: 'ok' })
        : decisions[Math.min(turn++, decisions.length - 1)];
      return { content: JSON.stringify(next), durationMs: 1, model: 'script' };
    },
    listModels: async () => [],
  };
}

const done = (result: string) => ({
  progress: 'p',
  thought: 't',
  action: { type: 'done', result },
});
const click = { progress: 'p', thought: 't', action: { type: 'scroll', direction: 'down' } };
const giveUp = { progress: 'p', thought: 't', action: { type: 'fail', reason: 'No such page' } };

const plan: Plan = {
  goal: 'What does the Comet mouse cost?',
  steps: [
    { instruction: 'Open the Mice category', expect: 'The list of mice is shown' },
    { instruction: 'Read the price of the Comet wireless mouse', expect: '' },
  ],
  domains: ['shop.test'],
};

describe('domains', () => {
  it('normalizes addresses and finds them in a goal', () => {
    expect(normalizeDomain('https://www.Example.com/path')).toBe('example.com');
    expect(normalizeDomain('not a domain')).toBeNull();
    expect(
      domainsInText('Va sur fr.wikipedia.org puis https://www.youtube.com/watch, écris à a@b.com'),
    ).toEqual(['fr.wikipedia.org', 'youtube.com']);
  });
});

describe('planGoal', () => {
  it('turns a goal into steps and sites', async () => {
    const planner = model([
      {
        steps: [
          { instruction: ' Open https://fr.wikipedia.org ', expect: '' },
          { instruction: 'Search for Lyon', expect: 'The article about Lyon is open' },
        ],
        domains: ['https://fr.wikipedia.org/', 'nonsense'],
      },
    ]);
    const { plan: made } = await planGoal('Find Lyon on fr.wikipedia.org', planner);
    expect(made.steps).toEqual([
      { instruction: 'Open https://fr.wikipedia.org', expect: '' },
      { instruction: 'Search for Lyon', expect: 'The article about Lyon is open' },
    ]);
    expect(made.domains).toEqual(['fr.wikipedia.org']);
    expect(planner.requests[0]!.jsonSchema?.name).toBe('plan');
  });

  it('can stand for the goal itself in one step', () => {
    expect(singleStepPlan('Open youtube.com')).toEqual({
      goal: 'Open youtube.com',
      steps: [{ instruction: 'Open youtube.com', expect: '' }],
      domains: ['youtube.com'],
    });
  });
});

describe('runPlan', () => {
  it('runs the steps in order and tells each one what came before', async () => {
    const agent = model([done('The mice are listed'), done('The Comet costs €29.90')]);
    const events: PlanEvent[] = [];
    const result = await runPlan({
      plan,
      driver: page(),
      provider: agent,
      confirm: async () => true,
      onEvent: (e) => events.push(e),
    });

    expect(result).toMatchObject({
      status: 'done',
      message: 'The Comet costs €29.90',
      statuses: ['done', 'done'],
    });
    const stepEvents = events
      .filter((e) => e.type === 'plan-step')
      .map((e) => `${e.index}:${e.status}`);
    expect(stepEvents).toEqual(['0:running', '0:done', '1:running', '1:done']);
    const second = agent.requests.find((r) => r.messages[1]!.content.includes('step 2 of 2'))!;
    expect(second.messages[1]!.content).toContain(
      '1. Open the Mice category → The mice are listed',
    );
    expect(second.messages[1]!.content).toContain('Current step: Read the price');
    // Only the step with an expected outcome is checked.
    expect(agent.requests.filter((r) => r.jsonSchema?.name === 'verdict')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'finished')).toHaveLength(1);
  });

  it('tries a step again when the page does not show its expected outcome', async () => {
    const agent = model(
      [done('Listed'), click, done('Listed now'), done('€29.90')],
      [
        { achieved: false, reason: 'The page still shows the home page' },
        { achieved: true, reason: 'ok' },
      ],
    );
    const result = await runPlan({
      plan,
      driver: page(),
      provider: agent,
      confirm: async () => true,
    });
    expect(result.status).toBe('done');
    const retry = agent.requests[2]!.messages[1]!.content;
    expect(retry).toContain('The step does not look complete: The page still shows the home page');
  });

  it('asks what to do when a step fails, and can skip it', async () => {
    const asked: number[] = [];
    const agent = model([giveUp, done('€29.90')]);
    const result = await runPlan({
      plan,
      driver: page(),
      provider: agent,
      confirm: async () => true,
      onStepFailed: async ({ index }) => {
        asked.push(index);
        return 'skip';
      },
    });
    expect(asked).toEqual([0]);
    expect(result.statuses).toEqual(['skipped', 'done']);
    expect(agent.requests.at(-1)!.messages[1]!.content).toContain('→ skipped by the user');
  });

  it('stops on a failed step when nobody decides', async () => {
    const result = await runPlan({
      plan,
      driver: page(),
      provider: model([giveUp]),
      confirm: async () => true,
    });
    expect(result).toMatchObject({ status: 'failed', statuses: ['failed', 'pending'] });
    expect(result.message).toBe('Step 1 failed: No such page');
  });

  it('runs from a later step, with the results of the earlier ones', async () => {
    const agent = model([done('€29.90')]);
    const checkpoints: number[] = [];
    const result = await runPlan({
      plan,
      fromStep: 1,
      earlierResults: ['The mice are listed'],
      driver: page(),
      provider: agent,
      confirm: async () => true,
      checkpoint: async () => {
        checkpoints.push(Date.now());
      },
    });
    expect(result.statuses).toEqual(['done', 'done']);
    expect(agent.requests).toHaveLength(1);
    expect(agent.requests[0]!.messages[1]!.content).toContain('→ The mice are listed');
    expect(checkpoints).toHaveLength(1);
  });
});

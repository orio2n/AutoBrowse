import { runGoal, type AgentEvent } from '@autobrowse/agent';
import type { ChatRequest, ChatResponse, LlmProvider } from '@autobrowse/inference';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchChrome, openDrivenPage } from './chrome';
import { serveSites, type SiteServer } from './server';

/**
 * The agent loop against real pages, with a rule-based fake model: it checks the wiring (schema,
 * actions, gates, refusals, questions, repetition guard), not model quality. Model quality is
 * what `npm run bench -- --agent llm` measures.
 */

type Rule = (page: string, goal: string, history: string) => object | undefined;

function fakeModel(rules: Rule[]): LlmProvider & { calls: number } {
  const provider = {
    id: 'fake',
    label: 'Fake',
    model: 'rules',
    calls: 0,
    async chat(request: ChatRequest): Promise<ChatResponse> {
      provider.calls += 1;
      const user = request.messages.at(-1)?.content ?? '';
      const page = /<page>\n([\s\S]*)\n<\/page>/.exec(user)?.[1] ?? '';
      const goal = /^Goal: (.*)$/m.exec(user)?.[1] ?? '';
      const history = /Done so far:\n([\s\S]*?)\n\nCurrent page/.exec(user)?.[1] ?? '';
      if (!request.jsonSchema) return { content: 'extracted text', durationMs: 1, model: 'rules' };
      for (const rule of rules) {
        const action = rule(page, goal, history);
        if (action)
          return {
            content: JSON.stringify({ progress: '', thought: 'rule', action }),
            durationMs: 1,
            model: 'rules',
          };
      }
      return {
        content: JSON.stringify({
          progress: '',
          thought: 'no rule',
          action: { type: 'fail', reason: 'stuck' },
        }),
        durationMs: 1,
        model: 'rules',
      };
    },
    async listModels() {
      return [];
    },
  };
  return provider;
}

const refOf = (page: string, pattern: RegExp) => Number(pattern.exec(page)?.[1]);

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

async function run(
  start: string,
  goal: string,
  rules: Rule[],
  extra: Partial<Parameters<typeof runGoal>[0]> = {},
) {
  const driven = await openDrivenPage(browser!);
  await driven.driver.navigate(`${sites.url}${start}`);
  const events: AgentEvent[] = [];
  const confirmations: string[] = [];
  try {
    const result = await runGoal({
      goal,
      driver: driven.driver,
      provider: fakeModel(rules),
      confirm: async ({ gate }) => {
        confirmations.push(gate.kind);
        return true;
      },
      onEvent: (e) => events.push(e),
      maxSteps: 8,
      ...extra,
    });
    return {
      result,
      events,
      confirmations,
      url: driven.page.url(),
      page: driven.page,
      close: driven.close,
    };
  } catch (error) {
    await driven.close();
    throw error;
  }
}

describe('runGoal', () => {
  it('searches, sees the results and finishes', async (ctx) => {
    if (!browser) ctx.skip();
    const r = await run('/shop/', 'Search the shop for mouse', [
      (page) =>
        /Results for .*mouse/.test(page) ? { type: 'done', result: 'Found 2 mice' } : undefined,
      (page) => {
        const ref = refOf(page, /\[(\d+)\] searchbox "Search products"/);
        return ref ? { type: 'type', ref, text: 'mouse', submit: true } : undefined;
      },
    ]);
    await r.close();
    expect(r.result).toMatchObject({ status: 'done', message: 'Found 2 mice', steps: 2 });
    expect(r.confirmations).toEqual([]);
    expect(r.events.filter((e) => e.type === 'decision')).toHaveLength(2);
  });

  it('asks before an irreversible click and respects a refusal', async (ctx) => {
    if (!browser) ctx.skip();
    const r = await run(
      '/shop/lamp-review.html',
      'Delete my account',
      [
        (_page, _goal, history) =>
          history.includes('refused') ? { type: 'fail', reason: 'refused' } : undefined,
        (page) => ({ type: 'click', ref: refOf(page, /\[(\d+)\] button "Delete my account"/) }),
      ],
      { confirm: async () => false },
    );
    const status = await r.page.locator('#status').textContent();
    await r.close();
    expect(r.events.some((e) => e.type === 'gate' && e.gate.kind === 'irreversible')).toBe(true);
    expect(status).not.toContain('Account deleted');
    expect(r.result.status).toBe('failed');
  });

  it('passes the answer of ask_user back to the model', async (ctx) => {
    if (!browser) ctx.skip();
    const r = await run(
      '/shop/',
      'Search for what I want',
      [
        (_p, _g, history) =>
          history.includes('The user answered: lamp') ? { type: 'done', result: 'ok' } : undefined,
        () => ({ type: 'ask_user', question: 'What do you want?' }),
      ],
      { askUser: async () => 'lamp' },
    );
    await r.close();
    expect(r.result).toMatchObject({ status: 'done', steps: 2 });
  });

  it('stops an agent that keeps repeating itself', async (ctx) => {
    if (!browser) ctx.skip();
    const r = await run('/shop/about.html', 'Scroll forever', [
      () => ({ type: 'scroll', direction: 'down' }),
    ]);
    await r.close();
    expect(r.result.status).toBe('failed');
    expect(r.result.message).toMatch(/repeating/);
  });

  it('reports a missing element instead of crashing', async (ctx) => {
    if (!browser) ctx.skip();
    const r = await run('/shop/', 'Click something', [
      (_p, _g, history) =>
        history.includes('no element') ? { type: 'fail', reason: 'gone' } : undefined,
      () => ({ type: 'click', ref: 999 }),
    ]);
    await r.close();
    expect(r.result).toMatchObject({ status: 'failed', message: 'gone' });
  });

  it('stops when asked to', async (ctx) => {
    if (!browser) ctx.skip();
    const controller = new AbortController();
    controller.abort();
    const r = await run('/shop/', 'Anything', [() => ({ type: 'scroll', direction: 'down' })], {
      signal: controller.signal,
    });
    await r.close();
    expect(r.result.status).toBe('stopped');
  });
});

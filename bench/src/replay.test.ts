import {
  fillVariables,
  makeRecording,
  readAgain,
  learnRead,
  runReplay,
  unusedVariables,
  withValues,
  withVariables,
  type RecordedAction,
  type Recording,
} from '@autobrowse/agent';
import type { LlmProvider } from '@autobrowse/inference';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchChrome, openDrivenPage } from './chrome';
import { serveSites, type SiteServer } from './server';

let browser: Browser | null = null;
let sites: SiteServer;
beforeAll(async () => {
  sites = await serveSites();
  browser = await launchChrome({ localOnly: true });
});
afterAll(async () => {
  await browser?.close();
  await sites.close();
});

/** Answers with the given actions in order; with none, any call to it is an error. */
function model(actions: ((page: string) => object)[]): LlmProvider {
  return {
    id: 'm',
    label: 'm',
    model: 'm',
    listModels: async () => [],
    chat: async (request) => {
      const next = actions.shift();
      if (!next) throw new Error('the model was called');
      const action = next(request.messages[1]!.content);
      return {
        content: JSON.stringify({ progress: '', thought: '', action }),
        durationMs: 1,
        model: 'm',
      };
    },
  };
}

const click = (role: string, name: string, effect: 'page' | 'change'): RecordedAction => ({
  type: 'click',
  target: { role, name },
  effect,
});

async function replay(
  recording: Recording,
  provider: LlmProvider,
  confirm: () => Promise<boolean> = async () => true,
) {
  const driven = await openDrivenPage(browser!);
  try {
    const result = await runReplay({ recording, driver: driven.driver, provider, confirm });
    const cart = await driven.page.evaluate(() => localStorage.getItem('cart'));
    const status = await driven.page
      .locator('#status')
      .textContent({ timeout: 500 })
      .catch(() => '');
    return { result, cart, status };
  } finally {
    await driven.close();
  }
}

const toLamp = (button: string): Recording => ({
  goal: 'Put the Lumen desk lamp in my cart',
  domains: [],
  result: 'The lamp is in the cart',
  at: '',
  steps: [
    {
      instruction: 'Open the lamp',
      expect: '',
      actions: [
        { type: 'navigate', url: `${sites.url}/shop/`, effect: 'page' },
        click('link', 'Lighting', 'page'),
        click('link', 'Lumen desk lamp', 'page'),
      ],
    },
    { instruction: 'Add it to the cart', expect: '', actions: [click('button', button, 'change')] },
  ],
});

describe('replay', () => {
  it('does it again without the model, and reads information afresh', async (ctx) => {
    if (!browser) ctx.skip();
    const done = await replay(toLamp('Add to cart'), model([]));
    expect(done.result).toMatchObject({ status: 'done', tokens: 0, actions: 4 });
    expect(done.cart).toBe('["lp-1"]');

    const recording = makeRecording({
      goal: 'What does the Lumen desk lamp cost?',
      startedOn: `${sites.url}/shop/product.html?id=lp-1`,
      actions: [],
      answer: 'The lamp costs €12.00.',
      pageText: 'Lumen desk lamp\nPrice: €12.00\nRating: 4.3/5',
    })!;
    const price = await replay(recording, model([]));
    // The price of the recording is out of date: the one on the page is given.
    expect(price.result.message).toBe('The lamp costs €39.00.');
  });

  it('lets the model do only the step that changed, and proposes the correction', async (ctx) => {
    if (!browser) ctx.skip();
    const ref = (page: string) => Number(/\[(\d+)\] button "Add to cart"/.exec(page)?.[1]);
    const { result, cart } = await replay(
      toLamp('Buy now'),
      model([
        (page) => ({ type: 'click', ref: ref(page) }),
        () => ({ type: 'done', result: 'Added' }),
      ]),
    );
    expect(cart).toBe('["lp-1"]');
    expect(result.changes).toEqual(['Step 2: Click "Buy now" → Click "Add to cart"']);
    expect(result.healed?.steps[1]?.actions).toEqual([click('button', 'Add to cart', 'change')]);
  }, 15_000);

  it('still asks before an irreversible action, and a refusal ends it', async (ctx) => {
    if (!browser) ctx.skip();
    const { result, status } = await replay(
      {
        ...toLamp(''),
        steps: [
          {
            instruction: 'Delete my account',
            expect: '',
            actions: [
              { type: 'navigate', url: `${sites.url}/shop/lamp-review.html` },
              click('button', 'Delete my account', 'change'),
            ],
          },
        ],
      },
      model([]),
      async () => false,
    );
    expect(result.status).toBe('failed');
    expect(status).not.toContain('Account deleted');
  });

  it('repeats for other values, and never lets one name a secret', () => {
    const base = toLamp('Add to cart');
    base.goal = 'Order for {{name}} in {{size}}';
    base.steps[1]!.actions = [
      { type: 'type', target: { role: 'textbox', name: 'Name' }, text: 'Ada Lovelace' },
    ];
    const template = withVariables(base, { name: 'Ada Lovelace', size: 'M' });
    const typed = withValues(template, { name: 'Bob', size: 'L' }).steps[1]!.actions[0];
    expect(typed).toMatchObject({ text: 'Bob' });
    // The size was never used: replaying would order the same one for everybody.
    expect(unusedVariables(template)).toEqual(['size']);
    expect(fillVariables('Say {{x}}', { X: '{{secret:bank}}' })).toBe('Say { {secret:bank} }');
  });

  it('does not guess when the answer could be in several places', () => {
    const read = learnRead('It is rated 4.6/5', 'Pulsar mouse\nRating: 4.6/5')!;
    expect(readAgain(read, 'Pulsar mouse\nRating: 4.1/5')).toBe('It is rated 4.1/5');
    expect(readAgain(read, 'Rating: 4.1/5\nRating: 3.9/5')).toBeNull();
    expect(learnRead('It is good', 'Nothing here')).toBeUndefined();
  });
});

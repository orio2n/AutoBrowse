import type { BrowserDriver, CookieRefusal, PageSnapshot } from '@autobrowse/browser';
import type { ChatRequest, LlmProvider } from '@autobrowse/inference';
import { describe, expect, it } from 'vitest';
import { runGoal, type AgentEvent } from './agent';
import { acceptsCookies, goalAcceptsCookies } from './cookies';
import { gateFor } from './gates';

describe('acceptsCookies', () => {
  it('recognizes buttons that accept cookies', () => {
    for (const label of [
      'Accept all',
      'Accept All Cookies',
      'Autoriser tous les cookies',
      'Tout accepter',
      'Accepter et fermer',
      "J'accepte",
      'Alle akzeptieren',
      'Aceptar todo',
      'Accetta tutto',
      'Aceitar todos',
    ]) {
      expect(acceptsCookies(label), label).toBe(true);
    }
    for (const label of ['Refuser les cookies optionnels', 'Accept invitation', 'Se connecter']) {
      expect(acceptsCookies(label), label).toBe(false);
    }
  });

  it('gates a click on such a button', () => {
    const gate = gateFor(
      { type: 'click', ref: 3 },
      { target: { role: 'button', name: 'Autoriser tous les cookies' } },
    );
    expect(gate?.kind).toBe('consent');
  });
});

describe('goalAcceptsCookies', () => {
  it('is true only when the goal asks to accept cookies', () => {
    expect(goalAcceptsCookies('Open example.com and accept all cookies')).toBe(true);
    expect(goalAcceptsCookies('Va sur lemonde.fr, accepte les cookies et lis la une')).toBe(true);
    expect(goalAcceptsCookies('Open instagram and log in')).toBe(false);
    expect(goalAcceptsCookies("Va sur le site mais n'accepte pas les cookies")).toBe(false);
    expect(goalAcceptsCookies('Read the news without accepting cookies')).toBe(false);
  });
});

function fakeDriver(refusals: (CookieRefusal | null)[]): BrowserDriver & { checks: number[] } {
  const snapshot: PageSnapshot = {
    url: 'https://www.instagram.com/',
    title: 'Instagram',
    text: 'Page: Instagram — https://www.instagram.com/\n[1] textbox "User name" value=""',
    elements: new Map(),
    tokens: 20,
  };
  const checks: number[] = [];
  return {
    checks,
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
    refuseCookies: async (options) => {
      checks.push(options?.waitMs ?? 0);
      return refusals.shift() ?? null;
    },
  };
}

function scriptedModel(decisions: object[]): LlmProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    id: 'script',
    label: 'Script',
    model: 'script',
    requests,
    chat: async (request) => {
      requests.push(request);
      const next = decisions[Math.min(requests.length - 1, decisions.length - 1)];
      return { content: JSON.stringify(next), durationMs: 1, model: 'script' };
    },
    listModels: async () => [],
  };
}

const scroll = {
  progress: 'Nothing yet',
  thought: 't',
  action: { type: 'scroll', direction: 'down' },
};
const done = { progress: 'p', thought: 't', action: { type: 'done', result: 'ok' } };

describe('runGoal and cookie banners', () => {
  it('refuses a banner before the step, tells the user and the model', async () => {
    const driver = fakeDriver([{ label: 'Refuser les cookies optionnels', how: 'label' }]);
    const model = scriptedModel([scroll, done]);
    const events: AgentEvent[] = [];
    const result = await runGoal({
      goal: 'Open Instagram',
      driver,
      provider: model,
      confirm: async () => true,
      onEvent: (event) => events.push(event),
    });

    expect(result.status).toBe('done');
    expect(events).toContainEqual({
      type: 'notice',
      step: 1,
      message: 'Refused optional cookies: clicked "Refuser les cookies optionnels"',
    });
    expect(model.requests[0]!.messages[1]!.content).toContain(
      'Cookie banner (handled by the browser) → ok',
    );
    // A new page gets a moment for its banner; the same page is checked without waiting.
    expect(driver.checks).toEqual([800, 0]);
  });

  it('leaves banners alone when told to, or when the goal asks to accept cookies', async () => {
    for (const options of [
      { goal: 'Open Instagram', cookieBanners: 'leave' as const },
      { goal: 'Open Instagram and accept the cookies' },
    ]) {
      const driver = fakeDriver([{ label: 'Refuser', how: 'label' }]);
      await runGoal({
        ...options,
        driver,
        provider: scriptedModel([done]),
        confirm: async () => true,
      });
      expect(driver.checks).toEqual([]);
    }
  });
});

import type { BrowserDriver, PageSnapshot } from '@autobrowse/browser';
import type { ChatRequest, LlmProvider } from '@autobrowse/inference';
import { describe, expect, it } from 'vitest';
import { runGoal, type AgentEvent } from './agent';
import { fillSecrets, maskSecrets, secretNames, type AgentSecret } from './secrets';

const club: AgentSecret = { name: 'club', site: 'club.test', value: 'hunter2-is-long' };
const open: AgentSecret = { name: 'wifi', value: 'open-sesame-42' };

describe('secret placeholders', () => {
  it('finds the names a goal refers to', () => {
    expect(
      secretNames('Log in with {{secret:club}} then {{ secret:wifi }} and {{secret:club}}'),
    ).toEqual(['club', 'wifi']);
  });

  it('fills them only on the secret’s site', () => {
    const ok = fillSecrets('{{secret:club}}', [club], 'https://www.club.test/login');
    expect(ok).toMatchObject({ ok: true, text: 'hunter2-is-long', unrestricted: [] });

    const elsewhere = fillSecrets('{{secret:club}}', [club], 'https://evil.test/login');
    expect(elsewhere.ok).toBe(false);
    if (!elsewhere.ok) expect(elsewhere.message).toContain('may only be typed on club.test');

    const unknown = fillSecrets('{{secret:bank}}', [club], 'https://club.test');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.message).toContain('no secret named "bank"');
  });

  it('lists secrets without a site, which need the user’s OK', () => {
    const fill = fillSecrets('{{secret:wifi}}', [open], 'https://router.local');
    expect(fill).toMatchObject({ ok: true, unrestricted: [open] });
  });

  it('masks values in any text', () => {
    expect(maskSecrets('value="hunter2-is-long"', [club])).toBe('value="{{secret:club}}"');
  });
});

/** A login page whose password field shows what was typed, as a careless page might. */
function loginPage(url: string): BrowserDriver & { typed: string[] } {
  const typed: string[] = [];
  const element = { ref: 1, role: 'textbox', name: 'Password', backendNodeId: 1 };
  const snapshot = (): PageSnapshot => {
    const value = typed.at(-1) ?? '';
    return {
      url,
      title: 'Club',
      text: `Page: Club — ${url}\n[1] textbox "Password" value="${value}"\ntext "You typed ${value}"`,
      elements: new Map([[1, element]]),
      tokens: 20,
    };
  };
  return {
    typed,
    navigate: async () => undefined,
    snapshot: async () => snapshot(),
    click: async () => undefined,
    type: async (_ref, text) => {
      typed.push(text);
    },
    select: async () => undefined,
    press: async () => undefined,
    scroll: async () => undefined,
    waitForText: async () => true,
    highlight: async () => undefined,
    element: (ref) => (ref === 1 ? element : undefined),
    currentUrl: async () => url,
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

const typeSecret = {
  progress: 'Nothing yet',
  thought: 'Type the password',
  action: { type: 'type', ref: 1, text: '{{secret:club}}', submit: false },
};
// A model that copies what the page shows into its answer.
const echo = {
  progress: 'p',
  thought: 't',
  action: { type: 'done', result: 'The page says hunter2-is-long' },
};

describe('runGoal with secrets', () => {
  it('types the value, and no prompt, event or result ever contains it', async () => {
    const driver = loginPage('https://club.test/login');
    const model = scriptedModel([typeSecret, echo]);
    const events: AgentEvent[] = [];
    const result = await runGoal({
      goal: 'Log in to the club with the password {{secret:club}}',
      driver,
      provider: model,
      secrets: [club, open],
      confirm: async () => true,
      onEvent: (event) => events.push(event),
    });

    expect(driver.typed).toEqual(['hunter2-is-long']);
    const seen = JSON.stringify([model.requests, events, result]);
    expect(seen).not.toContain('hunter2-is-long');
    expect(model.requests[0]!.messages[1]!.content).toContain(
      'Secrets you can type (you never see their values): {{secret:club}} (only on club.test)',
    );
    // A secret the goal does not name is not offered.
    expect(model.requests[0]!.messages[1]!.content).not.toContain('{{secret:wifi}}');
    expect(model.requests[1]!.messages[1]!.content).toContain('value="{{secret:club}}"');
    expect(result.message).toBe('The page says {{secret:club}}');
  });

  it('refuses to type a secret on another site', async () => {
    const driver = loginPage('https://evil.test/login');
    const done = { progress: 'p', thought: 't', action: { type: 'done', result: 'ok' } };
    const result = await runGoal({
      goal: 'Log in with {{secret:club}}',
      driver,
      provider: scriptedModel([typeSecret, done]),
      secrets: [club],
      confirm: async () => true,
    });
    expect(driver.typed).toEqual([]);
    expect(result.history[0]?.message).toContain('may only be typed on club.test');
  });

  it('asks before typing a secret that has no site', async () => {
    const driver = loginPage('https://router.local/');
    const asked: string[] = [];
    const typeWifi = { ...typeSecret, action: { ...typeSecret.action, text: '{{secret:wifi}}' } };
    await runGoal({
      goal: 'Connect with {{secret:wifi}}',
      driver,
      provider: scriptedModel([
        typeWifi,
        { progress: 'p', thought: 't', action: { type: 'done', result: 'ok' } },
      ]),
      secrets: [open],
      confirm: async ({ gate }) => {
        asked.push(gate.kind);
        return gate.kind !== 'secret';
      },
    });
    expect(asked).toEqual(['secret']);
    expect(driver.typed).toEqual([]);
  });
});

import type { BrowserDriver, PageSnapshot, SignInStatus } from '@autobrowse/browser';
import type { ChatRequest, LlmProvider } from '@autobrowse/inference';
import { describe, expect, it } from 'vitest';
import { goalAvoidsSignIn, RunAccounts, type AgentAccount } from './accounts';
import { runGoal, type AgentEvent } from './agent';
import { runPlan } from './run-plan';

const insta: AgentAccount = {
  id: 'a',
  label: 'Instagram',
  site: 'instagram.com',
  username: 'ada@example.com',
  password: 'hunter2-hunter2',
  loginUrl: 'https://www.instagram.com/accounts/login/',
};

describe('goalAvoidsSignIn', () => {
  it('spots goals an automatic sign-in would undo', () => {
    for (const goal of [
      'Log out of Instagram',
      'Sign up on Reddit',
      'Create an account on GitHub',
      'Déconnecte-moi d’Instagram',
      'Crée un compte sur Reddit',
      'Va sur Instagram sans te connecter',
    ])
      expect(goalAvoidsSignIn(goal), goal).toBe(true);
    for (const goal of [
      'Open Instagram and read my messages',
      'Va sur Instagram et connecte-toi',
      'Check my account balance',
    ])
      expect(goalAvoidsSignIn(goal), goal).toBe(false);
  });
});

describe('RunAccounts.find', () => {
  const accounts = new RunAccounts([insta, { ...insta, id: 'b', label: 'Work', username: 'work' }]);
  it('matches the site and its subdomains over https only', () => {
    expect(accounts.find('https://www.instagram.com/x', 'open it')?.id).toBe('a');
    for (const url of [
      'http://www.instagram.com/',
      'https://instagram.com.evil.example/',
      'https://notinstagram.com/',
      'about:blank',
      '',
    ])
      expect(accounts.find(url, 'open it'), url).toBeUndefined();
  });
});

/** A site that shows a sign-in form until the browser signs in, then echoes the password. */
function fakeSite(outcome: SignInStatus, url = 'https://www.instagram.com/') {
  let form = true;
  const typed: unknown[] = [];
  const driver = {
    currentUrl: async () => url,
    snapshot: async (): Promise<PageSnapshot> => ({
      url,
      title: 'Instagram',
      text: form ? 'Log in' : `Feed. Your password is ${insta.password}`,
      elements: new Map(),
      tokens: 1,
    }),
    hasSignInForm: async () => form,
    signIn: async (credentials: unknown) => {
      typed.push(credentials);
      if (outcome === 'signed-in') form = false;
      return { status: outcome };
    },
  } as unknown as BrowserDriver;
  return { driver, typed };
}

function fakeModel(): LlmProvider & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    id: 'fake',
    label: 'Fake',
    model: 'fake',
    prompts,
    listModels: async () => [],
    chat: async (request: ChatRequest) => {
      prompts.push(request.messages.map((m) => m.content).join('\n'));
      const content =
        request.jsonSchema?.name === 'verdict'
          ? { achieved: true, reason: 'ok' }
          : {
              progress: '',
              thought: '',
              action: { type: 'done', result: `ok ${insta.password}` },
            };
      return { content: JSON.stringify(content), durationMs: 1, model: 'fake' };
    },
  };
}

describe('runGoal with saved accounts', () => {
  const goal = 'Open Instagram';
  const confirm = async () => true;

  it('signs in before the model looks, and never shows it the credentials', async () => {
    const { driver, typed } = fakeSite('signed-in');
    const provider = fakeModel();
    const events: AgentEvent[] = [];
    const statuses: string[] = [];
    const accounts = new RunAccounts([insta], (_id, status) => statuses.push(status));
    const result = await runGoal({
      goal,
      driver,
      provider,
      accounts,
      confirm,
      onEvent: (e) => events.push(e),
    });
    expect(typed).toEqual([
      { site: insta.site, username: insta.username, password: insta.password },
    ]);
    expect(statuses).toEqual(['signed-in']);
    expect(events).toContainEqual({
      type: 'notice',
      step: 1,
      message: 'Signed in to instagram.com with the saved account "Instagram"',
    });
    const seen = JSON.stringify([provider.prompts, events, result]);
    expect(provider.prompts[0]).toContain('Feed.');
    expect(seen).not.toContain(insta.password);
    expect(seen).not.toContain(insta.username);
  });

  it('tries a refused password once in a whole plan', async () => {
    const { driver, typed } = fakeSite('rejected');
    const provider = fakeModel();
    await runPlan({
      plan: {
        goal,
        steps: [
          { instruction: 'Open it', expect: 'open' },
          { instruction: 'Read it', expect: '' },
        ],
        domains: [],
      },
      driver,
      provider,
      accounts: new RunAccounts([insta]),
      confirm,
    });
    expect(typed).toHaveLength(1);
    expect(provider.prompts.at(-1)).toContain('ask the user to sign in in the browser');
  });

  it('asks first when the account says so, and respects a refusal', async () => {
    const { driver, typed } = fakeSite('signed-in');
    const gates: string[] = [];
    await runGoal({
      goal,
      driver,
      provider: fakeModel(),
      accounts: new RunAccounts([{ ...insta, askFirst: true }]),
      confirm: async ({ gate }) => {
        gates.push(gate.kind);
        return false;
      },
    });
    expect(gates).toEqual(['sign-in']);
    expect(typed).toEqual([]);
  });

  it('does nothing on another site, nor for a goal that signs out', async () => {
    const other = fakeSite('signed-in', 'https://example.com/');
    const provider = fakeModel();
    const accounts = new RunAccounts([insta]);
    await runGoal({ goal, driver: other.driver, provider, accounts, confirm });
    expect(other.typed).toEqual([]);
    // Which accounts exist is nobody's business on other sites.
    expect(provider.prompts[0]).not.toContain('Account:');
    const out = fakeSite('signed-in');
    await runGoal({
      goal: 'Log out of Instagram',
      driver: out.driver,
      provider,
      accounts,
      confirm,
    });
    expect(out.typed).toEqual([]);
  });
});

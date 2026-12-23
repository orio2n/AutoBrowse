import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CdpDriver } from './cdp-driver';
import { isSignInLabel } from './sign-in';
import type { CdpTransport } from './types';

const PASSWORD = 'correct horse battery staple';
/** Sends the form: right credentials open /home, wrong ones show the page again with an error. */
const SEND = `onsubmit="window.sent = (window.sent || 0) + 1"`;

const PAGES: Record<string, string> = {
  '/classic': `<!doctype html><title>Club</title>
    <form role="search"><input type="search" name="q"><button>Search</button></form>
    <form action="/session" method="get" ${SEND}><input name="user" autocomplete="username">
      <input name="password" type="password"><button>Log in</button>
      <button type="button" onclick="window.other = true">Log in with Example</button></form>`,
  // Instagram-like: no <form>, a div as the button, enabled once both fields are filled in.
  '/app': `<!doctype html><title>App</title><div><div><input type="text" name="email" aria-label="Email"></div>
    <div><input type="password" name="pass"></div>
    <div role="button" aria-disabled="true" id="go" tabindex="0">Se connecter</div></div><script>
    const fields = document.querySelectorAll('input');
    for (const f of fields) f.oninput = () => setTimeout(() =>
      go.setAttribute('aria-disabled', String(![...fields].every((x) => x.value))), 50);
    go.onclick = () => setTimeout(() => {
      window.seen = [...fields].map((x) => x.value);
      document.body.innerHTML = '<h1>Feed</h1>';
    }, 300);</script>`,
  // The login first, then the password on the same page (X, Google).
  '/two-steps': `<!doctype html><title>Sign in to Club</title><main id="m">
    <input name="text" autocomplete="username"><button id="next">Next</button></main><script>
    next.onclick = () => { const user = document.querySelector('input').value; setTimeout(() => {
      m.innerHTML = '<input type="password" name="password"><button id="last">Log in</button>';
      last.onclick = () => { window.seen = [user, document.querySelector('input').value]; m.innerHTML = '<h1>Home</h1>'; };
    }, 400); };</script>`,
  '/code': `<!doctype html><title>Club</title><form onsubmit="event.preventDefault();
      this.outerHTML = '<p>Enter the code we sent you</p><input name=verificationCode autocomplete=one-time-code>'">
      <input name="user"><input type="password"><button>Sign in</button></form>`,
  '/sign-up': `<!doctype html><title>Join</title><form ${SEND}><input name="email" type="email">
      <input name="name"><input type="password"><button>Sign up</button></form>`,
  '/sign-up-short': `<!doctype html><title>Join</title><form ${SEND}><input name="email" type="email">
      <input type="password"><button>Create account</button></form>`,
  '/new-account': `<!doctype html><title>Welcome</title><form ${SEND}><input name="email" type="email">
      <input type="password" autocomplete="new-password"><button>Continue</button></form>`,
  // TikTok marks the password of its sign-in page as a new one.
  '/login-mislabelled': `<!doctype html><title>Log in | Clips</title><form ${SEND}><input name="username">
      <input type="password" autocomplete="new-password"><button>Log in</button></form>`,
  '/change': `<!doctype html><title>Change</title><form ${SEND}><input type="password" autocomplete="current-password">
      <input type="password" autocomplete="new-password"><button>Save</button></form>`,
  '/confirm': `<!doctype html><title>Delete</title><form ${SEND}><p>Type your password to delete your account</p>
      <input type="password"><button>Confirm</button></form>`,
  '/newsletter': `<!doctype html><title>News</title><form ${SEND}><input type="email" name="email"><button>Subscribe</button></form>`,
  // The page moves the focus elsewhere: the password must not land in the comment box.
  '/thief': `<!doctype html><title>Club</title><form ${SEND}><input name="user"><input type="password" id="p"><button>Sign in</button></form>
      <textarea id="c"></textarea><script>p.addEventListener('focus', () => c.focus());</script>`,
};

let server: Server;
let baseUrl = '';
let browser: Browser | undefined;
let page: Page;
let driver: CdpDriver;

function toTransport(cdp: CDPSession): CdpTransport {
  const untyped = cdp as unknown as {
    send(method: string, params?: object): Promise<unknown>;
    on(event: string, listener: (params: unknown) => void): void;
    off(event: string, listener: (params: unknown) => void): void;
  };
  return {
    send: <T>(method: string, params?: Record<string, unknown>) =>
      untyped.send(method, params) as Promise<T>,
    on: (event, listener) => untyped.on(event, listener),
    off: (event, listener) => untyped.off(event, listener),
  };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (url.pathname === '/session') {
      const ok =
        url.searchParams.get('user') === 'ada' && url.searchParams.get('password') === PASSWORD;
      res.end(ok ? '<!doctype html><title>Home</title><h1>Welcome</h1>' : PAGES['/classic']);
      return;
    }
    res.end(PAGES[url.pathname] ?? '<!doctype html><title>Elsewhere</title>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    browser = undefined;
    return;
  }
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  driver = new CdpDriver(toTransport(await page.context().newCDPSession(page)));
});

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
});

const account = { site: '127.0.0.1', username: 'ada', password: PASSWORD };
const values = () =>
  page.evaluate<string[]>('[...document.querySelectorAll("input,textarea")].map((e) => e.value)');

describe('isSignInLabel', () => {
  it('knows sign-in buttons, not the others', () => {
    for (const label of [
      'Log in',
      'Se connecter',
      'Connexion',
      'Next',
      'Anmelden',
      'Iniciar sesión',
    ])
      expect(isSignInLabel(label), label).toBe(true);
    for (const label of ['Log in with Facebook', 'Sign up', 'Forgot password?', 'Delete'])
      expect(isSignInLabel(label), label).toBe(false);
  });
});

describe('CdpDriver.signIn', () => {
  it('fills in and sends a classic form', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/classic`);
    expect(await driver.hasSignInForm()).toBe(true);
    expect(await driver.signIn(account)).toEqual({ status: 'signed-in' });
    expect(await page.title()).toBe('Home');
  });

  it('leaves sign-up, change-password, confirmation and newsletter forms alone', async (ctx) => {
    if (!browser) ctx.skip();
    for (const path of [
      '/sign-up',
      '/sign-up-short',
      '/new-account',
      '/change',
      '/confirm',
      '/newsletter',
    ]) {
      await driver.navigate(`${baseUrl}${path}`);
      expect(await driver.hasSignInForm(), path).toBe(false);
      expect(await driver.signIn(account), path).toBeNull();
      expect((await values()).join(''), path).toBe('');
    }
  });

  it('types nothing on another site', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/classic`);
    for (const site of ['instagram.com', '27.0.0.1', 'evil-127.0.0.1'])
      expect(await driver.signIn({ ...account, site })).toEqual({ status: 'incomplete' });
    expect((await values()).join('')).toBe('');
  });

  it('never types the password into another field', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/thief`);
    expect(await driver.signIn(account)).toEqual({ status: 'incomplete' });
    expect(await values()).toEqual(['ada', '', '']);
  });
});

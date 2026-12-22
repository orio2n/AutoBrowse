import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type CDPSession } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CdpDriver, normalizeUrl } from './cdp-driver';
import type { CdpTransport } from './types';

/**
 * Integration tests against a real Chrome (the one installed on the machine, headless).
 * Skipped when no Chrome is found, so unit tests still run anywhere.
 */

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>Home</title>
    <h1>Test shop</h1>
    <form action="/results" method="get" role="search">
      <input type="search" name="q" aria-label="Search products">
      <button type="submit">Search</button>
    </form>
    <a href="/about">About us</a>
    <label>Country <select id="country" onchange="document.getElementById('picked').textContent = 'Picked ' + this.value">
      <option value="">Choose</option><option value="fr">France</option><option value="de">Germany</option>
    </select></label>
    <p id="picked"></p>
    <label><input type="checkbox" id="news"> Newsletter</label>
    <button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<p>Loaded later</p>'), 300)">Load more</button>`,
  '/about': `<!doctype html><title>About</title><h1>About us</h1><p>We sell things.</p>`,
};

let server: Server;
let baseUrl = '';
let browser: Browser | undefined;
let session: CDPSession;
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
    if (url.pathname === '/results') {
      res.setHeader('content-type', 'text/html');
      res.end(
        `<!doctype html><title>Results</title><p>You searched for ${url.searchParams.get('q')}</p>`,
      );
      return;
    }
    const page = PAGES[url.pathname];
    res.statusCode = page ? 200 : 404;
    res.setHeader('content-type', 'text/html');
    res.end(page ?? 'Not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    browser = undefined;
    return;
  }
  const page = await browser.newPage();
  session = await page.context().newCDPSession(page);
  driver = new CdpDriver(toTransport(session));
});

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
});

describe('normalizeUrl', () => {
  it('adds https:// only when no scheme is given', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com');
    expect(normalizeUrl('http://localhost:3000')).toBe('http://localhost:3000');
    expect(normalizeUrl('about:blank')).toBe('about:blank');
  });
});

describe('CdpDriver with a real Chrome', () => {
  const ref = async (role: string, name: string) => {
    const snapshot = await driver.snapshot();
    const found = [...snapshot.elements.values()].find((e) => e.role === role && e.name === name);
    if (!found) throw new Error(`No ${role} "${name}" in:\n${snapshot.text}`);
    return found.ref;
  };

  it('navigates and describes the page', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    const snapshot = await driver.snapshot();
    expect(snapshot.title).toBe('Home');
    expect(snapshot.text).toContain('heading 1 "Test shop"');
    expect(snapshot.text).toMatch(/\[\d+\] searchbox "Search products" value=""/);
    expect(snapshot.text).toMatch(/\[\d+\] link "About us"/);
  });

  it('types into a field and submits the form', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.type(await ref('searchbox', 'Search products'), 'cats', { submit: true });
    expect(await driver.currentUrl()).toBe(`${baseUrl}/results?q=cats`);
    expect((await driver.snapshot()).text).toContain('You searched for cats');
  });

  it('replaces the previous value when typing again', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    const box = await ref('searchbox', 'Search products');
    await driver.type(box, 'dogs');
    await driver.type(box, 'birds');
    expect((await driver.snapshot()).text).toContain('value="birds"');
  });

  it('clicks a link and waits for the new page', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.click(await ref('link', 'About us'));
    expect(await driver.currentUrl()).toBe(`${baseUrl}/about`);
  });

  it('chooses an option in a native drop-down list', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.select(await ref('combobox', 'Country'), 'Germany');
    expect((await driver.snapshot()).text).toContain('Picked de');
  });

  it('accepts the option itself, for select and for click', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.select(await ref('option', 'France'), 'France');
    expect((await driver.snapshot()).text).toContain('Picked fr');
    await driver.click(await ref('option', 'Germany'));
    expect((await driver.snapshot()).text).toContain('Picked de');
  });

  it('ticks a checkbox by clicking it', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.click(await ref('checkbox', 'Newsletter'));
    expect((await driver.snapshot()).text).toMatch(/checkbox "Newsletter" \(checked/);
  });

  it('waits for text that appears later', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.click(await ref('button', 'Load more'));
    expect(await driver.waitForText('Loaded later', 3000)).toBe(true);
    expect(await driver.waitForText('Never there', 300)).toBe(false);
  });

  it('highlights an element and explains unknown refs', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/`);
    await driver.highlight(await ref('link', 'About us'));
    await driver.highlight(null);
    await expect(driver.click(999)).rejects.toThrow(/no element \[999\]/);
  });
});

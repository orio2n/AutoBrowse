import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CdpDriver } from './cdp-driver';
import { isRejectLabel } from './consent';
import type { CdpTransport } from './types';

describe('isRejectLabel', () => {
  it('recognizes refuse buttons in the six languages', () => {
    for (const label of [
      'Reject All',
      'Decline optional cookies',
      'Only allow essential cookies',
      'Necessary cookies only',
      'Continue without accepting',
      'Tout refuser',
      'Refuser les cookies optionnels',
      'Continuer sans accepter →',
      'Uniquement les essentiels',
      'Rechazar todo',
      'Alle ablehnen',
      'Nur notwendige Cookies',
      'Rifiuta tutto',
      'Rejeitar todos',
    ]) {
      expect(isRejectLabel(label), label).toBe(true);
    }
  });

  it('leaves other buttons alone', () => {
    for (const label of [
      'Accept all',
      'Autoriser tous les cookies',
      'Tout accepter',
      'Paramétrer',
      'Manage options',
      'En savoir plus',
      'Si vous n’autorisez pas ces cookies',
      'Comment refuser les cookies sur votre navigateur et les autres appareils',
      'Decline the invitation from Ada',
      '',
    ]) {
      expect(isRejectLabel(label), label).toBe(false);
    }
  });
});

/** Consent prompts as consent platforms and big sites build them, served from a local server. */
const PAGES: Record<string, string> = {
  // A modal like Instagram's: the button is disabled while the choice is saved, then closes.
  '/modal': `<!doctype html><title>Modal</title><main><input aria-label="User name"></main>
    <div role="dialog" aria-modal="true" id="consent-box" style="position:fixed;inset:40px;background:#fff">
      <h2>Autoriser l’utilisation des cookies sur ce navigateur ?</h2>
      <p>Nous utilisons des cookies pour améliorer votre expérience.</p>
      <button onclick="window.choice='accepted'; document.getElementById('consent-box').remove()">Autoriser tous les cookies</button>
      <button onclick="window.choice='refused'; this.disabled = true; setTimeout(() => document.getElementById('consent-box').remove(), 300)">Refuser les cookies optionnels</button>
    </div>`,
  // OneTrust's markup: found by its id whatever the wording.
  '/onetrust': `<!doctype html><title>OneTrust</title>
    <div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;background:#eee">
      <p>We use cookies to personalise content.</p>
      <button id="onetrust-accept-btn-handler" onclick="window.choice='accepted'">I'm fine with that</button>
      <button id="onetrust-reject-all-handler" onclick="window.choice='refused'; this.parentNode.remove()">No thanks</button>
    </div>`,
  // A banner inside a shadow root, like Usercentrics.
  '/shadow': `<!doctype html><title>Shadow</title><div id="host"></div><script>
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<div class="banner" style="position:fixed;bottom:0;background:#eee"><p>Wir verwenden Cookies.</p>' +
      '<button id="ok">Alle akzeptieren</button><button id="no">Alle ablehnen</button></div>';
    root.getElementById('ok').onclick = () => { window.choice = 'accepted'; };
    root.getElementById('no').onclick = () => { window.choice = 'refused'; root.innerHTML = ''; };
  </script>`,
  // Accept and settings only: nothing to press, the model will deal with it.
  '/accept-only': `<!doctype html><title>Accept only</title>
    <div class="cookie-banner" style="position:fixed;bottom:0;background:#eee">
      <p>This site uses cookies.</p>
      <button onclick="window.choice='accepted'">Accept all</button>
      <button onclick="window.choice='settings'">Cookie settings</button>
    </div>`,
  // A dialog that is not about cookies: its "Decline" must not be pressed.
  '/invite': `<!doctype html><title>Invite</title>
    <div role="dialog" aria-modal="true"><p>Ada invited you to join the team.</p>
      <button onclick="window.choice='declined'">Decline</button><button>Join</button></div>`,
  // A refuse link that leads to another page.
  '/policy-link': `<!doctype html><title>Policy link</title>
    <div class="cookie-banner" style="position:fixed;bottom:0;background:#eee"><p>Cookies help us.</p>
      <a href="/elsewhere">Refuser</a><button>Accepter</button></div>`,
  // A banner in a frame of the same site.
  '/frame': `<!doctype html><title>Frame</title><iframe style="position:fixed;bottom:0;width:100%;height:120px" srcdoc="
    <p>Nous utilisons des cookies et traceurs.</p>
    <button onclick=&quot;top.choice='refused'; this.remove()&quot;>Tout refuser</button>"></iframe>`,
  // A link under the backdrop of a modal: a click would land on the backdrop.
  '/covered': `<!doctype html><title>Covered</title><a href="/elsewhere">Read the article</a>
    <div style="position:fixed;inset:0;background:rgba(0,0,0,.5)">
      <div role="dialog" aria-modal="true" aria-labelledby="t" style="background:#fff;margin:100px;padding:20px">
        <h2 id="t">Your privacy choices</h2><button>Accept all</button></div></div>`,
  // A styled checkbox: the click lands on the drawn box inside the label, which is fine.
  '/styled-checkbox': `<!doctype html><title>Styled</title>
    <label style="position:relative;display:inline-block;padding:4px">
      <input type="checkbox" style="position:absolute;left:4px;top:4px;width:20px;height:20px;margin:0;opacity:0">
      <span style="position:relative;display:inline-block;width:20px;height:20px;background:#ccc;pointer-events:auto"></span>
      Newsletter</label>`,
  // A banner that a consent script adds after the page has loaded.
  '/late': `<!doctype html><title>Late</title><p>Article</p><script>
    setTimeout(() => {
      document.body.insertAdjacentHTML('beforeend', '<div id="cmp" style="position:fixed;bottom:0;background:#eee">' +
        '<p>Votre consentement</p><button onclick="window.choice=\\'refused\\'; cmp.remove()">Continuer sans accepter</button></div>');
    }, 400);
  </script>`,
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
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGES[req.url ?? ''] ?? '<!doctype html><title>Elsewhere</title>');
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

const choice = () => page.evaluate<string | undefined>('window.choice');

describe('CdpDriver.refuseCookies', () => {
  it('refuses a modal prompt and waits for it to close', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/modal`);
    expect(await driver.refuseCookies()).toEqual({
      label: 'Refuser les cookies optionnels',
      how: 'label',
    });
    expect(await choice()).toBe('refused');
    expect((await driver.snapshot()).text).not.toContain('cookies');
  });

  it('uses the refuse button of a known consent platform', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/onetrust`);
    expect(await driver.refuseCookies()).toEqual({ label: 'No thanks', how: 'known' });
    expect(await choice()).toBe('refused');
  });

  it('finds banners in shadow roots and same-site frames', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/shadow`);
    expect((await driver.refuseCookies())?.label).toBe('Alle ablehnen');
    expect(await choice()).toBe('refused');

    await driver.navigate(`${baseUrl}/frame`);
    expect((await driver.refuseCookies())?.label).toBe('Tout refuser');
    expect(await choice()).toBe('refused');
  });

  it('waits for a banner that appears after the page', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/late`);
    expect((await driver.refuseCookies({ waitMs: 1500 }))?.label).toBe('Continuer sans accepter');
    expect(await choice()).toBe('refused');
  });

  it('presses nothing when there is no refuse button, or the dialog is not about cookies', async (ctx) => {
    if (!browser) ctx.skip();
    for (const path of ['/accept-only', '/invite', '/policy-link']) {
      await driver.navigate(`${baseUrl}${path}`);
      expect(await driver.refuseCookies(), path).toBeNull();
      expect(await choice(), path).toBeUndefined();
      expect(page.url(), path).toBe(`${baseUrl}${path}`);
    }
  });
});

describe('CdpDriver.click on covered elements', () => {
  const refOf = async (name: string) => {
    const snapshot = await driver.snapshot();
    const element = [...snapshot.elements.values()].find((e) => e.name.includes(name));
    if (!element) throw new Error(`no element "${name}" in\n${snapshot.text}`);
    return element.ref;
  };

  it('does not click through a dialog, and says what covers the element', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/covered`);
    await expect(driver.click(await refOf('Read the article'))).rejects.toThrow(
      'is covered by a dialog ("Your privacy choices")',
    );
    expect(page.url()).toBe(`${baseUrl}/covered`);
  });

  it('still clicks a styled checkbox through its label', async (ctx) => {
    if (!browser) ctx.skip();
    await driver.navigate(`${baseUrl}/styled-checkbox`);
    await driver.click(await refOf('Newsletter'));
    expect(await page.isChecked('input[type=checkbox]')).toBe(true);
  });
});

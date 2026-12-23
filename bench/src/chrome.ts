import { CdpDriver, type CdpTransport } from '@autobrowse/browser';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';

/** Adapt a Playwright CDP session to the driver's transport. */
export function playwrightTransport(session: CDPSession): CdpTransport {
  const untyped = session as unknown as {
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

/**
 * Launch the Chrome installed on this machine (headless by default), or return null if absent.
 * `localOnly` makes every host but this machine unknown: a model that guesses an address during
 * the bench must not reach a real website, where its gates would be approved automatically.
 */
export async function launchChrome(
  options: { headless?: boolean; localOnly?: boolean } = {},
): Promise<Browser | null> {
  try {
    return await chromium.launch({
      channel: 'chrome',
      headless: options.headless ?? true,
      ...(options.localOnly
        ? { args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] }
        : {}),
    });
  } catch {
    return null;
  }
}

export interface DrivenPage {
  page: Page;
  driver: CdpDriver;
  close(): Promise<void>;
}

/** A fresh, isolated page with a CdpDriver attached: one per bench task. */
export async function openDrivenPage(browser: Browser): Promise<DrivenPage> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  const driver = new CdpDriver(playwrightTransport(session));
  await driver.init();
  return { page, driver, close: () => context.close() };
}

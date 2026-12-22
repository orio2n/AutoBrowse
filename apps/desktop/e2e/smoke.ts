/**
 * End-to-end smoke test: launches the built app, opens a local page in the embedded browser,
 * drives it from the command console, and checks that a gated action asks for confirmation.
 *
 * Run with: npm run e2e -w @autobrowse/desktop   (after npm run build)
 * Set SMOKE_SCREENSHOTS=<dir> to save screenshots of the UI and the embedded page.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = createRequire(import.meta.url)('electron') as string;

const PAGE = `<!doctype html><title>Test shop</title>
<h1>Test shop</h1>
<form action="/results" role="search"><input type="search" name="q" aria-label="Search products"><button>Search</button></form>
<button onclick="document.body.insertAdjacentHTML('beforeend','<p>Account deleted</p>')">Delete account</button>`;

/** The decision a fake OpenAI-compatible server always returns: the goal is done. */
const FAKE_DECISION = JSON.stringify({
  progress: 'Nothing yet',
  thought: 'Nothing to do',
  action: { type: 'done', result: 'Answer from the fake server' },
});

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  // A tiny OpenAI-compatible server, to add a custom provider and run a goal with it.
  if (url.pathname === '/v1/models') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
    return;
  }
  if (url.pathname === '/v1/chat/completions') {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        model: 'fake-model',
        choices: [{ message: { content: FAKE_DECISION } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    );
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(
    url.pathname === '/results'
      ? `<!doctype html><title>Results</title><p>You searched for ${url.searchParams.get('q')}</p>`
      : PAGE,
  );
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// Launch Electron ourselves with a DevTools port and connect over CDP: Playwright's own
// Electron launcher hangs with this app (ESM main process, BaseWindow + WebContentsView).
// A data folder of its own: the test never touches the developer's sessions, secrets or keys.
const dataDir = process.env.AUTOBROWSE_DATA_DIR ?? mkdtempSync(join(tmpdir(), 'autobrowse-smoke-'));
const child = spawn(electronPath, [appDir, '--remote-debugging-port=0'], {
  stdio: ['ignore', 'ignore', 'pipe'],
  env: { ...process.env, AUTOBROWSE_DATA_DIR: dataDir },
});
const wsEndpoint = await new Promise<string>((done, reject) => {
  let stderr = '';
  const timer = setTimeout(() => reject(new Error(`Electron did not start:\n${stderr}`)), 30_000);
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
    const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
    if (match?.[1]) {
      clearTimeout(timer);
      done(match[1]);
    }
  });
  child.on('exit', (code) => reject(new Error(`Electron exited with code ${code}:\n${stderr}`)));
});
const browser = await chromium.connectOverCDP(wsEndpoint);
const allPages = () => browser.contexts().flatMap((c) => c.pages());

try {
  const findUi = async (): Promise<Page> => {
    for (let i = 0; i < 50; i++) {
      const page = allPages().find((p) => p.url().endsWith('/renderer/index.html'));
      if (page) return page;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(
      `UI page not found among: ${allPages()
        .map((p) => p.url())
        .join(', ')}`,
    );
  };
  const ui = await findUi();
  await ui.waitForSelector('nav.nav');
  const section = (name: string) =>
    ui.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name });
  // The Models section shows the detected hardware and the catalog.
  await section('Models').click();
  await ui.getByText('Recommended for your PC').waitFor({ timeout: 30_000 });
  console.log('✓ models section lists the catalog with a recommendation');
  // The optional mouse model has its own section, whatever is installed.
  await ui.getByText('Mouse model (optional)').waitFor({ timeout: 10_000 });
  await ui.getByText('Dexter-1 0.8B').waitFor({ timeout: 10_000 });
  console.log('✓ models section shows the Dexter mouse model');
  if (process.env.SMOKE_SCREENSHOTS) {
    await ui.screenshot({ path: join(process.env.SMOKE_SCREENSHOTS, 'models.png') });
  }

  // Sessions start empty; automations can be created, renamed and deleted.
  await section('Sessions').click();
  await ui.getByText('No sessions yet').waitFor();
  await section('Automations').click();
  await ui.getByRole('button', { name: 'New automation' }).click();
  await ui.getByPlaceholder('e.g. Lyon population').fill('Shop search');
  await ui.getByPlaceholder(/What is the population/).fill('Search the shop for cats');
  await ui.getByPlaceholder('e.g. fr.wikipedia.org').fill(`${base}/`);
  await ui.getByRole('button', { name: 'Save' }).click();
  await ui.getByText('Shop search').waitFor();
  await ui.getByRole('button', { name: 'Edit' }).click();
  await ui.getByPlaceholder('e.g. Lyon population').fill('Cat search');
  await ui.getByRole('button', { name: 'Save' }).click();
  await ui.getByText('Cat search').waitFor();
  ui.once('dialog', (dialog) => void dialog.accept());
  await ui.getByRole('button', { name: 'Delete' }).click();
  await ui.getByText('No automations yet').waitFor();
  console.log('✓ automations created, renamed and deleted; sessions start empty');

  // A secret is stored by name and site; its value never comes back to the UI.
  await section('Settings').click();
  await ui.getByRole('button', { name: '+ Add a secret' }).click();
  await ui.getByPlaceholder('instagram', { exact: true }).fill('club');
  await ui.getByPlaceholder(/instagram\.com/).fill('https://www.club.example/login');
  await ui.getByLabel('Value').fill('smoke-secret-value');
  await ui.getByRole('button', { name: 'Save' }).click();
  await ui.getByText('{{secret:club}}').waitFor();
  await ui.getByText('club.example', { exact: true }).waitFor();
  assert.ok(!(await ui.content()).includes('smoke-secret-value'), 'the secret value is shown');
  console.log('✓ secret stored by name and site, value not shown');

  // Any OpenAI-compatible server can be added and used for goals.
  await section('Models').click();
  await ui.getByRole('button', { name: '+ Add' }).click();
  await ui.getByRole('combobox', { name: 'Provider' }).selectOption('custom');
  await ui.getByPlaceholder('http://localhost:8000/v1').fill(`${base}/v1`);
  await ui.getByPlaceholder('My server').fill('Fake server');
  await ui.locator('.provider-form').getByRole('button', { name: 'Add' }).click();
  await ui.getByLabel('Model at Fake server').waitFor();
  await ui.waitForFunction(
    () =>
      (document.querySelector('[aria-label="Model at Fake server"]') as HTMLInputElement | null)
        ?.value === 'fake-model',
  );
  await ui.locator('.cloud .model').getByRole('button', { name: 'Use' }).click();
  await ui.locator('.cloud').getByText('✓ In use').waitFor();
  await section('Browser').click();
  await ui.getByRole('tab', { name: 'Agent' }).click();
  await ui.locator('#goal').fill('Say hello');
  await ui.getByRole('button', { name: 'Run' }).click();
  await ui.getByText('Answer from the fake server').first().waitFor({ timeout: 30_000 });
  await ui.getByText(/tokens, all on this PC/).waitFor();
  console.log('✓ custom OpenAI-compatible server added, used and run');

  // Manual commands and the snapshot live in the Browser section's Console tab.
  await section('Browser').click();
  await ui.getByRole('tab', { name: 'Console' }).click();
  const snapshotText = () => ui.locator('.snapshot pre').innerText();
  const refOf = async (pattern: RegExp) => {
    const match = pattern.exec(await snapshotText());
    assert.ok(match?.[1], `pattern ${pattern} not found in snapshot:\n${await snapshotText()}`);
    return match[1];
  };
  const command = async (text: string) => {
    await ui.getByLabel('Command').fill(text);
    await ui.getByLabel('Command').press('Enter');
  };

  // 1. Open a page from the address bar; the snapshot shows it.
  await ui.getByLabel('Address').fill(`${base}/`);
  await ui.getByLabel('Address').press('Enter');
  await ui.waitForFunction(() =>
    document.querySelector('.snapshot pre')?.textContent?.includes('Test shop'),
  );
  console.log('✓ page opened and snapshot shown');

  // 2. A search is not gated: it runs straight away.
  await command(`submit ${await refOf(/\[(\d+)\] searchbox "Search products"/)} cats`);
  await ui.waitForFunction(() =>
    document.querySelector('.snapshot pre')?.textContent?.includes('You searched for cats'),
  );
  console.log('✓ typed and submitted a search');

  // 3. A "Delete account" click is gated: nothing happens until the user allows it.
  await ui.getByLabel('Back').click();
  await ui.waitForFunction(() =>
    document.querySelector('.snapshot pre')?.textContent?.includes('Delete account'),
  );
  await command(`click ${await refOf(/\[(\d+)\] button "Delete account"/)}`);
  await ui.getByRole('alertdialog').waitFor();
  assert.ok(
    !(await snapshotText()).includes('Account deleted'),
    'gated action ran without confirmation',
  );
  console.log('✓ irreversible-looking click asked for confirmation');
  if (process.env.SMOKE_SCREENSHOTS) {
    await ui.screenshot({ path: join(process.env.SMOKE_SCREENSHOTS, 'ui-confirm.png') });
  }
  await ui.getByRole('button', { name: 'Allow once' }).click();
  await ui.waitForFunction(() =>
    document.querySelector('.snapshot pre')?.textContent?.includes('Account deleted'),
  );
  console.log('✓ allowed once, then it ran');

  if (process.env.SMOKE_SCREENSHOTS) {
    await ui.screenshot({ path: join(process.env.SMOKE_SCREENSHOTS, 'ui.png') });
    const page = allPages().find((p) => p.url().startsWith(base));
    await page?.screenshot({ path: join(process.env.SMOKE_SCREENSHOTS, 'page.png') });
  }
  console.log('Smoke test passed');
} catch (error) {
  // Show what the UI looked like when it failed.
  const ui = allPages().find((p) => p.url().endsWith('/renderer/index.html'));
  if (ui) {
    console.error(
      '--- log ---\n' +
        (await ui
          .locator('.log')
          .innerText()
          .catch(() => '?')),
    );
    console.error(
      '--- snapshot ---\n' +
        (await ui
          .locator('.snapshot pre')
          .innerText()
          .catch(() => '?')),
    );
    if (process.env.SMOKE_SCREENSHOTS) {
      await ui.screenshot({ path: join(process.env.SMOKE_SCREENSHOTS, 'ui-failure.png') });
    }
  }
  console.error(
    '--- pages ---\n' +
      allPages()
        .map((p) => p.url())
        .join('\n'),
  );
  throw error;
} finally {
  await browser.close().catch(() => undefined);
  child.kill();
  server.close();
  if (!process.env.AUTOBROWSE_DATA_DIR) {
    // Electron may still hold files for a moment after the kill.
    await new Promise((r) => setTimeout(r, 500));
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

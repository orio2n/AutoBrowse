/**
 * README screenshots of the real app: runs a goal on Wikipedia with the active model, shows a
 * safety confirmation on a local fixture page, and captures the Models tab.
 *
 * Run with: npm run build -w @autobrowse/desktop && npm run screenshots -w @autobrowse/desktop
 * Needs a model chosen in the app (it uses the normal data folder) and an internet connection.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { serveSites } from '../../../bench/src/server';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(appDir, '../../docs/assets');
const electronPath = createRequire(import.meta.url)('electron') as string;

const sites = await serveSites();
const child = spawn(electronPath, [appDir, '--remote-debugging-port=0'], {
  stdio: ['ignore', 'ignore', 'pipe'],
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
});
const browser = await chromium.connectOverCDP(wsEndpoint);
const pages = () => browser.contexts().flatMap((c) => c.pages());

async function find(predicate: (page: Page) => boolean): Promise<Page> {
  for (let i = 0; i < 100; i++) {
    const page = pages().find(predicate);
    if (page) return page;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('page not found');
}

/** Screenshot of the window: the UI with the embedded page pasted over its viewport area. */
async function shot(ui: Page, web: Page, name: string): Promise<void> {
  const box = await ui.locator('.viewport').boundingBox();
  const page = (await web.screenshot()).toString('base64');
  await ui.evaluate(
    ({ box, page }) => {
      const img = document.createElement('img');
      img.id = '__shot';
      img.src = `data:image/png;base64,${page}`;
      Object.assign(img.style, {
        position: 'fixed',
        left: `${box!.x}px`,
        top: `${box!.y}px`,
        width: `${box!.width}px`,
        height: `${box!.height}px`,
        zIndex: '9999',
      });
      document.body.appendChild(img);
      return new Promise((r) => (img.onload = r));
    },
    { box, page },
  );
  await ui.screenshot({ path: join(outDir, name) });
  await ui.evaluate(() => document.getElementById('__shot')?.remove());
  console.log(`saved docs/assets/${name}`);
}

const section = (ui: Page, name: string) =>
  ui.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name });

async function runGoal(ui: Page, goal: string): Promise<void> {
  await section(ui, 'Browser').click();
  await ui.getByRole('tab', { name: 'Agent' }).click();
  if (!(await ui.locator('#goal').isVisible())) {
    await ui.getByRole('button', { name: 'Let the agent improvise' }).click();
  }
  await ui.locator('#goal').fill(goal);
  await ui.getByRole('button', { name: 'Run' }).click();
}

try {
  const ui = await find((p) => p.url().endsWith('/renderer/index.html'));
  const web = await find((p) => !p.url().endsWith('/renderer/index.html'));
  await ui.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  await ui.locator('.model-chip.ready').waitFor({ timeout: 180_000 });

  // 1. A goal on a real site, start to finish.
  await runGoal(ui, "Open Wikipedia's article about Lyon and click the first picture");
  await ui.locator('.entry.end').first().waitFor({ timeout: 180_000 });
  await new Promise((r) => setTimeout(r, 1500));
  await shot(ui, web, 'screenshot-agent.png');

  // 2. A risky-looking action waits for the user.
  await ui.getByRole('button', { name: 'Clear' }).click();
  await ui.locator('#address').fill(`${sites.url}/register/`);
  await ui.locator('#address').press('Enter');
  await runGoal(
    ui,
    'Create a Bench Club account for Ada Lovelace (ada@example.com, United Kingdom).',
  );
  await ui.locator('.entry.confirm').first().waitFor({ timeout: 180_000 });
  await shot(ui, web, 'screenshot-confirm.png');
  await ui.getByRole('button', { name: 'Refuse' }).first().click();
  await ui
    .getByRole('button', { name: 'Stop' })
    .click()
    .catch(() => undefined);
  await ui.locator('.entry.end').first().waitFor({ timeout: 60_000 });

  // 3. The model marketplace.
  await ui.locator('#address').fill('https://en.wikipedia.org/wiki/Lyon');
  await ui.locator('#address').press('Enter');
  await web.waitForLoadState('load').catch(() => undefined);
  await section(ui, 'Models').click();
  await ui.getByText('Mouse model (optional)').waitFor();
  await ui.screenshot({ path: join(outDir, 'screenshot-models.png') });
  console.log('saved docs/assets/screenshot-models.png');

  // 4. An automation written by hand, run once; one saved from a session.
  await section(ui, 'Automations').click();
  await ui.getByRole('button', { name: 'New automation' }).click();
  await ui.getByPlaceholder('e.g. Lyon population').fill('Lyon population');
  await ui
    .getByPlaceholder(/What is the population/)
    .fill('Quelle est la population de Lyon selon Wikipédia ?');
  await ui.getByPlaceholder('e.g. fr.wikipedia.org').fill('fr.wikipedia.org');
  await ui.getByRole('button', { name: 'Save' }).click();
  await ui.locator('.automation').getByRole('button', { name: 'Run' }).first().click();
  await ui.locator('.entry.end').nth(1).waitFor({ timeout: 180_000 });
  await section(ui, 'Sessions').click();
  await ui.locator('.list-item', { hasText: 'first picture' }).click();
  await ui.getByRole('button', { name: 'Save as automation' }).click();
  await ui.getByText('Saved as').waitFor();
  await ui.locator('.list-item', { hasText: 'population' }).click();
  await ui.getByRole('button', { name: 'Run again' }).waitFor();
  await new Promise((r) => setTimeout(r, 500));
  await ui.screenshot({ path: join(outDir, 'screenshot-sessions.png') });
  console.log('saved docs/assets/screenshot-sessions.png');
  await section(ui, 'Automations').click();
  await new Promise((r) => setTimeout(r, 500));
  await ui.screenshot({ path: join(outDir, 'screenshot-automations.png') });
  console.log('saved docs/assets/screenshot-automations.png');
} finally {
  await browser.close().catch(() => undefined);
  child.kill();
  await sites.close();
}

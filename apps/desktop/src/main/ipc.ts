import {
  action as actionSchema,
  describeAction,
  executeAction,
  gateFor,
  isBrowserAction,
} from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import { detectLocalServers } from '@autobrowse/inference';
import { errorMessage } from '@autobrowse/shared';
import { ipcMain, type WebContents } from 'electron';
import {
  IPC,
  type ActResult,
  type ModelServerView,
  type Rect,
  type SnapshotView,
} from '../shared/ipc';
import type { AutomationBrowser } from './automation-browser';

const HANDLED_CHANNELS = [
  IPC.navigate,
  IPC.goBack,
  IPC.goForward,
  IPC.reload,
  IPC.snapshot,
  IPC.act,
  IPC.detectModelServers,
];

/** How long the target stays highlighted before the action runs, so the user can see it. */
const HIGHLIGHT_MS = 350;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isRect(value: unknown): value is Rect {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every(
    (k) => typeof r[k] === 'number' && Number.isFinite(r[k]),
  );
}

/** Wire the UI to the automation browser. Call once per window. */
export function registerIpc(ui: WebContents, browser: AutomationBrowser): void {
  for (const channel of HANDLED_CHANNELS) ipcMain.removeHandler(channel);
  ipcMain.removeAllListeners(IPC.setBounds);

  const { driver } = browser;

  // Only accept messages from our own UI, never from pages loaded in the automation view.
  const fromUi = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    event.sender.id === ui.id;

  ipcMain.handle(IPC.navigate, async (event, url: unknown) => {
    if (!fromUi(event) || typeof url !== 'string') return;
    await driver.navigate(normalizeUrl(url));
  });

  ipcMain.handle(IPC.goBack, (event) => {
    if (fromUi(event)) browser.contents.navigationHistory.goBack();
  });
  ipcMain.handle(IPC.goForward, (event) => {
    if (fromUi(event)) browser.contents.navigationHistory.goForward();
  });
  ipcMain.handle(IPC.reload, (event) => {
    if (fromUi(event)) browser.contents.reload();
  });

  ipcMain.handle(IPC.snapshot, async (event): Promise<SnapshotView | undefined> => {
    if (!fromUi(event)) return undefined;
    const snapshot = await driver.snapshot();
    return {
      url: snapshot.url,
      title: snapshot.title,
      text: snapshot.text,
      tokens: snapshot.tokens,
      elementCount: snapshot.elements.size,
    };
  });

  ipcMain.handle(
    IPC.act,
    async (event, raw: unknown, options?: { confirmed?: boolean }): Promise<ActResult> => {
      if (!fromUi(event)) return { status: 'done', ok: false, message: 'Refused' };
      const parsed = actionSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          status: 'done',
          ok: false,
          message: `Invalid action: ${parsed.error.issues[0]?.message}`,
        };
      }
      const action = parsed.data;
      if (!isBrowserAction(action)) {
        return {
          status: 'done',
          ok: false,
          message: `"${action.type}" is handled by the agent (milestone M1)`,
        };
      }

      const ref = 'ref' in action ? action.ref : undefined;
      const target = ref === undefined ? undefined : driver.element(ref);
      if (ref !== undefined && !target) {
        return {
          status: 'done',
          ok: false,
          message: `No element [${ref}]. Look at the page again.`,
        };
      }

      const gate = gateFor(action, target ? { target } : {});
      try {
        if (target) await driver.highlight(target.ref);
        if (gate && !options?.confirmed) {
          return { status: 'needs-confirmation', gate, description: describeAction(action) };
        }
        if (target) await sleep(HIGHLIGHT_MS);
      } catch (error) {
        console.warn(`[automation] highlight failed: ${errorMessage(error)}`);
      }

      const outcome = await executeAction(driver, action);
      await driver.highlight(null).catch(() => undefined);
      return { status: 'done', ...outcome };
    },
  );

  ipcMain.on(IPC.setBounds, (event, rect: unknown) => {
    if (!fromUi(event) || !isRect(rect)) return;
    browser.view.setBounds({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(0, Math.round(rect.width)),
      height: Math.max(0, Math.round(rect.height)),
    });
  });

  ipcMain.handle(IPC.detectModelServers, async (event): Promise<ModelServerView[]> => {
    if (!fromUi(event)) return [];
    const servers = await detectLocalServers();
    return servers.map((s) => ({ ...s, models: s.models.map((m) => m.id) }));
  });

  browser.onStateChange((state) => {
    if (!ui.isDestroyed()) ui.send(IPC.browserState, state);
  });
}

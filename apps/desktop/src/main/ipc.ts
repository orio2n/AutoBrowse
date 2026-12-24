import {
  action as actionSchema,
  describeAction,
  executeAction,
  gateFor,
  isBrowserAction,
  isTask,
  isValueName,
  MAX_BLOCKS,
  normalizeDomain,
  type AutomationDraft,
  type Plan,
} from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import { CLOUD_PROVIDERS } from '@autobrowse/inference';
import { errorMessage } from '@autobrowse/shared';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, clipboard, dialog, ipcMain, type WebContents } from 'electron';
import {
  IPC,
  type AccountInput,
  type ActiveModelChoice,
  type ActResult,
  type AppInfo,
  type AutomationDraftView,
  type Preferences,
  type ModelSourceView,
  type Rect,
  type RemoteProviderInput,
  type Schedule,
  type Trigger,
  type Workflow,
  type WorkflowNode,
  type RunGoalOptions,
  type SnapshotView,
} from '../shared/ipc';
import type { AccountVault } from './accounts';
import type { AgentRunner } from './agent-runner';
import type { AutomationBrowser } from './automation-browser';
import { describeNode } from './blocks';
import type { ConnectorStore } from './connectors';
import type { DexterService } from './dexter';
import type { McpService } from './mcp-server';
import type { ModelService } from './models';
import { dataDir } from './paths';
import type { PreferencesStore } from './preferences';
import type { Recorder } from './recorder';
import { scheduleProblem } from './schedule';
import type { SecretVault } from './secrets';
import { browseFolder, fileThumbnail } from './folder-picker';
import { exportResults, parseTable, readTable, summarizeTable, type TableStore } from './table';
import type { WorkflowEngine } from './workflows';
import {
  nameFromGoal,
  nodeId,
  workflowFromSession,
  type AutomationStore,
  type SessionStore,
} from './store';

const HANDLED_CHANNELS = [
  IPC.navigate,
  IPC.goHome,
  IPC.goBack,
  IPC.goForward,
  IPC.reload,
  IPC.snapshot,
  IPC.act,
  IPC.modelsState,
  IPC.removeModel,
  IPC.useModel,
  IPC.loadModel,
  IPC.unloadModel,
  IPC.setDevice,
  IPC.probeServer,
  IPC.saveProvider,
  IPC.removeProvider,
  IPC.refreshProvider,
  IPC.searchHub,
  IPC.listHubFiles,
  IPC.dexterState,
  IPC.dexterInstall,
  IPC.dexterSetEnabled,
  IPC.sessionsList,
  IPC.sessionsGet,
  IPC.sessionsDelete,
  IPC.sessionsClear,
  IPC.automationsList,
  IPC.automationsSave,
  IPC.automationsDraft,
  IPC.automationsSaveSession,
  IPC.automationsDelete,
  IPC.automationsRun,
  IPC.automationsTable,
  IPC.automationsAnswer,
  IPC.automationsExport,
  IPC.parseTable,
  IPC.recorderState,
  IPC.recorderStart,
  IPC.recorderFinish,
  IPC.recorderCancel,
  IPC.runGoal,
  IPC.planGoal,
  IPC.preferencesGet,
  IPC.preferencesSet,
  IPC.appInfo,
  IPC.secretsList,
  IPC.secretsSave,
  IPC.secretsDelete,
  IPC.accountsList,
  IPC.accountsSave,
  IPC.accountsDelete,
  IPC.accountsSignIn,
  IPC.connectorsList,
  IPC.connectorsAddFolder,
  IPC.connectorsBrowse,
  IPC.connectorsThumbnail,
  IPC.connectorsUpdate,
  IPC.connectorsDelete,
  IPC.mcpState,
  IPC.mcpCopySetup,
  IPC.mcpRenewToken,
];
const LISTENED_CHANNELS = [
  IPC.setBounds,
  IPC.highlight,
  IPC.downloadModel,
  IPC.cancelDownload,
  IPC.stopGoal,
  IPC.pauseGoal,
  IPC.answerAgent,
  IPC.automationsStop,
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

function isSource(value: unknown): value is ModelSourceView {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.repo === 'string' &&
    /^[\w.-]+\/[\w.-]+$/.test(s.repo) &&
    typeof s.file === 'string' &&
    s.file.toLowerCase().endsWith('.gguf') &&
    !s.file.includes('..') &&
    typeof s.name === 'string' &&
    typeof s.sizeBytes === 'number'
  );
}

/** A start page for an automation: http(s) only, so a saved automation cannot open file:// pages. */
export function readStartUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  // A {{column}} is filled in, then checked, when it runs.
  if (/\{\{[^{}]+\}\}/.test(value)) return value.trim().slice(0, 500);
  const url = normalizeUrl(value.trim());
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Ask where to save a file. Tests set a folder instead, since they cannot use a system dialog. */
async function chooseSavePath(name: string, kind: 'csv' | 'json'): Promise<string | undefined> {
  if (process.env.AUTOBROWSE_EXPORT_DIR) return join(process.env.AUTOBROWSE_EXPORT_DIR, name);
  const { filePath, canceled } = await dialog.showSaveDialog({
    defaultPath: join(app.getPath('documents'), name),
    filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
  });
  return canceled || !filePath ? undefined : filePath;
}

function readText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text && text.length <= max ? text : undefined;
}

export interface Services {
  browser: AutomationBrowser;
  models: ModelService;
  dexter: DexterService;
  sessions: SessionStore;
  automations: AutomationStore;
  agent: AgentRunner;
  preferences: PreferencesStore;
  secrets: SecretVault;
  accounts: AccountVault;
  workflows: WorkflowEngine;
  tables: TableStore;
  connectors: ConnectorStore;
  mcp: McpService;
  recorder: Recorder;
}

/** Wire the UI to the automation browser, the models and the agent. Call once per window. */
export function registerIpc(ui: WebContents, services: Services): void {
  const { browser, models, dexter, sessions, automations, agent, preferences } = services;
  const { secrets, accounts, workflows, tables, connectors, mcp, recorder } = services;
  for (const channel of HANDLED_CHANNELS) ipcMain.removeHandler(channel);
  for (const channel of LISTENED_CHANNELS) ipcMain.removeAllListeners(channel);

  const { driver } = browser;

  // Only accept messages from our own UI, never from pages loaded in the automation view.
  const fromUi = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    event.sender.id === ui.id;

  ipcMain.handle(IPC.navigate, async (event, url: unknown) => {
    if (!fromUi(event) || typeof url !== 'string') return;
    recorder.opened(url);
    await driver.navigate(normalizeUrl(url));
  });

  ipcMain.handle(IPC.goHome, async (event) => {
    if (fromUi(event)) await browser.goHome();
  });
  ipcMain.handle(IPC.goBack, (event) => {
    if (!fromUi(event)) return;
    recorder.moved();
    browser.contents.navigationHistory.goBack();
  });
  ipcMain.handle(IPC.goForward, (event) => {
    if (!fromUi(event)) return;
    recorder.moved();
    browser.contents.navigationHistory.goForward();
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

  // ── settings ─────────────────────────────────────────────────────────────

  ipcMain.handle(IPC.preferencesGet, (event) => (fromUi(event) ? preferences.get() : undefined));
  ipcMain.handle(IPC.preferencesSet, (event, patch: unknown) => {
    if (!fromUi(event) || !patch || typeof patch !== 'object') return undefined;
    return preferences.set(patch as Partial<Preferences>);
  });
  ipcMain.handle(IPC.appInfo, (event): AppInfo | undefined =>
    fromUi(event)
      ? {
          version: app.getVersion(),
          electron: process.versions.electron,
          chromium: process.versions.chrome,
          node: process.versions.node,
          platform: `${process.platform} ${process.arch}`,
          dataDir: dataDir(),
        }
      : undefined,
  );
  ipcMain.handle(IPC.secretsList, (event) =>
    fromUi(event) ? { available: secrets.available(), secrets: secrets.list() } : undefined,
  );
  ipcMain.handle(IPC.secretsSave, (event, input: unknown) => {
    if (!fromUi(event) || !input || typeof input !== 'object') return undefined;
    const { name, site, value } = input as Record<string, unknown>;
    if (typeof name !== 'string' || name.length > 40) throw new Error('Invalid name');
    if (site !== undefined && (typeof site !== 'string' || site.length > 300)) {
      throw new Error('Invalid site');
    }
    if (value !== undefined && (typeof value !== 'string' || value.length > 4000)) {
      throw new Error('Invalid value');
    }
    return secrets.save({
      name,
      ...(site ? { site } : {}),
      ...(value ? { value } : {}),
    });
  });
  ipcMain.handle(IPC.secretsDelete, (event, name: unknown) =>
    fromUi(event) && typeof name === 'string' ? secrets.delete(name) : undefined,
  );
  ipcMain.handle(IPC.accountsList, (event) =>
    fromUi(event) ? { available: accounts.available(), accounts: accounts.list() } : undefined,
  );
  ipcMain.handle(IPC.accountsSave, (event, input: unknown) =>
    fromUi(event) ? accounts.save(readAccountInput(input)) : undefined,
  );
  ipcMain.handle(IPC.accountsDelete, (event, id: unknown) =>
    fromUi(event) && typeof id === 'string' ? accounts.delete(id) : undefined,
  );
  ipcMain.handle(IPC.accountsSignIn, (event, id: unknown) =>
    fromUi(event) && typeof id === 'string' ? agent.signIn(id) : undefined,
  );
  ipcMain.handle(IPC.connectorsList, (event) => (fromUi(event) ? connectors.list() : []));
  // The user picks the folder in the system's own dialog: the UI never sends a path.
  ipcMain.handle(IPC.connectorsAddFolder, async (event, path: unknown) => {
    if (!fromUi(event)) return false;
    if (typeof path === 'string') {
      connectors.addFolder(path);
      return true;
    }
    const { filePaths, canceled } = await dialog.showOpenDialog({
      title: 'Choose a folder the agent may use',
      properties: ['openDirectory'],
    });
    if (canceled || !filePaths[0]) return false;
    connectors.addFolder(filePaths[0]);
    return true;
  });
  ipcMain.handle(IPC.connectorsBrowse, (event, path: unknown) =>
    fromUi(event)
      ? browseFolder(typeof path === 'string' ? path : undefined, (p) => connectors.refusal(p))
      : undefined,
  );
  ipcMain.handle(IPC.connectorsThumbnail, (event, path: unknown) =>
    fromUi(event) && typeof path === 'string' ? fileThumbnail(path) : null,
  );
  ipcMain.handle(IPC.connectorsUpdate, (event, id: unknown, patch: unknown) => {
    if (!fromUi(event) || typeof id !== 'string' || !patch || typeof patch !== 'object') return;
    const { name, enabled } = patch as { name?: unknown; enabled?: unknown };
    connectors.update(id, {
      ...(typeof name === 'string' ? { name } : {}),
      ...(typeof enabled === 'boolean' ? { enabled } : {}),
    });
  });
  ipcMain.handle(IPC.connectorsDelete, (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') connectors.delete(id);
  });
  const unsubscribeConnectors = connectors.onChange((list) => {
    if (!ui.isDestroyed()) ui.send(IPC.connectorsChanged, list);
  });
  ui.once('destroyed', unsubscribeConnectors);

  ipcMain.handle(IPC.mcpState, (event) => (fromUi(event) ? mcp.state() : undefined));
  // The setup holds the access key: it goes to the clipboard, never to the UI.
  ipcMain.handle(IPC.mcpCopySetup, (event, setup: unknown) => {
    if (fromUi(event)) clipboard.writeText(mcp.setup(setup === 'json' ? 'json' : 'command'));
  });
  ipcMain.handle(IPC.mcpRenewToken, (event) => {
    if (fromUi(event)) mcp.renewToken();
  });
  const unsubscribeMcp = mcp.onChange((state) => {
    if (!ui.isDestroyed()) ui.send(IPC.mcpChanged, state);
  });
  ui.once('destroyed', unsubscribeMcp);

  const unsubscribeAccounts = accounts.onChange((list) => {
    if (!ui.isDestroyed()) ui.send(IPC.accountsChanged, list);
  });
  ui.once('destroyed', unsubscribeAccounts);
  const unsubscribePreferences = preferences.onChange((value) => {
    if (!ui.isDestroyed()) ui.send(IPC.preferencesChanged, value);
  });
  ui.once('destroyed', unsubscribePreferences);

  // ── models ───────────────────────────────────────────────────────────────

  ipcMain.handle(IPC.modelsState, (event) => {
    if (!fromUi(event)) return undefined;
    return models.state();
  });
  ipcMain.on(IPC.downloadModel, (event, source: unknown) => {
    if (fromUi(event) && isSource(source)) models.download(source);
  });
  ipcMain.on(IPC.cancelDownload, (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') models.cancel(id);
  });
  ipcMain.handle(IPC.removeModel, async (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') await models.remove(id);
  });
  ipcMain.handle(IPC.useModel, async (event, choice: ActiveModelChoice) => {
    if (fromUi(event)) await models.use(choice);
  });
  ipcMain.handle(IPC.loadModel, async (event) => {
    if (fromUi(event)) await models.ensureReady();
  });
  ipcMain.handle(IPC.unloadModel, async (event) => {
    if (fromUi(event)) await models.unloadActive();
  });
  ipcMain.handle(IPC.setDevice, async (event, device: unknown) => {
    if (fromUi(event) && (device === 'gpu' || device === 'cpu')) await models.setDevice(device);
  });
  ipcMain.handle(IPC.probeServer, async (event, input: unknown) => {
    if (!fromUi(event)) return undefined;
    const { baseUrl, apiKey } = readProviderInput({ ...(input as object), preset: 'custom' });
    return models.probeServer(baseUrl ?? '', apiKey);
  });
  ipcMain.handle(IPC.saveProvider, async (event, input: unknown) => {
    if (!fromUi(event)) return undefined;
    return models.saveProvider(readProviderInput(input));
  });
  ipcMain.handle(IPC.removeProvider, async (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') await models.removeProvider(id);
  });
  ipcMain.handle(IPC.refreshProvider, async (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') await models.refreshProvider(id);
  });
  ipcMain.handle(IPC.searchHub, async (event, query: unknown) => {
    if (!fromUi(event) || typeof query !== 'string' || !query.trim()) return [];
    return models.searchHub(query.trim());
  });
  ipcMain.handle(IPC.listHubFiles, async (event, repo: unknown) => {
    if (!fromUi(event) || typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return [];
    return models.listHubFiles(repo);
  });
  const unsubscribe = models.onChange((state) => {
    if (!ui.isDestroyed()) ui.send(IPC.modelsChanged, state);
  });
  ui.once('destroyed', unsubscribe);

  // ── mouse model ──────────────────────────────────────────────────────────

  ipcMain.handle(IPC.dexterState, (event) => (fromUi(event) ? dexter.state() : undefined));
  ipcMain.handle(IPC.dexterInstall, async (event) => {
    if (fromUi(event)) await dexter.install();
  });
  ipcMain.handle(IPC.dexterSetEnabled, async (event, enabled: unknown) => {
    if (fromUi(event) && typeof enabled === 'boolean') await dexter.setEnabled(enabled);
  });
  const unsubscribeDexter = dexter.onChange((state) => {
    if (!ui.isDestroyed()) ui.send(IPC.dexterChanged, state);
  });
  ui.once('destroyed', unsubscribeDexter);

  // ── agent ────────────────────────────────────────────────────────────────

  ipcMain.handle(IPC.runGoal, async (event, goal: unknown, options?: RunGoalOptions) => {
    const text = readText(goal, 4000);
    if (!fromUi(event) || !text) return;
    const startUrl = readStartUrl(options?.startUrl);
    const plan = options?.plan === undefined ? undefined : readPlan(options.plan, text);
    const fromStep =
      plan && Number.isInteger(options?.fromStep) && options!.fromStep! > 0
        ? Math.min(options!.fromStep!, plan.steps.length - 1)
        : undefined;
    const earlierResults = Array.isArray(options?.earlierResults)
      ? options.earlierResults
          .slice(0, MAX_LIVE_STEPS)
          .map((r) => (typeof r === 'string' ? r.slice(0, 2000) : null))
      : undefined;
    await agent.run(text, {
      ...(startUrl ? { startUrl } : {}),
      ...(plan ? { plan } : {}),
      ...(fromStep ? { fromStep } : {}),
      ...(fromStep && earlierResults ? { earlierResults } : {}),
    });
  });
  ipcMain.handle(IPC.planGoal, async (event, goal: unknown) => {
    const text = readText(goal, 4000);
    if (!fromUi(event) || !text) throw new Error('Type a goal first');
    return agent.plan(text);
  });
  ipcMain.on(IPC.pauseGoal, (event, paused: unknown) => {
    if (fromUi(event) && typeof paused === 'boolean') agent.setPaused(paused);
  });

  // ── sessions and automations ────────────────────────────────────────────

  ipcMain.handle(IPC.sessionsList, (event) => (fromUi(event) ? sessions.list() : []));
  ipcMain.handle(IPC.sessionsGet, (event, id: unknown) =>
    fromUi(event) && typeof id === 'string' ? (sessions.get(id) ?? null) : null,
  );
  ipcMain.handle(IPC.sessionsDelete, (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') sessions.delete(id);
  });
  ipcMain.handle(IPC.sessionsClear, (event) => {
    if (fromUi(event)) sessions.clear();
  });
  ipcMain.handle(IPC.automationsList, (event) => (fromUi(event) ? automations.list() : []));
  ipcMain.handle(IPC.automationsSave, (event, raw: unknown) => {
    if (!fromUi(event) || !raw || typeof raw !== 'object') throw new Error('Refused');
    const input = raw as Record<string, unknown>;
    const workflow = readWorkflow(input.workflow);
    const first = workflow.nodes.find((n) => n.kind === 'run') ?? workflow.nodes[0]!;
    const name = readText(input.name, 120) ?? nameFromGoal(describeNode(first));
    const id = typeof input.id === 'string' ? input.id : undefined;
    const table = input.table ? readTable(input.table) : input.table === null ? null : undefined;
    if (id && table !== undefined && automations.get(id)?.runningNode !== undefined) {
      throw new Error('Stop this automation before changing its table');
    }
    // Recordings and the controls found are the app's own: the UI cannot change them, and editing
    // the words they stand for drops them.
    const before = id ? automations.get(id)?.workflow.nodes : undefined;
    for (const node of workflow.nodes) {
      const kept = before?.find((n) => n.id === node.id);
      if (node.kind === 'run' && kept?.kind === 'run') {
        if (kept.recording?.goal === node.goal) node.recording = kept.recording;
      } else if (kept && isTask(kept) && isTask(node) && kept.targets) {
        const words =
          node.kind === 'fill'
            ? node.fields.map((f) => f.field)
            : node.kind === 'click'
              ? [node.what]
              : [];
        const targets = Object.entries(kept.targets).filter(([name]) => words.includes(name));
        if (targets.length > 0) node.targets = Object.fromEntries(targets);
      }
    }
    const saved = automations.save({
      ...(id ? { id } : {}),
      name,
      workflow,
      enabled: input.enabled !== false,
      catchUp: input.catchUp !== false,
    });
    if (table !== undefined) {
      const stored = tables.set(saved.id, table);
      automations.setTable(saved.id, stored ? summarizeTable(stored) : null);
    }
    return automations.get(saved.id) ?? saved;
  });
  ipcMain.handle(IPC.automationsDraft, async (event, description: unknown) => {
    const text = readText(description, 2000);
    if (!fromUi(event) || !text) throw new Error('Describe what to automate first');
    return draftView(await agent.draft(text));
  });
  ipcMain.handle(IPC.recorderState, (event) => (fromUi(event) ? recorder.state() : undefined));
  ipcMain.handle(IPC.recorderStart, async (event) => {
    if (fromUi(event)) await recorder.start();
  });
  ipcMain.handle(IPC.recorderFinish, (event) => (fromUi(event) ? recorder.finish() : null));
  ipcMain.handle(IPC.recorderCancel, async (event) => {
    if (fromUi(event)) await recorder.cancel();
  });
  const unsubscribeRecorder = recorder.onChange((state) => {
    if (!ui.isDestroyed()) ui.send(IPC.recorderChanged, state);
  });
  ui.once('destroyed', unsubscribeRecorder);
  ipcMain.handle(IPC.automationsSaveSession, (event, sessionId: unknown) => {
    const session =
      fromUi(event) && typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
    if (!session) throw new Error('This session no longer exists');
    if (session.blocks) throw new Error('This session already comes from an automation');
    return automations.save({
      name: nameFromGoal(session.goal),
      workflow: workflowFromSession(session),
      enabled: true,
      catchUp: true,
      fromSessionId: session.id,
    });
  });
  ipcMain.handle(IPC.automationsDelete, (event, id: unknown) => {
    if (!fromUi(event) || typeof id !== 'string') return;
    workflows.stop(id);
    automations.delete(id);
    tables.set(id, null);
  });
  ipcMain.handle(IPC.automationsRun, (event, id: unknown, rows: unknown) => {
    if (!fromUi(event) || typeof id !== 'string') return;
    workflows.enqueue(id, 'manual', rows === 'left' ? 'left' : 'all');
  });
  ipcMain.handle(IPC.parseTable, (event, fileName: unknown, bytes: unknown) => {
    if (!fromUi(event) || typeof fileName !== 'string' || !(bytes instanceof Uint8Array)) {
      throw new Error('Choose a CSV file');
    }
    return parseTable(fileName.slice(0, 200), bytes);
  });
  ipcMain.handle(IPC.automationsTable, (event, id: unknown) =>
    fromUi(event) && typeof id === 'string' ? tables.get(id) : null,
  );
  ipcMain.handle(IPC.automationsAnswer, (event, id: unknown, accept: unknown) => {
    if (fromUi(event) && typeof id === 'string') automations.answerProposal(id, accept === true);
  });
  ipcMain.handle(IPC.automationsExport, async (event, id: unknown, format: unknown) => {
    const automation = fromUi(event) && typeof id === 'string' ? automations.get(id) : undefined;
    if (!automation) throw new Error('This automation no longer exists');
    const kind = format === 'json' ? 'json' : 'csv';
    const name = `${automation.name.replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim() || 'results'}.${kind}`;
    const path = await chooseSavePath(name, kind);
    if (!path) return null;
    const table = automation.table ? tables.get(automation.id) : null;
    await writeFile(path, exportResults(automation, table, kind), 'utf-8');
    return path;
  });
  ipcMain.on(IPC.automationsStop, (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') workflows.stop(id);
  });
  const unsubscribeSessions = sessions.onChange((list) => {
    if (!ui.isDestroyed()) ui.send(IPC.sessionsChanged, list);
  });
  const unsubscribeAutomations = automations.onChange((list) => {
    if (!ui.isDestroyed()) ui.send(IPC.automationsChanged, list);
  });
  ui.once('destroyed', () => {
    unsubscribeSessions();
    unsubscribeAutomations();
  });
  // The console outlines the element under the mouse; never while the agent is acting.
  ipcMain.on(IPC.highlight, (event, ref: unknown) => {
    if (!fromUi(event) || agent.running) return;
    if (ref === null) void driver.highlight(null).catch(() => undefined);
    else if (typeof ref === 'number' && Number.isInteger(ref) && driver.element(ref)) {
      void driver.highlight(ref).catch(() => undefined);
    }
  });
  ipcMain.on(IPC.stopGoal, (event) => {
    if (fromUi(event)) agent.stop();
  });
  ipcMain.on(IPC.answerAgent, (event, id: unknown, value: unknown) => {
    if (!fromUi(event) || typeof id !== 'number') return;
    if (typeof value === 'boolean' || typeof value === 'string' || value === null) {
      agent.answer(id, value);
    }
  });

  browser.onStateChange((state) => {
    if (!ui.isDestroyed()) ui.send(IPC.browserState, state);
  });
}

/** Check an account form sent by the UI. The password is taken as typed, spaces included. */
function readAccountInput(input: unknown): AccountInput {
  if (!input || typeof input !== 'object') throw new Error('Invalid account');
  const value = input as Record<string, unknown>;
  const text = (key: string, max: number): string => {
    const field = value[key] ?? '';
    if (typeof field !== 'string' || field.length > max) throw new Error(`Invalid ${key}`);
    return field;
  };
  const id = text('id', 80);
  const label = text('label', 60);
  const password = text('password', 1000);
  const loginUrl = text('loginUrl', 500);
  return {
    site: text('site', 500),
    username: text('username', 200),
    askFirst: value.askFirst === true,
    ...(id ? { id } : {}),
    ...(label ? { label } : {}),
    ...(password ? { password } : {}),
    ...(loginUrl ? { loginUrl } : {}),
  };
}

/** Check a provider form sent by the UI: known preset, short strings. */
function readProviderInput(input: unknown): RemoteProviderInput {
  if (!input || typeof input !== 'object') throw new Error('Invalid provider');
  const value = input as Record<string, unknown>;
  const text = (key: string, max: number): string | undefined => {
    const field = value[key];
    if (field === undefined || field === null || field === '') return undefined;
    if (typeof field !== 'string' || field.length > max) throw new Error(`Invalid ${key}`);
    return field.trim();
  };
  const preset = text('preset', 40);
  if (!preset || !CLOUD_PROVIDERS.some((p) => p.id === preset)) throw new Error('Unknown provider');
  const result: RemoteProviderInput = { preset: preset as RemoteProviderInput['preset'] };
  const id = text('id', 80);
  const label = text('label', 80);
  const baseUrl = text('baseUrl', 500);
  const apiKey = text('apiKey', 2000);
  if (id) result.id = id;
  if (label) result.label = label;
  if (baseUrl) result.baseUrl = baseUrl;
  if (apiKey) result.apiKey = apiKey;
  return result;
}

/** Steps a plan may have. A live plan grows as it runs, and may start with none. */
const MAX_STEPS = 12;
const MAX_LIVE_STEPS = 30;

/** Check a plan sent by the UI: a few steps of short text, and well-formed domains. */
function readPlan(input: unknown, goal: string): Plan {
  if (!input || typeof input !== 'object') throw new Error('Invalid plan');
  const value = input as { steps?: unknown; domains?: unknown; live?: unknown; checks?: unknown };
  const live = value.live === true;
  const max = live ? MAX_LIVE_STEPS : MAX_STEPS;
  if (!Array.isArray(value.steps) || value.steps.length > max) {
    throw new Error(`A plan has ${max} steps at most`);
  }
  if (value.steps.length === 0 && !live) throw new Error('A plan needs at least one step');
  const steps = value.steps.map((raw) => {
    const step = (raw ?? {}) as { instruction?: unknown; expect?: unknown };
    const instruction = typeof step.instruction === 'string' ? step.instruction.trim() : '';
    if (!instruction || instruction.length > 300)
      throw new Error('Each step needs a short instruction');
    const expect = typeof step.expect === 'string' ? step.expect.trim().slice(0, 300) : '';
    return { instruction, expect };
  });
  const domains = Array.isArray(value.domains)
    ? [
        ...new Set(
          value.domains
            .slice(0, 10)
            .map((d) => (typeof d === 'string' ? normalizeDomain(d) : null))
            .filter((d): d is string => d !== null),
        ),
      ]
    : [];
  if (!live) return { goal, steps, domains };
  const checks = Array.isArray(value.checks)
    ? value.checks
        .slice(0, 6)
        .flatMap((c) => (typeof c === 'string' && c.trim() ? [c.trim().slice(0, 300)] : []))
    : [];
  return { goal, steps, domains, live, ...(checks.length > 0 ? { checks } : {}) };
}

/** Check a workflow sent by the UI: a valid trigger, and a list of well-formed blocks. */
function readWorkflow(input: unknown): Workflow {
  if (!input || typeof input !== 'object') throw new Error('Invalid workflow');
  const value = input as { trigger?: unknown; nodes?: unknown };
  const trigger = readTrigger(value.trigger);
  if (!Array.isArray(value.nodes) || value.nodes.length === 0) {
    throw new Error('Add at least one block');
  }
  if (value.nodes.length > MAX_BLOCKS) throw new Error(`${MAX_BLOCKS} blocks at most`);
  const nodes = value.nodes.map((raw, i) => readNode(raw, i));
  if (!nodes.some((n) => n.kind === 'run' || isTask(n))) {
    throw new Error('Add at least one block that does something in a page');
  }
  return { trigger, nodes };
}

/** A draft as the editor shows it. Its schedule waits for the user to save it. */
function draftView({ name, blocks, when, notes }: AutomationDraft): AutomationDraftView {
  const trigger: Trigger = !when
    ? { kind: 'manual' }
    : {
        kind: 'schedule',
        schedule:
          when.every === 'day'
            ? { every: 'day', times: [when.time], days: when.weekdaysOnly ? [1, 2, 3, 4, 5] : [] }
            : { every: 'hours', interval: when.interval, minute: 0 },
      };
  const nodes = blocks.map((block): WorkflowNode => {
    const id = nodeId();
    return isTask(block) ? { ...block, id, onFailure: 'stop' } : { ...block, id };
  });
  return { name, workflow: { trigger, nodes }, notes };
}

function readTrigger(input: unknown): Trigger {
  const value = (input ?? {}) as { kind?: unknown; schedule?: unknown };
  if (value.kind !== 'schedule') return { kind: 'manual' };
  const raw = (value.schedule ?? {}) as Record<string, unknown>;
  const number = (key: string) => Number(raw[key]);
  let schedule: Schedule;
  switch (raw.every) {
    case 'day':
      schedule = {
        every: 'day',
        times: Array.isArray(raw.times)
          ? [...new Set(raw.times.filter((t): t is string => typeof t === 'string'))].slice(0, 12)
          : [],
        days: Array.isArray(raw.days)
          ? [...new Set(raw.days.map(Number))].filter(
              (d) => Number.isInteger(d) && d >= 0 && d <= 6,
            )
          : [],
      };
      break;
    case 'hours':
      schedule = { every: 'hours', interval: number('interval'), minute: number('minute') || 0 };
      break;
    case 'minutes':
      schedule = { every: 'minutes', interval: number('interval') };
      break;
    case 'once':
      schedule = { every: 'once', at: typeof raw.at === 'string' ? raw.at : '' };
      break;
    default:
      throw new Error('Choose when it runs');
  }
  const problem = scheduleProblem(schedule);
  if (problem) throw new Error(problem);
  return { kind: 'schedule', schedule };
}

function readNode(input: unknown, index: number): WorkflowNode {
  const raw = (input ?? {}) as Record<string, unknown>;
  const id = typeof raw.id === 'string' && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : nodeId();
  const where = `Block ${index + 1}`;
  const onFailure = raw.onFailure === 'continue' ? 'continue' : 'stop';
  const list = (value: unknown) =>
    (Array.isArray(value) ? value : []).map((v) => (v ?? {}) as Record<string, unknown>);
  switch (raw.kind) {
    case 'open': {
      const url = readStartUrl(raw.url);
      if (!url) throw new Error(`${where}: type the address of a web page`);
      return { id, kind: 'open', url, onFailure };
    }
    case 'fill': {
      const fields = list(raw.fields)
        .slice(0, 30)
        .flatMap((f) => {
          const field = readText(f.field, 120);
          const value = typeof f.value === 'string' ? f.value.slice(0, 2000) : '';
          if (!field && value) throw new Error(`${where}: name the field for "${value}"`);
          return field ? [{ field, value }] : [];
        });
      if (fields.length === 0) throw new Error(`${where}: name at least one field to fill in`);
      if (new Set(fields.map((f) => f.field)).size < fields.length) {
        throw new Error(`${where}: each field can be filled in once`);
      }
      return {
        id,
        kind: 'fill',
        fields,
        ...(raw.enter === true ? { enter: true } : {}),
        onFailure,
      };
    }
    case 'click': {
      const what = readText(raw.what, 200);
      if (!what) throw new Error(`${where}: name the button or the link to click`);
      return {
        id,
        kind: 'click',
        what,
        ...(raw.optional === true ? { optional: true } : {}),
        onFailure,
      };
    }
    case 'check': {
      const question = readText(raw.question, 300);
      if (!question) throw new Error(`${where}: type a question that yes or no answers`);
      return { id, kind: 'check', question, expect: raw.expect === 'no' ? 'no' : 'yes', onFailure };
    }
    case 'extract': {
      const values = list(raw.values)
        .slice(0, 20)
        .flatMap((v) => {
          const name = readText(v.name, 40);
          const what = readText(v.what, 300);
          if (!name && what) throw new Error(`${where}: give a name to "${what}"`);
          if (name && !isValueName(name)) {
            throw new Error(`${where}: "${name}" can only have letters, digits, spaces and dashes`);
          }
          return name ? [{ name, ...(what ? { what } : {}) }] : [];
        });
      if (values.length === 0) throw new Error(`${where}: name at least one thing to get`);
      if (new Set(values.map((v) => v.name.toLowerCase())).size < values.length) {
        throw new Error(`${where}: two values have the same name`);
      }
      return { id, kind: 'extract', values, onFailure };
    }
    case 'summarize': {
      const focus = readText(raw.focus, 300);
      return {
        id,
        kind: 'summarize',
        source: raw.source === 'results' ? 'results' : 'page',
        ...(focus ? { focus } : {}),
        onFailure,
      };
    }
    case 'run': {
      const goal = readText(raw.goal, 4000);
      if (!goal) throw new Error(`${where}: type the goal to run`);
      const startUrl = readStartUrl(raw.startUrl);
      const mode =
        raw.mode === 'replay' || raw.mode === 'saved' || raw.mode === 'plan' ? raw.mode : 'direct';
      const plan = raw.plan !== undefined ? readPlan(raw.plan, goal) : undefined;
      return {
        id,
        kind: 'run',
        goal,
        ...(startUrl ? { startUrl } : {}),
        mode: mode === 'saved' && !plan ? 'plan' : mode,
        ...(plan ? { plan: { steps: plan.steps, domains: plan.domains } } : {}),
        onFailure,
      };
    }
    case 'wait': {
      const minutes = Math.round(Number(raw.minutes));
      if (!(minutes >= 1 && minutes <= 1440)) throw new Error(`${where}: wait 1 to 1440 minutes`);
      return { id, kind: 'wait', minutes };
    }
    case 'condition': {
      const check = raw.check;
      if (check !== 'contains' && check !== 'below' && check !== 'above') {
        return { id, kind: 'condition', check: check === 'failed' ? 'failed' : 'succeeded' };
      }
      const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 200) : '';
      if (!text) throw new Error(`${where}: type the text to look for`);
      if (check !== 'contains' && !/\d/.test(text)) {
        throw new Error(`${where}: type a number to compare with`);
      }
      const of = readText(raw.of, 80);
      return { id, kind: 'condition', check, ...(of ? { of } : {}), text };
    }
    case 'notify':
      return {
        id,
        kind: 'notify',
        message: typeof raw.message === 'string' ? raw.message.slice(0, 500) : '',
      };
    default:
      throw new Error(`${where}: unknown kind of block`);
  }
}

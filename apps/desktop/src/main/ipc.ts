import {
  action as actionSchema,
  describeAction,
  executeAction,
  gateFor,
  isBrowserAction,
  normalizeDomain,
  type Plan,
} from '@autobrowse/agent';
import { normalizeUrl } from '@autobrowse/browser';
import { CLOUD_PROVIDERS } from '@autobrowse/inference';
import { errorMessage } from '@autobrowse/shared';
import { app, ipcMain, type WebContents } from 'electron';
import {
  IPC,
  type ActiveModelChoice,
  type ActResult,
  type AppInfo,
  type Preferences,
  type ModelSourceView,
  type Rect,
  type RemoteProviderInput,
  type RunGoalOptions,
  type SnapshotView,
} from '../shared/ipc';
import type { AgentRunner } from './agent-runner';
import type { AutomationBrowser } from './automation-browser';
import type { DexterService } from './dexter';
import type { ModelService } from './models';
import { dataDir } from './paths';
import type { PreferencesStore } from './preferences';
import type { SecretVault } from './secrets';
import { nameFromGoal, type AutomationStore, type SessionStore } from './store';

const HANDLED_CHANNELS = [
  IPC.navigate,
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
  IPC.automationsDelete,
  IPC.automationsRun,
  IPC.runGoal,
  IPC.planGoal,
  IPC.preferencesGet,
  IPC.preferencesSet,
  IPC.appInfo,
  IPC.secretsList,
  IPC.secretsSave,
  IPC.secretsDelete,
];
const LISTENED_CHANNELS = [
  IPC.setBounds,
  IPC.highlight,
  IPC.downloadModel,
  IPC.cancelDownload,
  IPC.stopGoal,
  IPC.pauseGoal,
  IPC.answerAgent,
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
function readStartUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const url = normalizeUrl(value.trim());
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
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
}

/** Wire the UI to the automation browser, the models and the agent. Call once per window. */
export function registerIpc(ui: WebContents, services: Services): void {
  const { browser, models, dexter, sessions, automations, agent, preferences, secrets } = services;
  for (const channel of HANDLED_CHANNELS) ipcMain.removeHandler(channel);
  for (const channel of LISTENED_CHANNELS) ipcMain.removeAllListeners(channel);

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
  const unsubscribePreferences = preferences.onChange((value) => {
    if (!ui.isDestroyed()) ui.send(IPC.preferencesChanged, value);
  });
  ui.once('destroyed', unsubscribePreferences);

  // ── models ───────────────────────────────────────────────────────────────

  ipcMain.handle(IPC.modelsState, async (event, options?: { refreshServers?: boolean }) => {
    if (!fromUi(event)) return undefined;
    if (options?.refreshServers) await models.refreshServers();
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
          .slice(0, 20)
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
    const fromSession =
      typeof input.fromSessionId === 'string' ? sessions.get(input.fromSessionId) : undefined;
    const goal = readText(input.goal, 4000) ?? fromSession?.goal;
    if (!goal) throw new Error('An automation needs a goal');
    const name = readText(input.name, 120) ?? nameFromGoal(goal);
    const startUrl = readStartUrl(input.startUrl) ?? fromSession?.startUrl;
    // A run that followed a plan is saved with it, minus the steps the user skipped.
    const sessionPlan = fromSession?.plan
      ? {
          steps: fromSession.plan.steps
            .filter((step) => step.status !== 'skipped')
            .map((step) => ({ instruction: step.instruction, expect: step.expect })),
          domains: fromSession.plan.domains,
        }
      : undefined;
    return automations.save({
      ...(typeof input.id === 'string' ? { id: input.id } : {}),
      name,
      goal,
      ...(startUrl ? { startUrl } : {}),
      ...(fromSession ? { fromSessionId: fromSession.id } : {}),
      ...(sessionPlan && sessionPlan.steps.length > 0 ? { plan: sessionPlan } : {}),
      ...(input.removePlan === true ? { removePlan: true } : {}),
    });
  });
  ipcMain.handle(IPC.automationsDelete, (event, id: unknown) => {
    if (fromUi(event) && typeof id === 'string') automations.delete(id);
  });
  ipcMain.handle(IPC.automationsRun, async (event, id: unknown) => {
    const automation = fromUi(event) && typeof id === 'string' ? automations.get(id) : undefined;
    if (!automation) return;
    await agent.run(automation.goal, {
      automationId: automation.id,
      ...(automation.startUrl ? { startUrl: automation.startUrl } : {}),
      ...(automation.plan ? { plan: { goal: automation.goal, ...automation.plan } } : {}),
    });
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

/** Check a plan sent by the UI: 1 to 12 steps of short text, and well-formed domains. */
function readPlan(input: unknown, goal: string): Plan {
  if (!input || typeof input !== 'object') throw new Error('Invalid plan');
  const value = input as { steps?: unknown; domains?: unknown };
  if (!Array.isArray(value.steps) || value.steps.length === 0 || value.steps.length > 12) {
    throw new Error('A plan needs 1 to 12 steps');
  }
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
  return { goal, steps, domains };
}

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BaseWindow,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  shell,
  Tray,
  WebContentsView,
} from 'electron';
import { IPC } from '../shared/ipc';
import { AccountVault } from './accounts';
import { AgentRunner } from './agent-runner';
import { AutomationBrowser } from './automation-browser';
import { ConnectorStore } from './connectors';
import { serveDemoSite } from './demo-site';
import { DexterService } from './dexter';
import { registerIpc } from './ipc';
import { McpRuns } from './mcp-runs';
import { McpService } from './mcp-server';
import { buildMcpServer } from './mcp-tools';
import { PreferencesStore } from './preferences';
import { Recorder } from './recorder';
import { SecretVault } from './secrets';
import { ModelService } from './models';
import {
  accountPasswordsPath,
  accountsPath,
  automationTablesDir,
  automationsPath,
  connectorsPath,
  dataDir,
  dexterSettingsPath,
  mcpTokenPath,
  modelsDir,
  preferencesPath,
  providerKeysPath,
  runtimesDir,
  secretsPath,
  secretValuesPath,
  sessionsPath,
  settingsPath,
} from './paths';
import { AutomationStore, SessionStore } from './store';
import { TableStore } from './table';
import { EncryptedStore } from './vault';
import { Scheduler, WorkflowEngine } from './workflows';

const here = dirname(fileURLToPath(import.meta.url));

// Name the app before anything reads app paths, so data lands in an "AutoBrowse" folder.
app.setName('AutoBrowse');

const models = new ModelService(
  modelsDir(),
  settingsPath(),
  new EncryptedStore(providerKeysPath()),
);
const dexter = new DexterService(modelsDir(), runtimesDir(), dexterSettingsPath(), {
  release: (reason) => models.unload(reason),
  restore: () => models.reload(),
});
const sessions = new SessionStore(sessionsPath());
const preferences = new PreferencesStore(preferencesPath());
const secrets = new SecretVault(secretsPath(), new EncryptedStore(secretValuesPath()));
const accounts = new AccountVault(accountsPath(), new EncryptedStore(accountPasswordsPath()));
const connectors = new ConnectorStore(connectorsPath(), dataDir());
const automations = new AutomationStore(automationsPath());
const tables = new TableStore(automationTablesDir());
const mcpRuns = new McpRuns();
const mcp = new McpService(new EncryptedStore(mcpTokenPath()), () =>
  buildMcpServer(mcpRuns, {
    version: app.getVersion(),
    secrets: () => [...secrets.reveal(), ...accounts.forRun().secrets],
  }),
);

const icon = nativeImage.createFromPath(join(here, '../../resources/tray.png'));
let mainWindow: BaseWindow | null = null;
let scheduler: Scheduler | null = null;
let stopDemoSite: (() => void) | undefined;
let tray: Tray | null = null;
/** Set when the user really quits, so closing the window no longer hides it in the tray. */
let quitting = false;
let toldAboutTray = false;

function showWindow(): void {
  if (!mainWindow) {
    createWindow();
    return;
  }
  mainWindow.show();
  mainWindow.focus();
}

/** A desktop notification; clicking it brings the window back. */
function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body: body.slice(0, 250), icon });
  notification.on('click', showWindow);
  notification.show();
}

/** The tray icon: AutoBrowse keeps running there for scheduled automations. */
function updateTray(): void {
  if (!tray) {
    tray = new Tray(icon);
    tray.setToolTip('AutoBrowse');
    tray.on('click', showWindow);
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open AutoBrowse', click: showWindow },
      {
        label: 'Pause scheduled automations',
        type: 'checkbox',
        checked: scheduler?.isPaused ?? false,
        click: (item) => {
          scheduler?.setPaused(item.checked);
          updateTray();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit AutoBrowse',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createWindow(): void {
  const window = (mainWindow = new BaseWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'AutoBrowse',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1a18' : '#f5f4f0',
  }));

  // The UI covers the whole window; the automation browser sits on top of the area the UI
  // reserves for it, and the UI reports that area's bounds over IPC.
  const ui = new WebContentsView({
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Only runs are paced: the user browses at their own speed.
  const browser = new AutomationBrowser(() =>
    agent.running && !recorder.recording ? preferences.get().sitePauseSeconds * 1000 : 0,
  );
  window.contentView.addChildView(ui);
  window.contentView.addChildView(browser.view);

  const layout = () => {
    const { width, height } = window.getContentBounds();
    ui.setBounds({ x: 0, y: 0, width, height });
  };
  layout();
  window.on('resize', layout);

  const agent: AgentRunner = new AgentRunner(
    browser,
    models,
    dexter,
    sessions,
    secrets,
    accounts,
    connectors,
    (event) => {
      if (!ui.webContents.isDestroyed()) ui.webContents.send(IPC.agentEvent, event);
      mcpRuns.onAgentEvent(event);
      // A run waiting for the user while the window is hidden or in the background: tell them.
      if (event.type === 'request' && (!window.isVisible() || !window.isFocused())) {
        notify(
          'AutoBrowse is waiting for you',
          event.request.kind === 'confirm'
            ? `${event.request.gate.reason}. Open AutoBrowse to allow or refuse it.`
            : event.request.kind === 'ask'
              ? event.request.question
              : `Step ${event.request.index + 1} did not work: ${event.request.message}`,
        );
      }
    },
  );
  const recorder: Recorder = new Recorder(browser, agent, automations, secrets, accounts);
  const workflows = new WorkflowEngine(
    automations,
    agent,
    { notify },
    {
      tables,
      rowPauseMs: () => preferences.get().rowPauseSeconds * 1000,
    },
  );
  scheduler = new Scheduler(automations, workflows);
  scheduler.start();
  registerIpc(ui.webContents, {
    browser,
    models,
    dexter,
    sessions,
    automations,
    agent,
    preferences,
    secrets,
    accounts,
    connectors,
    workflows,
    tables,
    mcp,
    recorder,
  });
  const disconnectMcp = mcpRuns.connect({ agent, sessions, automations, workflows, tables });

  // Links in our own UI open in the user's default browser, never inside the app.
  ui.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  ui.webContents.on('will-navigate', (event) => event.preventDefault());

  const devServer = process.env.ELECTRON_RENDERER_URL;
  if (devServer) void ui.webContents.loadURL(devServer);
  else void ui.webContents.loadFile(join(here, '../renderer/index.html'));

  // With scheduled automations, or other apps connected, closing the window keeps AutoBrowse
  // running in the tray.
  window.on('close', (event) => {
    // Keep what was recorded, and let the scheduled runs go on.
    void recorder.finish().catch((error: unknown) => console.warn('[recorder]', error));
    if (quitting || !preferences.get().runInBackground) return;
    const scheduled = scheduler?.hasSchedules();
    if (!scheduled && !mcp.state().running) return;
    event.preventDefault();
    window.hide();
    if (!toldAboutTray) {
      toldAboutTray = true;
      notify(
        'AutoBrowse keeps running',
        scheduled
          ? 'Your scheduled automations run from the tray icon. Quit from its menu to stop them.'
          : 'Other apps can still start runs. Quit from the menu of the tray icon to stop this.',
      );
    }
  });

  window.on('closed', () => {
    disconnectMcp();
    agent.stop();
    scheduler?.dispose();
    scheduler = null;
    mainWindow = null;
    ui.webContents.close();
    browser.contents.close();
  });
}

/**
 * No File / Edit / View bar: the app has its own navigation. macOS keeps a minimal menu, because
 * there copy, paste and quit only work through menu items.
 */
function setMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
  );
}

// One AutoBrowse at a time in an installed build: a second launch shows the first one, so two
// schedulers never run the same automations. Development builds may run beside each other.
if (app.isPackaged && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
}

void app.whenReady().then(() => {
  setMenu();
  preferences.apply();
  stopDemoSite = serveDemoSite();
  createWindow();
  updateTray();
  void models.init();
  void dexter.init();
  void mcp.setEnabled(preferences.get().mcpServer);
  preferences.onChange(({ mcpServer }) => void mcp.setEnabled(mcpServer));
  app.on('activate', showWindow);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  stopDemoSite?.();
  void mcp.setEnabled(false);
  void models.dispose();
  // The Dexter server is a child process: never leave it running after the app.
  void dexter.dispose();
});

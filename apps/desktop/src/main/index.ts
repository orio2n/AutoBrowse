import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BaseWindow, Menu, nativeTheme, shell, WebContentsView } from 'electron';
import { IPC } from '../shared/ipc';
import { AgentRunner } from './agent-runner';
import { AutomationBrowser } from './automation-browser';
import { DexterService } from './dexter';
import { registerIpc } from './ipc';
import { PreferencesStore } from './preferences';
import { SecretVault } from './secrets';
import { ModelService } from './models';
import {
  automationsPath,
  dexterSettingsPath,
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
import { EncryptedStore } from './vault';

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
const automations = new AutomationStore(automationsPath());

function createWindow(): void {
  const window = new BaseWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'AutoBrowse',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1a18' : '#f5f4f0',
  });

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
  const browser = new AutomationBrowser();
  window.contentView.addChildView(ui);
  window.contentView.addChildView(browser.view);

  const layout = () => {
    const { width, height } = window.getContentBounds();
    ui.setBounds({ x: 0, y: 0, width, height });
  };
  layout();
  window.on('resize', layout);

  const agent = new AgentRunner(
    browser,
    models,
    dexter,
    sessions,
    automations,
    secrets,
    (event) => {
      if (!ui.webContents.isDestroyed()) ui.webContents.send(IPC.agentEvent, event);
    },
  );
  registerIpc(ui.webContents, {
    browser,
    models,
    dexter,
    sessions,
    automations,
    agent,
    preferences,
    secrets,
  });

  // Links in our own UI open in the user's default browser, never inside the app.
  ui.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  ui.webContents.on('will-navigate', (event) => event.preventDefault());

  const devServer = process.env.ELECTRON_RENDERER_URL;
  if (devServer) void ui.webContents.loadURL(devServer);
  else void ui.webContents.loadFile(join(here, '../renderer/index.html'));

  window.on('closed', () => {
    agent.stop();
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

void app.whenReady().then(() => {
  setMenu();
  preferences.apply();
  createWindow();
  void models.init();
  void dexter.init();
  app.on('activate', () => {
    if (BaseWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  void models.dispose();
  // The Dexter server is a child process: never leave it running after the app.
  void dexter.dispose();
});

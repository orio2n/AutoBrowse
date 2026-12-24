import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Where AutoBrowse keeps its data. Installed builds use the OS app-data folder. Development
 * builds keep everything in `<repo>/.dev-data` (git-ignored), so models downloaded while
 * developing are shared with the bench and easy to find or delete.
 */
export function dataDir(): string {
  if (process.env.AUTOBROWSE_DATA_DIR) return process.env.AUTOBROWSE_DATA_DIR;
  if (app.isPackaged) return app.getPath('userData');
  // apps/desktop/out/main → repository root
  return join(resolve(here, '../../../..'), '.dev-data');
}

export function modelsDir(): string {
  return process.env.AUTOBROWSE_MODELS_DIR ?? join(dataDir(), 'models');
}

export function settingsPath(): string {
  return join(dataDir(), 'settings.json');
}

/** Helper programs AutoBrowse installs on request, such as the Dexter server. */
export function runtimesDir(): string {
  return join(dataDir(), 'runtimes');
}

export function dexterSettingsPath(): string {
  return join(dataDir(), 'dexter.json');
}

export function sessionsPath(): string {
  return join(dataDir(), 'sessions.json');
}

export function automationsPath(): string {
  return join(dataDir(), 'automations.json');
}

/** The CSV rows automations run for, and their results, one file per automation. */
export function automationTablesDir(): string {
  return join(dataDir(), 'automation-tables');
}

/** Folders the user lets the agent use. */
export function connectorsPath(): string {
  return join(dataDir(), 'connectors.json');
}

/** The key other apps need to start runs over MCP, encrypted with the OS key store. */
export function mcpTokenPath(): string {
  return join(dataDir(), 'mcp-token.json');
}

/** API keys of cloud providers, encrypted with the OS key store. */
export function providerKeysPath(): string {
  return join(dataDir(), 'provider-keys.json');
}

/** Settings → theme and language. */
export function preferencesPath(): string {
  return join(dataDir(), 'preferences.json');
}

/** Names and sites of the user's secrets; their values are in `secret-values.json`, encrypted. */
export function secretsPath(): string {
  return join(dataDir(), 'secrets.json');
}

export function secretValuesPath(): string {
  return join(dataDir(), 'secret-values.json');
}

/** Sites and logins of the user's accounts; their passwords are in `account-passwords.json`, encrypted. */
export function accountsPath(): string {
  return join(dataDir(), 'accounts.json');
}

export function accountPasswordsPath(): string {
  return join(dataDir(), 'account-passwords.json');
}

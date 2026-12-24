import { nativeTheme } from 'electron';
import type { Preferences } from '../shared/ipc';
import { readJson, writeJson } from './store';

const DEFAULTS: Preferences = {
  theme: 'system',
  language: 'en',
  runInBackground: true,
  sitePauseSeconds: 2,
  rowPauseSeconds: 5,
  mcpServer: false,
};

/** Longer pauses between pages would look like a page that does not load. */
const MAX_SITE_PAUSE = 10;
const MAX_ROW_PAUSE = 600;

function seconds(value: unknown, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(0, value))
    : fallback;
}

/** App-wide preferences from Settings: theme, language, running in the background, pauses and MCP. */
export class PreferencesStore {
  private value: Preferences;
  private listeners = new Set<(value: Preferences) => void>();

  constructor(private readonly file: string) {
    const stored = readJson<Partial<Preferences>>(file, {});
    this.value = {
      theme: stored.theme === 'light' || stored.theme === 'dark' ? stored.theme : 'system',
      language: 'en',
      runInBackground: stored.runInBackground ?? DEFAULTS.runInBackground,
      sitePauseSeconds: seconds(stored.sitePauseSeconds, MAX_SITE_PAUSE, DEFAULTS.sitePauseSeconds),
      rowPauseSeconds: seconds(stored.rowPauseSeconds, MAX_ROW_PAUSE, DEFAULTS.rowPauseSeconds),
      mcpServer: stored.mcpServer === true,
    };
  }

  get(): Preferences {
    return { ...this.value };
  }

  set(patch: Partial<Preferences>): Preferences {
    if (patch.theme === 'system' || patch.theme === 'light' || patch.theme === 'dark') {
      this.value.theme = patch.theme;
    }
    if (typeof patch.runInBackground === 'boolean') {
      this.value.runInBackground = patch.runInBackground;
    }
    if (typeof patch.mcpServer === 'boolean') this.value.mcpServer = patch.mcpServer;
    const { sitePauseSeconds, rowPauseSeconds } = this.value;
    this.value.sitePauseSeconds = seconds(patch.sitePauseSeconds, MAX_SITE_PAUSE, sitePauseSeconds);
    this.value.rowPauseSeconds = seconds(patch.rowPauseSeconds, MAX_ROW_PAUSE, rowPauseSeconds);
    // English is the only language for now; others will come with translations.
    this.value.language = DEFAULTS.language;
    writeJson(this.file, this.value);
    this.apply();
    for (const listener of this.listeners) listener(this.get());
    return this.get();
  }

  onChange(listener: (value: Preferences) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The window frame and native controls follow the theme too. Call once the app is ready. */
  apply(): void {
    nativeTheme.themeSource = this.value.theme;
  }
}

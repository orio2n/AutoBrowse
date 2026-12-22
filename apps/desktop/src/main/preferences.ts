import { nativeTheme } from 'electron';
import type { Preferences } from '../shared/ipc';
import { readJson, writeJson } from './store';

const DEFAULTS: Preferences = { theme: 'system', language: 'en', runInBackground: true };

/** App-wide preferences from Settings: theme, language and running in the background. */
export class PreferencesStore {
  private value: Preferences;
  private listeners = new Set<(value: Preferences) => void>();

  constructor(private readonly file: string) {
    const stored = readJson<Partial<Preferences>>(file, {});
    this.value = {
      theme: stored.theme === 'light' || stored.theme === 'dark' ? stored.theme : 'system',
      language: 'en',
      runInBackground: stored.runInBackground ?? DEFAULTS.runInBackground,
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

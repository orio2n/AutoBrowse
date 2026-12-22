import { useEffect, useState } from 'react';
import type { AppInfo, Preferences, ThemeChoice } from '../../shared/ipc';
import { api } from './api';

const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

/** Apply the theme from Settings to the page, following the system when asked to. */
export function useTheme(): void {
  const [theme, setTheme] = useState<ThemeChoice>('system');
  useEffect(() => {
    void api.preferences().then((p) => setTheme(p.theme));
    return api.onPreferencesChanged((p) => setTheme(p.theme));
  }, []);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
}

export function SettingsView() {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    void api.preferences().then(setPreferences);
    void api.appInfo().then(setInfo);
    return api.onPreferencesChanged(setPreferences);
  }, []);

  return (
    <div className="page settings">
      <header className="section-header">
        <h2>Settings</h2>
      </header>

      <section>
        <h3>Appearance</h3>
        <div className="field" role="radiogroup" aria-label="Theme">
          <span className="label">Theme</span>
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={preferences?.theme === t.id}
              className={preferences?.theme === t.id ? 'segment selected' : 'segment'}
              onClick={() => void api.setPreferences({ theme: t.id })}
            >
              {t.label}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3>Language</h3>
        <div className="field">
          <label htmlFor="language" className="label">
            Interface
          </label>
          <select id="language" value={preferences?.language ?? 'en'} disabled>
            <option value="en">English</option>
          </select>
        </div>
        <p className="hint">
          More languages will come with translations. The agent already answers in the language your
          goal is written in.
        </p>
      </section>

      <section>
        <h3>About</h3>
        {info ? (
          <dl>
            <dt>AutoBrowse</dt>
            <dd>{info.version}</dd>
            <dt>Electron</dt>
            <dd>{info.electron}</dd>
            <dt>Chromium</dt>
            <dd>{info.chromium}</dd>
            <dt>Node.js</dt>
            <dd>{info.node}</dd>
            <dt>System</dt>
            <dd>{info.platform}</dd>
            <dt>Data folder</dt>
            <dd>{info.dataDir}</dd>
          </dl>
        ) : (
          <p className="hint">…</p>
        )}
        <p className="hint">
          Open source under the Apache-2.0 licence ·{' '}
          <a href="https://github.com/orio2n/AutoBrowse" target="_blank" rel="noreferrer">
            github.com/orio2n/AutoBrowse
          </a>
        </p>
      </section>
    </div>
  );
}

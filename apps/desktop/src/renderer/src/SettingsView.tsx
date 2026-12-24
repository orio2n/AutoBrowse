import { useEffect, useState, type FormEvent } from 'react';
import type { AppInfo, Preferences, SecretView, ThemeChoice } from '../../shared/ipc';
import { api } from './api';
import { readable } from './errors';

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

      <Secrets />

      <section>
        <h3>Background</h3>
        <label className="field">
          <input
            type="checkbox"
            checked={preferences?.runInBackground ?? true}
            onChange={(e) => void api.setPreferences({ runInBackground: e.target.checked })}
          />
          Keep AutoBrowse running in the tray when its window is closed, so scheduled automations
          and connected apps still work
        </label>
        <p className="hint">
          Only while an automation is scheduled, or Claude Code is on in Connectors. Quit from the
          tray icon's menu.
        </p>
      </section>

      <section>
        <h3>Pace</h3>
        <PauseField
          id="site-pause"
          label="Between two pages of a site"
          choices={[0, 1, 2, 5, 10]}
          value={preferences?.sitePauseSeconds}
          onChange={(sitePauseSeconds) => void api.setPreferences({ sitePauseSeconds })}
        />
        <PauseField
          id="row-pause"
          label="Between two rows of a CSV file"
          choices={[0, 5, 15, 30, 60, 300]}
          value={preferences?.rowPauseSeconds}
          onChange={(rowPauseSeconds) => void api.setPreferences({ rowPauseSeconds })}
        />
        <p className="hint">
          For runs only, to put less load on sites. When a site says that it gets too many requests,
          the run waits as long as it asks, up to 2 minutes, then stops if it still refuses.
        </p>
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

function PauseField({
  id,
  label,
  choices,
  value,
  onChange,
}: {
  id: string;
  label: string;
  choices: number[];
  value: number | undefined;
  onChange: (seconds: number) => void;
}) {
  const shown = value === undefined || choices.includes(value) ? choices : [...choices, value];
  return (
    <div className="field">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <select id={id} value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
        {shown.map((s) => (
          <option key={s} value={s}>
            {s === 0 ? 'No pause' : s < 120 ? `${s} s` : `${s / 60} min`}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Settings → Secrets: passwords the agent types without the model ever seeing them. */
function Secrets() {
  const [available, setAvailable] = useState(true);
  const [secrets, setSecrets] = useState<SecretView[]>([]);
  const [editing, setEditing] = useState<SecretView | 'new' | null>(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    void api.secrets().then((r) => {
      setAvailable(r.available);
      setSecrets(r.secrets);
    });
  }, []);

  const copy = (name: string) => {
    void navigator.clipboard.writeText(`{{secret:${name}}}`).then(() => {
      setCopied(name);
      setTimeout(() => setCopied(''), 1500);
    });
  };

  return (
    <section>
      <h3>Secrets</h3>
      <p className="hint">
        Codes and other values for the agent to type. To sign in to a site, add it in Accounts
        instead. Write <code>{'{{secret:name}}'}</code> in a goal: the model only sees that
        placeholder, the value is typed into the page only on the site you set, and a page that
        shows it is masked before the model or the history see it. Values are encrypted with your
        system's key store and never shown again.
      </p>
      {!available && (
        <p className="error-text">
          This system offers no encrypted storage, so secrets cannot be kept.
        </p>
      )}
      {secrets.length > 0 && (
        <ul className="secrets">
          {secrets.map((secret) => (
            <li key={secret.name} className="row">
              <code className="grow">{`{{secret:${secret.name}}}`}</code>
              <span className="hint">{secret.site ?? 'any site, asks each time'}</span>
              <button type="button" className="small" onClick={() => copy(secret.name)}>
                {copied === secret.name ? 'Copied' : 'Copy'}
              </button>
              <button type="button" className="small" onClick={() => setEditing(secret)}>
                Edit
              </button>
              <button
                type="button"
                className="small"
                onClick={() => {
                  if (confirm(`Delete the secret "${secret.name}"?`)) {
                    void api.deleteSecret(secret.name).then(setSecrets);
                  }
                }}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <SecretForm
          secret={editing === 'new' ? undefined : editing}
          onSaved={(list) => {
            setSecrets(list);
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <button
          type="button"
          className="small"
          disabled={!available}
          onClick={() => setEditing('new')}
        >
          + Add a secret
        </button>
      )}
    </section>
  );
}

function SecretForm({
  secret,
  onSaved,
  onCancel,
}: {
  secret?: SecretView;
  onSaved: (secrets: SecretView[]) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(secret?.name ?? '');
  const [site, setSite] = useState(secret?.site ?? '');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      onSaved(await api.saveSecret({ name, site, ...(value ? { value } : {}) }));
    } catch (e) {
      setError(readable(e));
    }
  };

  return (
    <form className="card provider-form" onSubmit={save}>
      <label>
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="instagram"
          disabled={Boolean(secret)}
          required
          spellCheck={false}
        />
      </label>
      <label>
        Site where it may be typed
        <input
          value={site}
          onChange={(e) => setSite(e.target.value)}
          placeholder="instagram.com (empty: the agent asks you each time)"
          spellCheck={false}
        />
      </label>
      <label>
        Value
        <input
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={secret ? 'Stored. Type a new value to replace it.' : ''}
          required={!secret}
          autoComplete="new-password"
        />
      </label>
      {error && <p className="error-text">{error}</p>}
      <div className="row">
        <button type="submit">Save</button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

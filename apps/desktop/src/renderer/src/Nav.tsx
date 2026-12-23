import type { ReactNode } from 'react';

export type Section =
  'browser' | 'models' | 'sessions' | 'automations' | 'accounts' | 'connectors' | 'settings';

const ICONS: Record<Section, ReactNode> = {
  browser: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" />
    </svg>
  ),
  models: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
      <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
    </svg>
  ),
  sessions: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M4 12a8 8 0 1 0 2.4-5.7" />
      <path d="M4 4v4h4M12 8v4l3 2" />
    </svg>
  ),
  automations: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M13 3L5 13h6l-1 8 8-10h-6z" />
    </svg>
  ),
  accounts: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <circle cx="8" cy="15" r="4.5" />
      <path d="M11.2 11.8L20 3M16 7l3 3" />
    </svg>
  ),
  connectors: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
    </svg>
  ),
};

export const SECTIONS: { id: Section; label: string; hint: string }[] = [
  { id: 'browser', label: 'Browser', hint: 'Run a goal in the browser (Ctrl+1)' },
  { id: 'models', label: 'Models', hint: 'Download and choose models (Ctrl+2)' },
  { id: 'sessions', label: 'Sessions', hint: 'Every goal you ran (Ctrl+3)' },
  { id: 'automations', label: 'Automations', hint: 'Saved goals to run again (Ctrl+4)' },
  { id: 'accounts', label: 'Accounts', hint: 'Sites the browser signs in to (Ctrl+5)' },
  { id: 'connectors', label: 'Connectors', hint: 'Folders the agent may use (Ctrl+6)' },
  { id: 'settings', label: 'Settings', hint: 'Theme, secrets and version (Ctrl+7)' },
];

/** The app's main navigation: a narrow bar of sections, like a taskbar. */
export function Nav({
  section,
  onSelect,
  running,
  modelStatus,
}: {
  section: Section;
  onSelect: (section: Section) => void;
  /** A goal is running: the Browser item shows it from any section. */
  running: boolean;
  modelStatus: 'none' | 'idle' | 'loading' | 'ready' | 'error';
}) {
  return (
    <nav className="nav" aria-label="Sections">
      <div className="nav-logo" title="AutoBrowse">
        <img src="./logo.svg" alt="AutoBrowse" width={34} height={34} />
      </div>
      {SECTIONS.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`nav-item ${section === item.id ? 'selected' : ''} ${item.id === 'settings' ? 'bottom' : ''}`}
          aria-current={section === item.id ? 'page' : undefined}
          title={item.hint}
          onClick={() => onSelect(item.id)}
        >
          {ICONS[item.id]}
          <span>{item.label}</span>
          {item.id === 'browser' && running && (
            <span className="nav-dot running" aria-label="running" />
          )}
          {item.id === 'models' && modelStatus !== 'ready' && modelStatus !== 'idle' && (
            <span className={`nav-dot ${modelStatus}`} aria-label={`model ${modelStatus}`} />
          )}
        </button>
      ))}
    </nav>
  );
}

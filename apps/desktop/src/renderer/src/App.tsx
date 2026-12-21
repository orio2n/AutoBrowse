import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { BrowserState, ModelsState } from '../../shared/ipc';
import { AgentPanel } from './AgentPanel';
import { api } from './api';
import { CommandsPanel } from './CommandsPanel';
import { ModelsPanel } from './ModelsPanel';

type Tab = 'agent' | 'models' | 'commands';

const TABS: { id: Tab; label: string }[] = [
  { id: 'agent', label: 'Agent' },
  { id: 'models', label: 'Models' },
  { id: 'commands', label: 'Commands' },
];

export function App() {
  const [tab, setTab] = useState<Tab>('agent');
  const [models, setModels] = useState<ModelsState | null>(null);
  const [browser, setBrowser] = useState<BrowserState>({
    url: '',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
  });
  const [address, setAddress] = useState('');
  const [pageVersion, setPageVersion] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);

  // Keep the embedded browser exactly over the viewport area.
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const report = () => {
      const r = element.getBoundingClientRect();
      api.setBrowserBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    window.addEventListener('resize', report);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
    };
  }, []);

  useEffect(
    () =>
      api.onBrowserState((state) => {
        setBrowser((previous) => {
          if (previous.loading && !state.loading) setPageVersion((v) => v + 1);
          return state;
        });
        setAddress((current) =>
          document.activeElement?.id === 'address' || state.url.startsWith('data:')
            ? current
            : state.url,
        );
      }),
    [],
  );

  useEffect(() => {
    const unsubscribe = api.onModelsChanged(setModels);
    void api.modelsState().then((state) => setModels((current) => current ?? state));
    return unsubscribe;
  }, []);

  // First run: nothing installed yet, so start on the Models tab.
  const firstRun =
    models !== null &&
    !models.active &&
    !models.catalog.some((m) => m.installed) &&
    models.others.length === 0;
  useEffect(() => {
    if (firstRun) setTab('models');
  }, [firstRun]);

  const onNavigate = async (event: FormEvent) => {
    event.preventDefault();
    if (!address.trim()) return;
    (document.activeElement as HTMLElement | null)?.blur();
    await api.navigate(address).catch(() => undefined);
    setPageVersion((v) => v + 1);
  };

  return (
    <div className="app">
      <aside className="panel">
        <header className="brand">
          <span className="logo" aria-hidden>
            ▸▸
          </span>
          <h1>AutoBrowse</h1>
          <nav className="tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={tab === t.id ? 'tab selected' : 'tab'}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </header>
        <div className="tab-body" hidden={tab !== 'agent'}>
          <AgentPanel models={models} onOpenModels={() => setTab('models')} />
        </div>
        <div className="tab-body scroll" hidden={tab !== 'models'}>
          <ModelsPanel state={models} />
        </div>
        <div className="tab-body" hidden={tab !== 'commands'}>
          <CommandsPanel pageVersion={pageVersion} />
        </div>
      </aside>

      <main className="browser">
        <form className="toolbar" onSubmit={onNavigate}>
          <button
            type="button"
            aria-label="Back"
            disabled={!browser.canGoBack}
            onClick={() => void api.goBack()}
          >
            ←
          </button>
          <button
            type="button"
            aria-label="Forward"
            disabled={!browser.canGoForward}
            onClick={() => void api.goForward()}
          >
            →
          </button>
          <button type="button" aria-label="Reload" onClick={() => void api.reload()}>
            {browser.loading ? '×' : '↻'}
          </button>
          <input
            id="address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Type an address, e.g. wikipedia.org"
            aria-label="Address"
            spellCheck={false}
          />
        </form>
        <div className="viewport" ref={viewport}>
          <p className="hint">The page opens here.</p>
        </div>
      </main>
    </div>
  );
}

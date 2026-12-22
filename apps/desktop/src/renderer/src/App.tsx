import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { BrowserState, ModelsState } from '../../shared/ipc';
import { AgentPanel } from './AgentPanel';
import { api } from './api';
import { AutomationsView } from './AutomationsView';
import { CommandsPanel } from './CommandsPanel';
import { ModelsPanel } from './ModelsPanel';
import { Nav, SECTIONS, type Section } from './Nav';
import { SessionsView } from './SessionsView';
import { SettingsView, useTheme } from './SettingsView';

type PanelTab = 'agent' | 'console';

export function App() {
  const [section, setSection] = useState<Section>('browser');
  const [tab, setTab] = useState<PanelTab>('agent');
  const [models, setModels] = useState<ModelsState | null>(null);
  const [running, setRunning] = useState(false);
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
  useTheme();

  // Keep the embedded browser exactly over the viewport area. In other sections the viewport is
  // hidden, its box is empty, and so is the browser's: it disappears until the user comes back.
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
  }, [section]);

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

  useEffect(
    () =>
      api.onAgentEvent((event) => {
        if (event.type === 'started') setRunning(true);
        if (event.type === 'finished') setRunning(false);
        // A run (often a scheduled one) waits for the user: show where to answer.
        if (event.type === 'request') {
          setSection('browser');
          setTab('agent');
        }
      }),
    [],
  );

  // Ctrl+1…5 switch sections, like tabs in a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const index = Number(e.key) - 1;
      const target = SECTIONS[index];
      if (target) {
        e.preventDefault();
        setSection(target.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onNavigate = async (event: FormEvent) => {
    event.preventDefault();
    if (!address.trim()) return;
    (document.activeElement as HTMLElement | null)?.blur();
    await api.navigate(address).catch(() => undefined);
    setPageVersion((v) => v + 1);
  };

  const showBrowser = () => {
    setSection('browser');
    setTab('agent');
  };
  const runGoal = (goal: string, startUrl?: string) => {
    showBrowser();
    void api.runGoal(goal, startUrl ? { startUrl } : {});
  };

  const ready = models?.active?.status === 'ready' || models?.active?.status === 'idle';

  return (
    <div className="app">
      <Nav
        section={section}
        onSelect={setSection}
        running={running}
        modelStatus={models?.active?.status ?? 'none'}
      />

      <div className="section browser-section" hidden={section !== 'browser'}>
        <aside className="panel">
          <nav className="tabs" role="tablist" aria-label="Side panel">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'agent'}
              className={tab === 'agent' ? 'tab selected' : 'tab'}
              onClick={() => setTab('agent')}
            >
              Agent
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'console'}
              className={tab === 'console' ? 'tab selected' : 'tab'}
              onClick={() => setTab('console')}
              title="Drive the page by hand with commands"
            >
              Console
            </button>
          </nav>
          <div className="tab-body" hidden={tab !== 'agent'}>
            <AgentPanel
              models={models}
              onOpenModels={() => setSection('models')}
              onOpenAutomations={() => setSection('automations')}
              onOpenSettings={() => setSection('settings')}
            />
          </div>
          <div className="tab-body" hidden={tab !== 'console'}>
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

      <div className="section scroll" hidden={section !== 'models'}>
        <div className="page">
          <header className="section-header">
            <h2>Models</h2>
          </header>
          <ModelsPanel state={models} />
        </div>
      </div>

      <div className="section" hidden={section !== 'sessions'}>
        <SessionsView onRunGoal={runGoal} onOpenAutomations={() => setSection('automations')} />
      </div>

      <div className="section scroll" hidden={section !== 'automations'}>
        <AutomationsView onRun={showBrowser} ready={ready} />
      </div>

      <div className="section scroll" hidden={section !== 'settings'}>
        <SettingsView />
      </div>
    </div>
  );
}

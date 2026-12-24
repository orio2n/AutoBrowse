import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AccountView,
  BrowserState,
  ModelsState,
  RecordedAutomationView,
  RecorderView,
} from '../../shared/ipc';
import { AccountsView } from './AccountsView';
import { AgentPanel } from './AgentPanel';
import { api } from './api';
import { AutomationsView } from './AutomationsView';
import { ConnectorsView } from './ConnectorsView';
import { CommandsPanel } from './CommandsPanel';
import { readable } from './errors';
import { ModelsPanel } from './ModelsPanel';
import { Nav, SECTIONS, type Section } from './Nav';
import { RecorderPanel } from './RecorderPanel';
import { SessionsView } from './SessionsView';
import { SettingsView, useTheme } from './SettingsView';

type PanelTab = 'agent' | 'console';

export function App() {
  const [section, setSection] = useState<Section>('automations');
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
  const lastUrl = useRef('');
  const [pageVersion, setPageVersion] = useState(0);
  /** A goal started from another section, for the user to finish typing. */
  const [goalDraft, setGoalDraft] = useState<{ text: string } | null>(null);
  /** Above the page: a sign-in started from Accounts, or why a recording did not work. */
  const [notice, setNotice] = useState<{ tone: 'busy' | 'ok' | 'error'; text: string } | null>(
    null,
  );
  const [recorder, setRecorder] = useState<RecorderView>({
    recording: false,
    blocks: [],
    notes: [],
    full: false,
  });
  const [savingRecording, setSavingRecording] = useState(false);
  /** What was just recorded, for the user to check. */
  const [recorded, setRecorded] = useState<RecordedAutomationView | null>(null);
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
        // The start page has no address to show. It keeps one being typed there.
        const home = state.url.startsWith('data:');
        const arrived = state.url !== lastUrl.current;
        lastUrl.current = state.url;
        setAddress((current) =>
          document.activeElement?.id === 'address' || (home && !arrived)
            ? current
            : home
              ? ''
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

  useEffect(() => {
    const unsubscribe = api.onRecorderChanged(setRecorder);
    void api.recorderState().then(setRecorder);
    return unsubscribe;
  }, []);

  useEffect(
    () =>
      api.onAgentEvent((event) => {
        if (event.type === 'started') {
          setRunning(true);
          setNotice(null);
        }
        if (event.type === 'finished') setRunning(false);
        // A run (often a scheduled one) waits for the user: show where to answer.
        if (event.type === 'request') {
          setSection('browser');
          setTab('agent');
        }
      }),
    [],
  );

  // Ctrl+1…7 switch sections, like tabs in a browser.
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

  /** Show the browser while it signs in: a code or a CAPTCHA is for the user to complete there. */
  const signInNow = async (account: AccountView) => {
    showBrowser();
    setNotice({ tone: 'busy', text: `Signing in to ${account.label}…` });
    try {
      const result = await api.signInAccount(account.id);
      setNotice({ tone: result.ok ? 'ok' : 'error', text: result.message });
    } catch (e) {
      setNotice({ tone: 'error', text: readable(e) });
    }
  };

  /** Let the user do a task in the browser, to have it done again. */
  const startRecording = async () => {
    showBrowser();
    setNotice(null);
    try {
      await api.startRecording();
    } catch (e) {
      setNotice({ tone: 'error', text: readable(e) });
    }
  };
  const finishRecording = async () => {
    setSavingRecording(true);
    try {
      const made = await api.finishRecording();
      if (made) {
        setRecorded(made);
        setSection('automations');
      } else setNotice({ tone: 'error', text: 'Nothing was done in the page: nothing to save.' });
    } catch (e) {
      setNotice({ tone: 'error', text: readable(e) });
    } finally {
      setSavingRecording(false);
    }
  };

  const ready = models?.active?.status === 'ready' || models?.active?.status === 'idle';

  return (
    <div className="app">
      <Nav
        section={section}
        onSelect={setSection}
        running={running || recorder.recording}
        modelStatus={models?.active?.status ?? 'none'}
      />

      <div className="section browser-section" hidden={section !== 'browser'}>
        <aside className="panel">
          {recorder.recording ? (
            <RecorderPanel
              recorder={recorder}
              busy={savingRecording}
              onFinish={() => void finishRecording()}
              onCancel={() => void api.cancelRecording()}
            />
          ) : (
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
          )}
          <div className="tab-body" hidden={recorder.recording || tab !== 'agent'}>
            <AgentPanel
              models={models}
              onOpenModels={() => setSection('models')}
              onOpenAutomations={() => setSection('automations')}
              onOpenAccounts={() => setSection('accounts')}
              onOpenSettings={() => setSection('settings')}
              onOpenConnectors={() => setSection('connectors')}
              draft={goalDraft}
            />
          </div>
          <div className="tab-body" hidden={recorder.recording || tab !== 'console'}>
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
            <button
              type="button"
              aria-label="Home"
              title="Home: leave the website"
              onClick={() => void api.goHome()}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M3 11 12 3l9 8M5.5 9.5V20h13V9.5M10 20v-6h4v6" />
              </svg>
            </button>
            <input
              id="address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Type an address, e.g. wikipedia.org"
              aria-label="Address"
              spellCheck={false}
            />
            <button
              type="button"
              className={recorder.recording ? 'record on' : 'record'}
              disabled={running || savingRecording}
              title={
                recorder.recording
                  ? 'Stop, and save what you did as an automation'
                  : 'Do a task yourself in the page, and have it done again'
              }
              onClick={() => void (recorder.recording ? finishRecording() : startRecording())}
            >
              <span className="record-dot" aria-hidden />
              {recorder.recording ? 'Stop' : 'Record'}
            </button>
          </form>
          {notice && (
            <div className={`browser-notice ${notice.tone}`} role="status">
              <span className="grow">{notice.text}</span>
              {notice.tone !== 'busy' && (
                <button type="button" className="secondary" onClick={() => setNotice(null)}>
                  Close
                </button>
              )}
            </div>
          )}
          <div className="viewport" ref={viewport}>
            <p className="hint">The page opens here.</p>
          </div>
        </main>
      </div>

      <div className="section scroll" hidden={section !== 'models'}>
        <div className="page wide">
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
        <AutomationsView
          models={models}
          ready={ready}
          onRun={showBrowser}
          onOpenModels={() => setSection('models')}
          onRecord={() => void startRecording()}
          recorded={recorded}
        />
      </div>

      <div className="section scroll" hidden={section !== 'accounts'}>
        <AccountsView onSignIn={(account) => void signInNow(account)} />
      </div>

      <div className="section scroll" hidden={section !== 'connectors'}>
        <ConnectorsView
          onUse={(text) => {
            setGoalDraft({ text });
            showBrowser();
          }}
        />
      </div>

      <div className="section scroll" hidden={section !== 'settings'}>
        <SettingsView />
      </div>
    </div>
  );
}

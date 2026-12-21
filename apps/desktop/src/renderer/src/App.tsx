import {
  COMMAND_HELP,
  CommandError,
  parseCommand,
  type Action,
  type Gate,
} from '@autobrowse/agent';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { BrowserState, ModelServerView, SnapshotView } from '../../shared/ipc';

const api = window.autobrowse;

type LogEntry =
  | { id: number; kind: 'info'; text: string }
  | { id: number; kind: 'result'; command: string; ok: boolean; text: string }
  | {
      id: number;
      kind: 'confirm';
      command: string;
      action: Action;
      gate: Gate;
      description: string;
    };

const GATE_TITLES: Record<Gate['kind'], string> = {
  submit: 'This may submit a form',
  download: 'This may download a file',
  irreversible: 'This may not be reversible',
  'off-allowlist': 'This leaves the allowed sites',
};

/** Omit that keeps each member of the union separate. */
type NewLogEntry = LogEntry extends infer E ? (E extends LogEntry ? Omit<E, 'id'> : never) : never;

let nextId = 1;

export function App() {
  const [browser, setBrowser] = useState<BrowserState>({
    url: '',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
  });
  const [address, setAddress] = useState('');
  const [command, setCommand] = useState('');
  const [log, setLog] = useState<LogEntry[]>([
    {
      id: nextId++,
      kind: 'info',
      text: 'Open a page, then drive it with commands. Type "help" for the list.',
    },
  ]);
  const [snapshot, setSnapshot] = useState<SnapshotView | null>(null);
  const [servers, setServers] = useState<ModelServerView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);

  const addLog = useCallback((entry: NewLogEntry) => {
    setLog((entries) => [...entries, { ...entry, id: nextId++ } as LogEntry]);
  }, []);

  const refreshSnapshot = useCallback(async () => {
    try {
      setSnapshot(await api.snapshot());
    } catch (error) {
      addLog({ kind: 'info', text: `Could not read the page: ${String(error)}` });
    }
  }, [addLog]);

  const detectServers = useCallback(async () => {
    setServers(null);
    setServers(await api.detectModelServers());
  }, []);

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
          if (previous.loading && !state.loading) void refreshSnapshot();
          return state;
        });
        setAddress((current) => (document.activeElement?.id === 'address' ? current : state.url));
      }),
    [refreshSnapshot],
  );

  useEffect(() => {
    void detectServers();
  }, [detectServers]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'end' });
  }, [log]);

  const run = async (commandText: string, action: Action, confirmed = false) => {
    setBusy(true);
    try {
      const result = await api.act(action, { confirmed });
      if (result.status === 'needs-confirmation') {
        addLog({
          kind: 'confirm',
          command: commandText,
          action,
          gate: result.gate,
          description: result.description,
        });
      } else {
        addLog({ kind: 'result', command: commandText, ok: result.ok, text: result.message });
        await refreshSnapshot();
      }
    } finally {
      setBusy(false);
    }
  };

  const onCommand = async (event: FormEvent) => {
    event.preventDefault();
    const text = command.trim();
    if (!text) return;
    setCommand('');
    if (text === 'help') {
      addLog({ kind: 'info', text: COMMAND_HELP });
      return;
    }
    let action: Action;
    try {
      action = parseCommand(text);
    } catch (error) {
      addLog({
        kind: 'result',
        command: text,
        ok: false,
        text: error instanceof CommandError ? error.message : String(error),
      });
      return;
    }
    await run(text, action);
  };

  const answerGate = async (entry: Extract<LogEntry, { kind: 'confirm' }>, allow: boolean) => {
    setLog((entries) => entries.filter((e) => e.id !== entry.id));
    if (allow) {
      await run(entry.command, entry.action, true);
    } else {
      addLog({ kind: 'result', command: entry.command, ok: false, text: 'Cancelled' });
    }
  };

  const onNavigate = async (event: FormEvent) => {
    event.preventDefault();
    if (!address.trim()) return;
    (document.activeElement as HTMLElement | null)?.blur();
    try {
      await api.navigate(address);
    } catch (error) {
      addLog({ kind: 'info', text: String(error) });
    }
    await refreshSnapshot();
  };

  return (
    <div className="app">
      <aside className="panel">
        <header className="brand">
          <span className="logo" aria-hidden>
            ▸▸
          </span>
          <h1>AutoBrowse</h1>
          <span className="badge">M0 preview</span>
        </header>

        <section className="card">
          <label htmlFor="goal" className="label">
            Goal
          </label>
          <textarea
            id="goal"
            rows={3}
            placeholder="Describe what you want done, e.g. “Find the opening hours of the city library”"
          />
          <div className="row">
            <button type="button" disabled title="The agent arrives in milestone M1">
              Plan and run
            </button>
            <span className="hint">The agent arrives in M1. Use commands below meanwhile.</span>
          </div>
        </section>

        <section className="card grow">
          <div className="label">Commands</div>
          <div className="log" aria-live="polite">
            {log.map((entry) => (
              <LogLine key={entry.id} entry={entry} onAnswer={answerGate} />
            ))}
            <div ref={logEnd} />
          </div>
          <form onSubmit={onCommand} className="row">
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="click 3 · submit 7 cats · press Enter · help"
              aria-label="Command"
              disabled={busy}
              spellCheck={false}
            />
          </form>
        </section>

        <section className="card snapshot">
          <div className="row">
            <span className="label">What the model sees</span>
            {snapshot && (
              <span className="hint">
                {snapshot.elementCount} elements · ~{snapshot.tokens} tokens
              </span>
            )}
            <button type="button" className="small" onClick={() => void refreshSnapshot()}>
              Refresh
            </button>
          </div>
          <pre>{snapshot?.text ?? 'Open a page to see its snapshot.'}</pre>
        </section>

        <footer className="card">
          <div className="row">
            <span className="label">Local model servers</span>
            <button type="button" className="small" onClick={() => void detectServers()}>
              Detect
            </button>
          </div>
          {servers === null ? (
            <p className="hint">Looking for Atomic Chat, Ollama, LM Studio and llama-server…</p>
          ) : servers.length === 0 ? (
            <p className="hint">
              None running. Start Atomic Chat, Ollama, LM Studio or llama-server, then press Detect.
            </p>
          ) : (
            <ul className="servers">
              {servers.map((s) => (
                <li key={s.id}>
                  <strong>{s.label}</strong> · {s.models.length} model
                  {s.models.length === 1 ? '' : 's'}
                  <span className="hint"> {s.models.slice(0, 3).join(', ')}</span>
                </li>
              ))}
            </ul>
          )}
        </footer>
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

function LogLine({
  entry,
  onAnswer,
}: {
  entry: LogEntry;
  onAnswer: (entry: Extract<LogEntry, { kind: 'confirm' }>, allow: boolean) => void;
}) {
  if (entry.kind === 'info') return <pre className="entry info">{entry.text}</pre>;
  if (entry.kind === 'confirm') {
    return (
      <div className="entry confirm" role="alertdialog" aria-label={GATE_TITLES[entry.gate.kind]}>
        <strong>{GATE_TITLES[entry.gate.kind]}</strong>
        <div>{entry.description}</div>
        <div className="hint">{entry.gate.reason}</div>
        <div className="row">
          <button type="button" onClick={() => onAnswer(entry, true)}>
            Allow once
          </button>
          <button type="button" className="secondary" onClick={() => onAnswer(entry, false)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className={`entry ${entry.ok ? 'ok' : 'error'}`}>
      <code>{entry.command}</code>
      <span>{entry.text}</span>
    </div>
  );
}

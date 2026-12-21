import { COMMAND_HELP, CommandError, parseCommand } from '@autobrowse/agent/commands';
import type { Action, Gate } from '@autobrowse/agent';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { SnapshotView } from '../../shared/ipc';
import { api } from './api';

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

/** Omit that keeps each member of the union separate. */
type NewLogEntry = LogEntry extends infer E ? (E extends LogEntry ? Omit<E, 'id'> : never) : never;

let nextId = 1;

/** Drive the page by hand, and see what the model sees. Useful to debug the agent. */
export function CommandsPanel({ pageVersion }: { pageVersion: number }) {
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([
    { id: nextId++, kind: 'info', text: 'Drive the page yourself: click 3, submit 7 cats, help' },
  ]);
  const [snapshot, setSnapshot] = useState<SnapshotView | null>(null);
  const logEnd = useRef<HTMLDivElement>(null);

  const addLog = useCallback((entry: NewLogEntry) => {
    setLog((entries) => [...entries, { ...entry, id: nextId++ } as LogEntry]);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setSnapshot(await api.snapshot());
    } catch (error) {
      addLog({ kind: 'info', text: `Could not read the page: ${String(error)}` });
    }
  }, [addLog]);

  useEffect(() => {
    void refresh();
  }, [pageVersion, refresh]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'end' });
  }, [log]);

  const run = async (text: string, action: Action, confirmed = false) => {
    setBusy(true);
    try {
      const result = await api.act(action, { confirmed });
      if (result.status === 'needs-confirmation') {
        addLog({
          kind: 'confirm',
          command: text,
          action,
          gate: result.gate,
          description: result.description,
        });
      } else {
        addLog({ kind: 'result', command: text, ok: result.ok, text: result.message });
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const text = command.trim();
    if (!text) return;
    setCommand('');
    if (text === 'help') {
      addLog({ kind: 'info', text: COMMAND_HELP });
      return;
    }
    try {
      await run(text, parseCommand(text));
    } catch (error) {
      addLog({
        kind: 'result',
        command: text,
        ok: false,
        text: error instanceof CommandError ? error.message : String(error),
      });
    }
  };

  const answer = async (entry: Extract<LogEntry, { kind: 'confirm' }>, allow: boolean) => {
    setLog((entries) => entries.filter((e) => e.id !== entry.id));
    if (allow) await run(entry.command, entry.action, true);
    else addLog({ kind: 'result', command: entry.command, ok: false, text: 'Cancelled' });
  };

  return (
    <div className="commands">
      <section className="card grow">
        <div className="label">Commands</div>
        <div className="log">
          {log.map((entry) =>
            entry.kind === 'info' ? (
              <pre key={entry.id} className="entry info">
                {entry.text}
              </pre>
            ) : entry.kind === 'confirm' ? (
              <div
                key={entry.id}
                className="entry confirm"
                role="alertdialog"
                aria-label={entry.gate.reason}
              >
                <strong>{entry.gate.reason}</strong>
                <div>{entry.description}</div>
                <div className="row">
                  <button type="button" onClick={() => void answer(entry, true)}>
                    Allow once
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void answer(entry, false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div key={entry.id} className={`entry ${entry.ok ? 'ok' : 'error'}`}>
                <code>{entry.command}</code>
                <span>{entry.text}</span>
              </div>
            ),
          )}
          <div ref={logEnd} />
        </div>
        <form onSubmit={onSubmit} className="row">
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
          <button type="button" className="small" onClick={() => void refresh()}>
            Refresh
          </button>
        </div>
        <pre>{snapshot?.text ?? 'Open a page to see its snapshot.'}</pre>
      </section>
    </div>
  );
}

import { COMMANDS, CommandError, parseCommand, type CommandInfo } from '@autobrowse/agent/commands';
import type { Action, Gate } from '@autobrowse/agent';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type { SnapshotView } from '../../shared/ipc';
import { api } from './api';

type LogEntry =
  | { id: number; kind: 'info'; text: string }
  | { id: number; kind: 'help' }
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

/** One line of the snapshot, split so the UI can colour it and act on its element. */
interface SnapshotLine {
  index: number;
  depth: number;
  ref?: number;
  role: string;
  name?: string;
  rest: string;
  /** "… 12 lines above the visible part" and similar. */
  marker: boolean;
  raw: string;
}

// "  [12] link "About us" (focused)", "heading 2 "Prices"": indent, ref, role, level, name, rest.
const LINE = /^( *)(?:\[(\d+)\] )?(\S+)(?: (\d+))?(?: ("(?:[^"\\]|\\.)*"))?(.*)$/;

export function parseSnapshotLine(raw: string, index: number): SnapshotLine {
  const trimmed = raw.trimStart();
  const depth = (raw.length - trimmed.length) / 2;
  if (trimmed.startsWith('…') || trimmed.startsWith('Page:') || trimmed.startsWith('Behind ')) {
    return { index, depth, role: '', rest: trimmed, marker: true, raw };
  }
  const match = LINE.exec(raw);
  if (!match) return { index, depth, role: '', rest: trimmed, marker: false, raw };
  const [, , ref, baseRole = '', level, name, rest = ''] = match;
  const role = level ? `${baseRole} ${level}` : baseRole;
  let decoded: string | undefined;
  if (name) {
    try {
      decoded = JSON.parse(name) as string;
    } catch {
      decoded = name;
    }
  }
  return {
    index,
    depth,
    ...(ref ? { ref: Number(ref) } : {}),
    role,
    ...(decoded !== undefined ? { name: decoded } : {}),
    rest,
    marker: false,
    raw,
  };
}

const CLICKABLE = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
]);
const TYPABLE = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

/** The commands that make sense for an element, as text to put in the command box. */
function quickActions(line: SnapshotLine): { label: string; command: string; run: boolean }[] {
  if (line.ref === undefined) return [];
  const ref = line.ref;
  const actions: { label: string; command: string; run: boolean }[] = [];
  if (CLICKABLE.has(line.role))
    actions.push({ label: 'Click', command: `click ${ref}`, run: true });
  if (TYPABLE.has(line.role)) {
    actions.push({ label: 'Type…', command: `type ${ref} `, run: false });
    actions.push({ label: 'Submit…', command: `submit ${ref} `, run: false });
  }
  if (line.role === 'combobox' || line.role === 'listbox') {
    actions.push({ label: 'Choose…', command: `select ${ref} `, run: false });
  }
  if (actions.length === 0) actions.push({ label: 'Click', command: `click ${ref}`, run: true });
  return actions;
}

/** Drive the page by hand, and see exactly what the model sees. Useful to debug the agent. */
export function CommandsPanel({ pageVersion }: { pageVersion: number }) {
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<SnapshotView | null>(null);
  const [filter, setFilter] = useState('');
  const [interactiveOnly, setInteractiveOnly] = useState(false);
  const [copied, setCopied] = useState(false);
  const logEnd = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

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

  const lines = useMemo(
    () => (snapshot?.text ?? '').split('\n').map((raw, i) => parseSnapshotLine(raw, i)),
    [snapshot],
  );
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return lines.filter(
      (line) =>
        (!interactiveOnly || line.ref !== undefined) &&
        (!needle || line.raw.toLowerCase().includes(needle)),
    );
  }, [lines, filter, interactiveOnly]);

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
      input.current?.focus();
    }
  };

  const execute = async (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    setCommand('');
    setHistoryIndex(null);
    setHistory((h) => (h.at(-1) === text ? h : [...h, text]).slice(-50));
    if (text === 'help') {
      addLog({ kind: 'help' });
      return;
    }
    if (text === 'clear') {
      setLog([]);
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

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void execute(command);
  };

  /** ↑/↓ walk the history; Tab completes the command name. */
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowUp' && history.length > 0) {
      event.preventDefault();
      const next = historyIndex === null ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      setCommand(history[next] ?? '');
    } else if (event.key === 'ArrowDown' && historyIndex !== null) {
      event.preventDefault();
      const next = historyIndex + 1;
      if (next >= history.length) {
        setHistoryIndex(null);
        setCommand('');
      } else {
        setHistoryIndex(next);
        setCommand(history[next] ?? '');
      }
    } else if (event.key === 'Tab' && /^\S+$/.test(command)) {
      const matches = [...COMMANDS.map((c) => c.verb), 'help', 'clear'].filter((v) =>
        v.startsWith(command.toLowerCase()),
      );
      if (matches.length === 1) {
        event.preventDefault();
        setCommand(`${matches[0]} `);
      }
    }
  };

  const prefill = (text: string) => {
    setCommand(text);
    input.current?.focus();
  };

  const answer = async (entry: Extract<LogEntry, { kind: 'confirm' }>, allow: boolean) => {
    setLog((entries) => entries.filter((e) => e.id !== entry.id));
    if (allow) await run(entry.command, entry.action, true);
    else addLog({ kind: 'result', command: entry.command, ok: false, text: 'Cancelled' });
  };

  const verb = command.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const hint: CommandInfo | undefined = command.includes(' ')
    ? COMMANDS.find((c) => c.verb === verb)
    : undefined;

  return (
    <div className="commands">
      <section className="card snapshot grow" aria-label="What the model sees">
        <div className="row">
          <span className="label grow">What the model sees</span>
          {snapshot && (
            <span className="hint small">
              {snapshot.elementCount} elements · ~{snapshot.tokens.toLocaleString()} tokens
            </span>
          )}
        </div>
        <div className="row snapshot-tools">
          <input
            className="grow"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter lines…"
            aria-label="Filter the snapshot"
            spellCheck={false}
          />
          <button
            type="button"
            className={interactiveOnly ? 'segment small selected' : 'segment small'}
            aria-pressed={interactiveOnly}
            title="Show only the elements the agent can act on"
            onClick={() => setInteractiveOnly((v) => !v)}
          >
            [n] only
          </button>
          <button
            type="button"
            className="small"
            disabled={!snapshot}
            onClick={() => {
              if (!snapshot) return;
              void navigator.clipboard.writeText(snapshot.text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              });
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" className="small" onClick={() => void refresh()}>
            Refresh
          </button>
        </div>
        <div className="snapshot-lines" onMouseLeave={() => api.highlight(null)}>
          {!snapshot && <p className="hint">Open a page to see its snapshot.</p>}
          {snapshot && shown.length === 0 && <p className="hint">No line matches.</p>}
          {shown.map((line) => (
            <div
              key={line.index}
              className={`snapshot-line ${line.marker ? 'marker' : ''} ${line.ref !== undefined ? 'actionable' : ''}`}
              style={{ paddingLeft: `${8 + (filter || interactiveOnly ? 0 : line.depth * 14)}px` }}
              data-ref={line.ref}
              onMouseEnter={() => api.highlight(line.ref ?? null)}
            >
              {line.marker || !line.role ? (
                <span className="snapshot-rest">{line.rest}</span>
              ) : (
                <>
                  {line.ref !== undefined && (
                    <button
                      type="button"
                      className="ref-chip"
                      title={`Put [${line.ref}] in the command box`}
                      onClick={() =>
                        prefill(
                          `${quickActions(line)[0]?.command.split(' ')[0] ?? 'click'} ${line.ref} `,
                        )
                      }
                    >
                      {line.ref}
                    </button>
                  )}
                  <span className="snapshot-role">{line.role}</span>
                  {line.name !== undefined && <span className="snapshot-name">“{line.name}”</span>}
                  {line.rest && <span className="snapshot-rest">{line.rest}</span>}
                  {line.ref !== undefined && (
                    <span className="snapshot-actions">
                      {quickActions(line).map((a) => (
                        <button
                          key={a.label}
                          type="button"
                          className="small"
                          disabled={busy}
                          onClick={() => (a.run ? void execute(a.command) : prefill(a.command))}
                        >
                          {a.label}
                        </button>
                      ))}
                    </span>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="card terminal" aria-label="Commands">
        <div className="row">
          <span className="label grow">Commands</span>
          <button type="button" className="small" onClick={() => addLog({ kind: 'help' })}>
            Help
          </button>
          {log.length > 0 && (
            <button type="button" className="small" onClick={() => setLog([])}>
              Clear
            </button>
          )}
        </div>
        <div className="terminal-log">
          {log.length === 0 && (
            <p className="hint">
              Drive the page yourself: pick an action next to an element above, or type a command
              such as <code>click 3</code> or <code>submit 7 cats</code>. <kbd>↑</kbd> recalls the
              last ones, <kbd>Tab</kbd> completes, <code>help</code> lists them all.
            </p>
          )}
          {log.map((entry) => {
            switch (entry.kind) {
              case 'info':
                return (
                  <pre key={entry.id} className="terminal-line info">
                    {entry.text}
                  </pre>
                );
              case 'help':
                return (
                  <table key={entry.id} className="command-help">
                    <tbody>
                      {COMMANDS.map((c) => (
                        <tr key={c.verb}>
                          <td>
                            <button
                              type="button"
                              className="link"
                              title="Put it in the command box"
                              onClick={() => prefill(c.example)}
                            >
                              <code>{c.syntax}</code>
                            </button>
                          </td>
                          <td className="hint">{c.description}</td>
                        </tr>
                      ))}
                      <tr>
                        <td>
                          <code>{'{ …json }'}</code>
                        </td>
                        <td className="hint">any action as JSON</td>
                      </tr>
                    </tbody>
                  </table>
                );
              case 'confirm':
                return (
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
                );
              case 'result':
                return (
                  <div key={entry.id} className={`terminal-line ${entry.ok ? 'ok' : 'error'}`}>
                    <button
                      type="button"
                      className="terminal-command"
                      title="Put it back in the command box"
                      onClick={() => prefill(entry.command)}
                    >
                      › {entry.command}
                    </button>
                    <span className="terminal-result">
                      {entry.ok ? '✓' : '✗'} {entry.text}
                    </span>
                  </div>
                );
            }
          })}
          <div ref={logEnd} />
        </div>
        <form onSubmit={onSubmit} className="terminal-input">
          <span className="prompt" aria-hidden>
            ›
          </span>
          <input
            ref={input}
            value={command}
            onChange={(e) => {
              setCommand(e.target.value);
              setHistoryIndex(null);
            }}
            onKeyDown={onKeyDown}
            placeholder="click 3 · submit 7 cats · help"
            aria-label="Command"
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
          />
        </form>
        <div className="command-hint hint small">
          {hint ? (
            <>
              <code>{hint.syntax}</code> — {hint.description}
            </>
          ) : busy ? (
            'Running…'
          ) : (
            'Enter to run'
          )}
        </div>
      </section>
    </div>
  );
}

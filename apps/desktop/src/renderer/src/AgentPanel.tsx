import type { Gate } from '@autobrowse/agent';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AgentEventView, AgentRequest, DexterView, ModelsState } from '../../shared/ipc';
import { api } from './api';
import { formatBytes } from './format';

const GATE_TITLES: Record<Gate['kind'], string> = {
  submit: 'This may submit a form',
  download: 'This may download a file',
  irreversible: 'This may not be reversible',
  'off-allowlist': 'This leaves the allowed sites',
  consent: 'This accepts cookies',
  secret: 'This types a secret',
};

/** A goal that seems to carry a password in clear, rather than a {{secret:name}} placeholder. */
const PASSWORD_IN_GOAL =
  /\b(password|passwd|pwd|mot de passe|mdp|passwort|contraseña|senha|code pin|pin)\b\s*(:|=|is|est|as|comme)?\s*\S{3,}/i;

const STATUS_TEXT = {
  done: 'Done',
  failed: 'Could not finish',
  stopped: 'Stopped',
  'max-steps': 'Out of steps',
  error: 'Error',
} as const;

/** Goals that work on a fresh install with the recommended model: shown until the first run. */
const EXAMPLES = [
  "Open Wikipedia's article about Lyon and click the first picture",
  'What is the population of Lyon according to Wikipedia?',
  'Search Wikipedia for the Eiffel Tower',
  "Va sur Wikipédia et trouve l'altitude du mont Blanc",
];

type Entry =
  | {
      key: string;
      kind: 'start';
      goal: string;
      model: string;
      at: number;
      sessionId: string;
      sentTo?: string;
    }
  | {
      key: string;
      kind: 'step';
      step: number;
      thought?: string;
      action?: string;
      ok?: boolean;
      outcome?: string;
      /** What the browser did by itself before the step, such as refusing cookies. */
      notices?: string[];
      thinking: boolean;
    }
  | { key: string; kind: 'request'; request: AgentRequest; open: boolean }
  | {
      key: string;
      kind: 'end';
      status: keyof typeof STATUS_TEXT;
      message: string;
      steps: number;
      seconds: number;
      tokens: number;
      sessionId?: string;
      goal?: string;
      sentTo?: string;
    };

function reduce(entries: Entry[], event: AgentEventView): Entry[] {
  const updateStep = (step: number, patch: Partial<Extract<Entry, { kind: 'step' }>>) =>
    entries.map((e) =>
      e.kind === 'step' && e.step === step && e.key.startsWith(`${runKey(entries)}-`)
        ? { ...e, ...patch }
        : e,
    );
  switch (event.type) {
    case 'started':
      return [
        ...entries,
        {
          key: `run${entries.length}`,
          kind: 'start',
          goal: event.goal,
          model: event.model,
          at: Date.now(),
          sessionId: event.sessionId,
          ...(event.sentTo ? { sentTo: event.sentTo } : {}),
        },
      ];
    case 'thinking':
      return [
        ...entries,
        { key: `${runKey(entries)}-${event.step}`, kind: 'step', step: event.step, thinking: true },
      ];
    case 'decision':
      return updateStep(event.step, {
        thought: event.thought,
        action: event.description,
        thinking: false,
      });
    case 'outcome':
      return updateStep(event.step, { ok: event.ok, outcome: event.message });
    case 'notice': {
      const current = entries.find(
        (e) =>
          e.kind === 'step' && e.step === event.step && e.key.startsWith(`${runKey(entries)}-`),
      );
      const notices = current?.kind === 'step' ? (current.notices ?? []) : [];
      return updateStep(event.step, { notices: [...notices, event.message] });
    }
    case 'gate':
      return entries;
    case 'request':
      return [
        ...entries,
        { key: `req${event.request.id}`, kind: 'request', request: event.request, open: true },
      ];
    case 'request-closed':
      return entries.map((e) =>
        e.kind === 'request' && e.request.id === event.id ? { ...e, open: false } : e,
      );
    case 'finished': {
      const start = [...entries].reverse().find((e) => e.kind === 'start');
      const seconds = start?.kind === 'start' ? (Date.now() - start.at) / 1000 : 0;
      return [
        ...entries.map((e) => (e.kind === 'step' ? { ...e, thinking: false } : e)),
        {
          key: `end${entries.length}`,
          kind: 'end',
          status: event.status,
          message: event.message,
          steps: event.steps,
          seconds,
          tokens: event.tokens,
          ...(start?.kind === 'start' ? { sessionId: start.sessionId, goal: start.goal } : {}),
          ...(start?.kind === 'start' && start.sentTo ? { sentTo: start.sentTo } : {}),
        },
      ];
    }
  }
}

function runKey(entries: Entry[]): string {
  return [...entries].reverse().find((e) => e.kind === 'start')?.key ?? 'run';
}

export function AgentPanel({
  models,
  onOpenModels,
  onOpenAutomations,
  onOpenSettings,
}: {
  models: ModelsState | null;
  onOpenModels: () => void;
  onOpenAutomations: () => void;
  onOpenSettings: () => void;
}) {
  const [goal, setGoal] = useState('');
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [dexter, setDexter] = useState<DexterView | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const goalBox = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const unsubscribe = api.onDexterChanged(setDexter);
    void api.dexterState().then((s) => setDexter((current) => current ?? s));
    return unsubscribe;
  }, []);

  // Escape stops a run from anywhere in the panel, like the Stop button.
  useEffect(() => {
    if (!running) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') api.stopGoal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running]);

  useEffect(
    () =>
      api.onAgentEvent((event) => {
        setEntries((current) => reduce(current, event));
        if (event.type === 'started') setRunning(true);
        if (event.type === 'finished') setRunning(false);
      }),
    [],
  );

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [entries]);

  const active = models?.active;
  // A chosen model that is not loaded yet loads when the goal starts.
  const ready = active?.status === 'ready' || active?.status === 'idle';
  const hands = dexter?.status === 'ready';

  const run = async (event: FormEvent) => {
    event.preventDefault();
    if (!goal.trim() || running) return;
    setRunning(true);
    try {
      await api.runGoal(goal);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="agent">
      <div className={`model-chip ${active?.status ?? 'none'}`}>
        {active ? (
          <>
            <span className="dot" />
            <span className="grow">
              {active.label}
              {hands && <span className="hands-badge">+ Dexter</span>}
              {active.detail && <span className="hint"> · {active.detail}</span>}
            </span>
            {active.status === 'loading' && <span className="hint">Loading…</span>}
            {active.status === 'idle' && (
              <button type="button" className="small" onClick={() => void api.loadModel()}>
                Load now
              </button>
            )}
            {active.status === 'ready' && active.choice.kind === 'built-in' && (
              <button
                type="button"
                className="small"
                title="Free the memory the model uses; it loads again on the next goal"
                onClick={() => void api.unloadModel()}
              >
                Unload
              </button>
            )}
          </>
        ) : (
          <span className="grow">No model yet.</span>
        )}
        <button type="button" className="small" onClick={onOpenModels}>
          {active ? 'Change' : 'Choose a model'}
        </button>
      </div>

      {!active && models && <GettingStarted models={models} onOpenModels={onOpenModels} />}

      <form className="card" onSubmit={run}>
        <label htmlFor="goal" className="label">
          Goal
        </label>
        <textarea
          id="goal"
          ref={goalBox}
          rows={3}
          spellCheck={false}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void run(e);
          }}
          placeholder="e.g. Go to Wikipedia, open the article about Lyon and click the first picture"
        />
        {PASSWORD_IN_GOAL.test(goal) && !/\{\{\s*secret:/.test(goal) && (
          <p className="warning small">
            This goal seems to contain a password. It would be sent to the model and kept in
            Sessions. Store it in{' '}
            <button type="button" className="link" onClick={onOpenSettings}>
              Settings → Secrets
            </button>{' '}
            and write <code>{'{{secret:name}}'}</code> instead.
          </p>
        )}
        <div className="row">
          {running ? (
            <button type="button" className="stop" onClick={() => api.stopGoal()}>
              Stop
            </button>
          ) : (
            <button type="submit" disabled={!ready || !goal.trim()}>
              Run
            </button>
          )}
          <span className="hint">
            {running
              ? 'Esc to stop.'
              : ready
                ? 'Ctrl+Enter to run. Risky actions ask you first.'
                : 'Choose a model to start.'}
          </span>
        </div>
        {entries.length === 0 && (
          <div className="examples" aria-label="Example goals">
            <span className="hint">Try:</span>
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                className="example"
                onClick={() => {
                  setGoal(example);
                  goalBox.current?.focus();
                }}
              >
                {example}
              </button>
            ))}
          </div>
        )}
      </form>

      <div className="card grow">
        <div className="row">
          <span className="label">Steps</span>
          {entries.length > 0 && !running && (
            <button type="button" className="small" onClick={() => setEntries([])}>
              Clear
            </button>
          )}
        </div>
        <div className="log">
          {entries.length === 0 && (
            <p className="hint">
              Each step the agent takes appears here, with what it saw and why it acted.
            </p>
          )}
          {entries.map((entry) => (
            <EntryView key={entry.key} entry={entry} onOpenAutomations={onOpenAutomations} />
          ))}
          <div ref={end} />
        </div>
      </div>
    </div>
  );
}

function EntryView({ entry, onOpenAutomations }: { entry: Entry; onOpenAutomations: () => void }) {
  const [answer, setAnswer] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  switch (entry.kind) {
    case 'start':
      return (
        <div className="entry start">
          <strong>{entry.goal}</strong>
          <span className="hint">with {entry.model}</span>
        </div>
      );
    case 'step':
      return (
        <div className={`entry step ${entry.ok === false ? 'error' : entry.ok ? 'ok' : ''}`}>
          <div className="row">
            <span className="step-number">{entry.step}</span>
            <span className="grow">{entry.action ?? (entry.thinking ? 'Thinking…' : '')}</span>
          </div>
          {entry.notices?.map((notice) => (
            <div key={notice} className="notice">
              {notice}
            </div>
          ))}
          {entry.thought && <div className="thought">{entry.thought}</div>}
          {entry.outcome && <span>{entry.outcome}</span>}
        </div>
      );
    case 'request': {
      const { request } = entry;
      if (!entry.open) return null;
      if (request.kind === 'confirm') {
        return (
          <div
            className="entry confirm"
            role="alertdialog"
            aria-label={GATE_TITLES[request.gate.kind]}
          >
            <strong>{GATE_TITLES[request.gate.kind]}</strong>
            <div>{request.description}</div>
            <div className="hint">{request.gate.reason}</div>
            <div className="row">
              <button type="button" onClick={() => api.answerAgent(request.id, true)}>
                Allow once
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => api.answerAgent(request.id, false)}
              >
                Refuse
              </button>
            </div>
          </div>
        );
      }
      return (
        <form
          className="entry confirm"
          onSubmit={(e) => {
            e.preventDefault();
            api.answerAgent(request.id, answer);
          }}
        >
          <strong>The agent asks</strong>
          <div>{request.question}</div>
          <div className="row">
            <input
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              aria-label="Answer"
              autoFocus
            />
            <button type="submit" className="small">
              Send
            </button>
          </div>
        </form>
      );
    }
    case 'end':
      return (
        <div className={`entry end ${entry.status === 'done' ? 'ok' : 'error'}`}>
          <strong>
            {STATUS_TEXT[entry.status]} · {entry.steps} step{entry.steps === 1 ? '' : 's'} ·{' '}
            {entry.seconds.toFixed(1)} s
          </strong>
          <span>{entry.message}</span>
          {entry.tokens > 0 && (
            <span className="hint small">
              {entry.tokens.toLocaleString()} tokens,{' '}
              {entry.sentTo ? `sent to ${entry.sentTo}` : 'all on this PC'}
            </span>
          )}
          {entry.status === 'done' && entry.sessionId && entry.goal && (
            <div className="row">
              {saved ? (
                <span className="hint">
                  Saved as “{saved}”.{' '}
                  <button type="button" className="link" onClick={onOpenAutomations}>
                    Open Automations
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="small save-automation"
                  onClick={() =>
                    void api
                      .saveAutomation({
                        name: '',
                        goal: entry.goal!,
                        fromSessionId: entry.sessionId!,
                      })
                      .then((a) => setSaved(a.name))
                  }
                >
                  Save as automation
                </button>
              )}
            </div>
          )}
        </div>
      );
  }
}

/** First run: what to do, with the recommended model one click away. */
function GettingStarted({
  models,
  onOpenModels,
}: {
  models: ModelsState;
  onOpenModels: () => void;
}) {
  const recommended = models.catalog.find((m) => m.recommended);
  const download = recommended?.download;
  return (
    <div className="card getting-started">
      <strong>Get started in three steps</strong>
      <ol>
        <li>
          Download a model. It runs on this PC: nothing is sent anywhere.
          {recommended && !recommended.installed && (
            <div className="row">
              {download?.status === 'downloading' ? (
                <>
                  <progress value={download.receivedBytes} max={download.totalBytes || 1} />
                  <span className="hint">
                    {Math.floor((download.receivedBytes / (download.totalBytes || 1)) * 100)} %
                  </span>
                </>
              ) : (
                <button type="button" onClick={() => api.downloadModel(recommended.source)}>
                  Download {recommended.source.name} ({formatBytes(recommended.source.sizeBytes)})
                </button>
              )}
            </div>
          )}
          {recommended?.installed && (
            <div className="row">
              <button
                type="button"
                onClick={() => void api.useModel({ kind: 'built-in', id: recommended.id })}
              >
                Use {recommended.source.name}
              </button>
            </div>
          )}
          <div>
            <button type="button" className="link" onClick={onOpenModels}>
              Other models
            </button>
          </div>
        </li>
        <li>Describe a goal in plain words, in any language.</li>
        <li>Watch each step in the browser. Risky actions wait for your OK.</li>
      </ol>
    </div>
  );
}

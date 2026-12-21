import type { Gate } from '@autobrowse/agent';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AgentEventView, AgentRequest, ModelsState } from '../../shared/ipc';
import { api } from './api';

const GATE_TITLES: Record<Gate['kind'], string> = {
  submit: 'This may submit a form',
  download: 'This may download a file',
  irreversible: 'This may not be reversible',
  'off-allowlist': 'This leaves the allowed sites',
};

const STATUS_TEXT = {
  done: 'Done',
  failed: 'Could not finish',
  stopped: 'Stopped',
  'max-steps': 'Out of steps',
  error: 'Error',
} as const;

type Entry =
  | { key: string; kind: 'start'; goal: string; model: string }
  | {
      key: string;
      kind: 'step';
      step: number;
      thought?: string;
      action?: string;
      ok?: boolean;
      outcome?: string;
      thinking: boolean;
    }
  | { key: string; kind: 'request'; request: AgentRequest; open: boolean }
  | { key: string; kind: 'end'; status: keyof typeof STATUS_TEXT; message: string; steps: number };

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
        { key: `run${entries.length}`, kind: 'start', goal: event.goal, model: event.model },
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
    case 'finished':
      return [
        ...entries.map((e) => (e.kind === 'step' ? { ...e, thinking: false } : e)),
        {
          key: `end${entries.length}`,
          kind: 'end',
          status: event.status,
          message: event.message,
          steps: event.steps,
        },
      ];
  }
}

function runKey(entries: Entry[]): string {
  return [...entries].reverse().find((e) => e.kind === 'start')?.key ?? 'run';
}

export function AgentPanel({
  models,
  onOpenModels,
}: {
  models: ModelsState | null;
  onOpenModels: () => void;
}) {
  const [goal, setGoal] = useState('');
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const end = useRef<HTMLDivElement>(null);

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
  const ready = active?.status === 'ready';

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
              {active.detail && <span className="hint"> · {active.detail}</span>}
            </span>
            {active.status === 'loading' && <span className="hint">Loading…</span>}
          </>
        ) : (
          <span className="grow">No model yet.</span>
        )}
        <button type="button" className="small" onClick={onOpenModels}>
          {active ? 'Change' : 'Choose a model'}
        </button>
      </div>

      <form className="card" onSubmit={run}>
        <label htmlFor="goal" className="label">
          Goal
        </label>
        <textarea
          id="goal"
          rows={3}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void run(e);
          }}
          placeholder="e.g. Go to Wikipedia, open the article about Lyon and click the first picture"
        />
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
            {ready ? 'Ctrl+Enter to run. Risky actions ask you first.' : 'Choose a model to start.'}
          </span>
        </div>
      </form>

      <div className="card grow">
        <div className="label">Steps</div>
        <div className="log">
          {entries.length === 0 && (
            <p className="hint">
              Each step the agent takes appears here, with what it saw and why it acted.
            </p>
          )}
          {entries.map((entry) => (
            <EntryView key={entry.key} entry={entry} />
          ))}
          <div ref={end} />
        </div>
      </div>
    </div>
  );
}

function EntryView({ entry }: { entry: Entry }) {
  const [answer, setAnswer] = useState('');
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
            {STATUS_TEXT[entry.status]} · {entry.steps} step{entry.steps === 1 ? '' : 's'}
          </strong>
          <span>{entry.message}</span>
        </div>
      );
  }
}

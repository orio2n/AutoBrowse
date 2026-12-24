import { useEffect, useMemo, useState } from 'react';
import type { SessionSummaryView, SessionView } from '../../shared/ipc';
import { api } from './api';
import { dayLabel, formatDuration, secondsBetween, timeOfDay } from './format';

export const STATUS_LABEL: Record<SessionView['status'], string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Could not finish',
  stopped: 'Stopped',
  'max-steps': 'Out of steps',
  refused: 'Refused by the site',
  error: 'Error',
};

export function StatusIcon({ status }: { status: SessionView['status'] }) {
  const symbol = {
    running: '●',
    done: '✓',
    failed: '✗',
    error: '✗',
    stopped: '■',
    'max-steps': '…',
    refused: '!',
  }[status];
  return (
    <span
      className={`status-icon ${status}`}
      title={STATUS_LABEL[status]}
      aria-label={STATUS_LABEL[status]}
    >
      {symbol}
    </span>
  );
}

/** Every run, of an automation or of a goal: search, review the steps, run again. */
export function SessionsView({
  onRunGoal,
  onOpenAutomations,
}: {
  onRunGoal: (goal: string, startUrl?: string) => void;
  onOpenAutomations: () => void;
}) {
  const [sessions, setSessions] = useState<SessionSummaryView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<SessionView | null>(null);
  const [query, setQuery] = useState('');
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = api.onSessionsChanged(setSessions);
    void api.sessions().then(setSessions);
    return unsubscribe;
  }, []);

  // Keep the open session fresh, including while it runs.
  useEffect(() => {
    if (!selectedId) {
      setSelected(null);
      return;
    }
    void api.session(selectedId).then(setSelected);
  }, [selectedId, sessions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? sessions.filter((s) => `${s.goal} ${s.message ?? ''}`.toLowerCase().includes(q))
      : sessions;
  }, [sessions, query]);

  const groups = useMemo(() => {
    const out: { day: string; items: SessionSummaryView[] }[] = [];
    for (const session of filtered) {
      const day = dayLabel(session.startedAt);
      const group = out.at(-1);
      if (group?.day === day) group.items.push(session);
      else out.push({ day, items: [session] });
    }
    return out;
  }, [filtered]);

  return (
    <div className="split">
      <aside className="split-list">
        <header className="section-header">
          <h2>Sessions</h2>
          <span className="hint">{sessions.length}</span>
          {sessions.length > 0 && (
            <button
              type="button"
              className="small"
              onClick={() => {
                if (confirm('Delete the whole session history? Automations are kept.')) {
                  setSelectedId(null);
                  void api.clearSessions();
                }
              }}
            >
              Clear all
            </button>
          )}
        </header>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search runs and results"
          aria-label="Search sessions"
        />
        <div className="list" role="list">
          {sessions.length === 0 && (
            <p className="hint empty">
              No sessions yet. Every run of an automation is kept here with what each block did and
              found.
            </p>
          )}
          {groups.map((group) => (
            <div key={group.day} role="group" aria-label={group.day}>
              <div className="label list-day">{group.day}</div>
              {group.items.map((s) => {
                const seconds = secondsBetween(s.startedAt, s.endedAt);
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="listitem"
                    className={`list-item ${selectedId === s.id ? 'selected' : ''}`}
                    onClick={() => {
                      setSaved(null);
                      setSelectedId(s.id);
                    }}
                  >
                    <StatusIcon status={s.status} />
                    <span className="grow">
                      <span className="list-title">{s.goal}</span>
                      <span className="hint">
                        {timeOfDay(s.startedAt)} · {s.stepCount} step{s.stepCount === 1 ? '' : 's'}
                        {seconds !== null && ` · ${formatDuration(seconds)}`}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </aside>

      <section className="split-detail">
        {!selected ? (
          <div className="empty-detail">
            <p className="hint">Choose a session to see what was done, step by step.</p>
          </div>
        ) : (
          <article className="detail">
            <header className="detail-header">
              <StatusIcon status={selected.status} />
              <h2 className="grow">{selected.goal}</h2>
            </header>
            <div className="detail-meta hint">
              {STATUS_LABEL[selected.status]} · {new Date(selected.startedAt).toLocaleString()} ·{' '}
              {selected.model}
              {selected.tokens > 0 && ` · ${selected.tokens.toLocaleString()} tokens`}
              {selected.startUrl && ` · started on ${selected.startUrl}`}
              {selected.startedBy === 'mcp' && ' · asked by another app (MCP)'}
            </div>
            {selected.message && (
              <div className={`result ${selected.status === 'done' ? 'ok' : 'error'}`}>
                {selected.message}
              </div>
            )}
            <div className="row actions">
              {selected.blocks ? (
                <button type="button" onClick={onOpenAutomations}>
                  Open Automations
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={selected.status === 'running'}
                    onClick={() => onRunGoal(selected.goal, selected.startUrl)}
                  >
                    Run again
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={selected.status === 'running'}
                    onClick={() =>
                      void api.saveSessionAsAutomation(selected.id).then((a) => setSaved(a.name))
                    }
                  >
                    Save as automation
                  </button>
                </>
              )}
              <button
                type="button"
                className="secondary danger"
                disabled={selected.status === 'running'}
                onClick={() => {
                  setSelectedId(null);
                  void api.deleteSession(selected.id);
                }}
              >
                Delete
              </button>
            </div>
            {saved && (
              <p className="hint">
                Saved as “{saved}”.{' '}
                <button type="button" className="link" onClick={onOpenAutomations}>
                  Open Automations
                </button>
              </p>
            )}
            {selected.plan && (
              <>
                <div className="label">{selected.blocks ? 'Blocks' : 'Plan'}</div>
                {selected.plan.checks && (
                  <ul className="plan-checks" aria-label="To achieve">
                    {selected.plan.checks.map((check) => (
                      <li key={check.text} className={check.done ? 'done' : ''}>
                        <span className="plan-status">{check.done ? '☑' : '☐'}</span>
                        {check.text}
                      </li>
                    ))}
                  </ul>
                )}
                <ol className="plan-steps">
                  {selected.plan.steps.map((step, i) => (
                    <li key={i} className={`plan-step ${step.status}`}>
                      <span className="plan-status">
                        {
                          { pending: '○', running: '◐', done: '✓', failed: '✗', skipped: '↷' }[
                            step.status
                          ]
                        }
                      </span>
                      <div className="grow">
                        <div>{step.instruction}</div>
                        {step.result && <div className="plan-result small">→ {step.result}</div>}
                      </div>
                    </li>
                  ))}
                </ol>
                {selected.plan.domains.length > 0 && (
                  <p className="hint small">Sites: {selected.plan.domains.join(', ')}</p>
                )}
              </>
            )}
            <div className="label">Actions</div>
            <ol className="steps">
              {selected.steps.map((step, i) => (
                <li key={step.step} className={step.ok === false ? 'error' : step.ok ? 'ok' : ''}>
                  {step.planStep !== undefined &&
                    selected.plan &&
                    step.planStep !== selected.steps[i - 1]?.planStep && (
                      <div className="hint small">
                        {selected.blocks
                          ? selected.plan.steps[step.planStep]?.instruction
                          : `Step ${step.planStep + 1}`}
                      </div>
                    )}
                  {step.notes?.map((note) => (
                    <div key={note} className="notice">
                      {note}
                    </div>
                  ))}
                  <div className="step-action">{step.action ?? '…'}</div>
                  {step.thought && <div className="thought">{step.thought}</div>}
                  {step.outcome && <div className="step-outcome">{step.outcome}</div>}
                </li>
              ))}
            </ol>
            {selected.endUrl && <p className="hint small">Ended on {selected.endUrl}</p>}
          </article>
        )}
      </section>
    </div>
  );
}

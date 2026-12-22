import { useEffect, useState, type FormEvent } from 'react';
import type { AutomationPlan, AutomationView } from '../../shared/ipc';
import { api } from './api';
import { timeAgo } from './format';
import { STATUS_LABEL } from './SessionsView';

type Draft = {
  id?: string;
  name: string;
  goal: string;
  startUrl: string;
  plan?: AutomationPlan;
  removePlan?: boolean;
};

const EMPTY: Draft = { name: '', goal: '', startUrl: '' };

/** Saved goals: create, rename, edit, run and delete them. */
export function AutomationsView({ onRun, ready }: { onRun: () => void; ready: boolean }) {
  const [automations, setAutomations] = useState<AutomationView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const unsubscribe = api.onAutomationsChanged(setAutomations);
    void api.automations().then(setAutomations);
    return unsubscribe;
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setError('');
    try {
      await api.saveAutomation({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        goal: draft.goal,
        ...(draft.startUrl.trim() ? { startUrl: draft.startUrl } : {}),
        ...(draft.removePlan ? { removePlan: true } : {}),
      });
      setDraft(null);
    } catch (e) {
      setError(
        String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ''),
      );
    }
  };

  return (
    <div className="page">
      <header className="section-header">
        <h2>Automations</h2>
        <span className="hint">{automations.length}</span>
        <button type="button" onClick={() => setDraft({ ...EMPTY })} disabled={draft !== null}>
          New automation
        </button>
      </header>
      <p className="hint">
        An automation is a goal you can run again in one click, optionally starting from a given
        page. Saved from a session that followed a plan, it runs that plan again. Save one from a
        session that worked, or write it here.
      </p>

      {draft && (
        <form className="card editor" onSubmit={save}>
          <strong>{draft.id ? 'Edit automation' : 'New automation'}</strong>
          <label>
            <span className="label">Name</span>
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="e.g. Lyon population"
              maxLength={120}
              autoFocus
            />
          </label>
          <label>
            <span className="label">Goal</span>
            <textarea
              rows={3}
              value={draft.goal}
              onChange={(e) => setDraft({ ...draft, goal: e.target.value })}
              placeholder="e.g. What is the population of Lyon according to Wikipedia?"
              spellCheck={false}
            />
          </label>
          <label>
            <span className="label">Start page (optional)</span>
            <input
              value={draft.startUrl}
              onChange={(e) => setDraft({ ...draft, startUrl: e.target.value })}
              placeholder="e.g. fr.wikipedia.org"
              spellCheck={false}
            />
          </label>
          {draft.plan && !draft.removePlan && (
            <div>
              <span className="label">Plan</span>
              <ol className="automation-plan">
                {draft.plan.steps.map((step, i) => (
                  <li key={i}>{step.instruction}</li>
                ))}
              </ol>
              {draft.plan.domains.length > 0 && (
                <p className="hint small">Sites: {draft.plan.domains.join(', ')}</p>
              )}
              <button
                type="button"
                className="link"
                onClick={() => setDraft({ ...draft, removePlan: true })}
              >
                Forget the plan (plan again on each run)
              </button>
            </div>
          )}
          {error && <p className="error-text">{error}</p>}
          <div className="row">
            <button type="submit" disabled={!draft.goal.trim()}>
              Save
            </button>
            <button type="button" className="secondary" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {automations.length === 0 && !draft && (
        <div className="empty-detail">
          <p className="hint">
            No automations yet. Open Sessions and press <strong>Save as automation</strong> on a run
            that worked, or create one with <strong>New automation</strong>.
          </p>
        </div>
      )}

      <div className="automation-grid">
        {automations.map((a) => (
          <article key={a.id} className="card automation">
            <div className="row">
              <strong className="grow">{a.name}</strong>
              {a.lastRun && (
                <span className={`pill ${a.lastRun.status === 'done' ? 'ok' : 'error'}`}>
                  {STATUS_LABEL[a.lastRun.status as keyof typeof STATUS_LABEL] ?? a.lastRun.status}
                </span>
              )}
            </div>
            <p className="automation-goal">{a.goal}</p>
            <div className="hint small">
              {a.plan ? `${a.plan.steps.length}-step plan · ` : ''}
              {a.startUrl ? `Starts on ${a.startUrl} · ` : ''}
              {a.runs === 0
                ? 'Never run'
                : `${a.runs} run${a.runs === 1 ? '' : 's'} · last ${timeAgo(a.lastRun!.at)}`}
            </div>
            <div className="row">
              <button
                type="button"
                disabled={!ready}
                title={ready ? 'Run it in the Browser section' : 'Choose a model first'}
                onClick={() => {
                  onRun();
                  void api.runAutomation(a.id);
                }}
              >
                Run
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  setDraft({
                    id: a.id,
                    name: a.name,
                    goal: a.goal,
                    startUrl: a.startUrl ?? '',
                    ...(a.plan ? { plan: a.plan } : {}),
                  })
                }
              >
                Edit
              </button>
              <button
                type="button"
                className="secondary danger"
                onClick={() => {
                  if (confirm(`Delete the automation “${a.name}”? Its past sessions are kept.`)) {
                    void api.deleteAutomation(a.id);
                  }
                }}
              >
                Delete
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

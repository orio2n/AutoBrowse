import { useState } from 'react';
import type { PlanCheck, StepStatus } from '../../shared/ipc';
import { api } from './api';

/** A plan as the UI holds it: editable steps, their progress, and the allowed sites. */
export interface PlanDraft {
  steps: { instruction: string; expect: string; status: StepStatus; result?: string }[];
  domains: string[];
  /** Written while it runs: the model adds steps until every check is achieved. */
  live?: boolean;
  checks?: PlanCheck[];
}

const STATUS_ICON: Record<StepStatus, string> = {
  pending: '○',
  running: '◐',
  done: '✓',
  failed: '✗',
  skipped: '↷',
};

const STATUS_LABEL: Record<StepStatus, string> = {
  pending: 'to do',
  running: 'running',
  done: 'done',
  failed: 'failed',
  skipped: 'skipped',
};

/**
 * The plan of a goal (M2): read and edit it before it runs, watch each step during the run,
 * pause it, and run it again from any step after fixing that step's wording.
 */
export function PlanCard({
  plan,
  running,
  paused,
  onChange,
  onStart,
  onDiscard,
}: {
  plan: PlanDraft;
  running: boolean;
  paused: boolean;
  onChange: (plan: PlanDraft) => void;
  onStart: (fromStep: number) => void;
  onDiscard: () => void;
}) {
  const [newDomain, setNewDomain] = useState('');
  const editable = !running;
  const ran = plan.steps.some((s) => s.status !== 'pending');

  const update = (index: number, patch: Partial<PlanDraft['steps'][number]>) =>
    onChange({
      ...plan,
      // Editing a step makes it, and what follows, worth running again.
      steps: plan.steps.map((s, i) => (i === index ? { ...s, ...patch, status: 'pending' } : s)),
    });
  const move = (index: number, by: -1 | 1) => {
    const steps = [...plan.steps];
    const [step] = steps.splice(index, 1);
    steps.splice(index + by, 0, step!);
    onChange({ ...plan, steps });
  };
  const remove = (index: number) =>
    onChange({ ...plan, steps: plan.steps.filter((_, i) => i !== index) });
  const add = () =>
    onChange({
      ...plan,
      steps: [...plan.steps, { instruction: '', expect: '', status: 'pending' }],
    });
  const addDomain = () => {
    const domain = newDomain.trim().toLowerCase();
    if (!domain || plan.domains.includes(domain)) return;
    onChange({ ...plan, domains: [...plan.domains, domain] });
    setNewDomain('');
  };

  const valid =
    (plan.live || plan.steps.length > 0) && plan.steps.every((s) => s.instruction.trim());

  return (
    <div className="card plan" aria-label="Plan">
      <div className="row">
        <span className="label grow">Plan{plan.live ? ' · written as it goes' : ''}</span>
        {running ? (
          <button type="button" className="small" onClick={() => api.pauseGoal(!paused)}>
            {paused ? 'Resume' : 'Pause'}
          </button>
        ) : (
          <>
            <button type="button" disabled={!valid} onClick={() => onStart(0)}>
              {ran ? 'Run again' : 'Start'}
            </button>
            <button
              type="button"
              className="small"
              onClick={onDiscard}
              aria-label="Close the plan"
              title="Close the plan"
            >
              ✕
            </button>
          </>
        )}
      </div>
      {paused && <p className="hint">Paused before the next action. Resume, or press Stop.</p>}

      {plan.checks && plan.checks.length > 0 && (
        <ul className="plan-checks" aria-label="To achieve">
          {plan.checks.map((check) => (
            <li
              key={check.text}
              className={check.done ? 'done' : check.skipped ? 'skipped' : ''}
              title={check.done ? 'achieved' : check.skipped ? 'left aside' : 'to achieve'}
            >
              <span className="plan-status">{check.done ? '☑' : '☐'}</span>
              {check.text}
            </li>
          ))}
        </ul>
      )}
      {running && plan.live && !plan.steps.some((s) => s.status === 'running') && (
        <p className="hint">Looking at the page to write the next step…</p>
      )}

      <ol className="plan-steps">
        {plan.steps.map((step, i) => (
          <li key={i} className={`plan-step ${step.status}`}>
            <span className="plan-status" title={STATUS_LABEL[step.status]}>
              {STATUS_ICON[step.status]}
            </span>
            <div className="grow">
              {editable ? (
                <>
                  <input
                    value={step.instruction}
                    onChange={(e) => update(i, { instruction: e.target.value })}
                    aria-label={`Step ${i + 1}`}
                    placeholder="What to do"
                    spellCheck={false}
                  />
                  <input
                    className="plan-expect"
                    value={step.expect}
                    onChange={(e) => update(i, { expect: e.target.value })}
                    aria-label={`Expected after step ${i + 1}`}
                    placeholder="Done when the page shows… (optional)"
                    spellCheck={false}
                  />
                </>
              ) : (
                <>
                  <div>{step.instruction}</div>
                  {step.expect && <div className="hint small">Done when: {step.expect}</div>}
                </>
              )}
              {step.result && step.status === 'done' && (
                <div className="plan-result small">→ {step.result}</div>
              )}
              {editable && ran && i > 0 && (
                <button
                  type="button"
                  className="link small"
                  title="Run this step and the ones after it"
                  disabled={!valid}
                  onClick={() => onStart(i)}
                >
                  ▸ Run from here
                </button>
              )}
            </div>
            {editable && (
              <div className="plan-tools">
                <button
                  type="button"
                  className="small"
                  aria-label={`Move step ${i + 1} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="small"
                  aria-label={`Move step ${i + 1} down`}
                  disabled={i === plan.steps.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="small"
                  aria-label={`Delete step ${i + 1}`}
                  onClick={() => remove(i)}
                >
                  ✕
                </button>
              </div>
            )}
          </li>
        ))}
      </ol>
      {editable && plan.steps.length < 12 && (
        <button type="button" className="link" onClick={add}>
          + Add a step
        </button>
      )}

      <div className="plan-domains">
        <span className="hint">Sites:</span>
        {plan.domains.length === 0 && <span className="hint">any (no limit)</span>}
        {plan.domains.map((d) => (
          <span key={d} className="chip">
            {d}
            {editable && (
              <button
                type="button"
                aria-label={`Remove ${d}`}
                onClick={() => onChange({ ...plan, domains: plan.domains.filter((x) => x !== d) })}
              >
                ×
              </button>
            )}
          </span>
        ))}
        {editable && (
          <input
            className="chip-input"
            value={newDomain}
            onChange={(e) => setNewDomain(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addDomain();
              }
            }}
            placeholder="+ site"
            aria-label="Add an allowed site"
            spellCheck={false}
          />
        )}
      </div>
      <p className="hint small">
        Leaving these sites asks you first. Edit a step that went wrong, then run from it.
        {plan.live && ' Your steps run as you wrote them; the model adds what is still missing.'}
      </p>
    </div>
  );
}

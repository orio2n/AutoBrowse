import type { Gate } from '@autobrowse/agent';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AgentEventView,
  AgentRequest,
  ConnectorView,
  DexterView,
  ModelsState,
} from '../../shared/ipc';
import { api } from './api';
import { PlanCard, type PlanDraft } from './PlanCard';

/** How Run works: plan then run, plan and let the user review it, or run the goal directly. */
type RunMode = 'live' | 'plan' | 'review' | 'direct';
const RUN_MODES: { id: RunMode; label: string; hint: string }[] = [
  {
    id: 'direct',
    label: 'Run directly',
    hint: 'No plan: the fastest',
  },
  {
    id: 'live',
    label: 'Plan as it goes',
    hint: 'Experimental and slower: each step is written from what the page shows',
  },
  { id: 'plan', label: 'Plan, then run', hint: 'The goal becomes steps you can watch and fix' },
  { id: 'review', label: 'Review the plan first', hint: 'Edit the steps before they run' },
];
const MODE_KEY = 'autobrowse.run-mode';

const GATE_TITLES: Record<Gate['kind'], string> = {
  submit: 'This may submit a form',
  download: 'This may download a file',
  irreversible: 'This may not be reversible',
  'off-allowlist': 'This leaves the allowed sites',
  consent: 'This accepts cookies',
  secret: 'This types a secret',
  'sign-in': 'Sign in with your account?',
  upload: 'Send these files?',
  'read-file': 'Let the model read this file?',
};

/** A goal that seems to carry a password in clear, rather than a {{secret:name}} placeholder. */
const PASSWORD_IN_GOAL =
  /\b(password|passwd|pwd|mot de passe|mdp|passwort|contraseña|senha|code pin|pin)\b\s*(:|=|is|est|as|comme)?\s*\S{3,}/i;

const STATUS_TEXT = {
  done: 'Done',
  failed: 'Could not finish',
  stopped: 'Stopped',
  'max-steps': 'Out of steps',
  refused: 'Refused by the site',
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
      startedBy?: 'mcp';
      /** The plan's step instructions, to label the actions of each step. */
      plan?: string[];
      /** These steps are the blocks of an automation. */
      blocks?: true;
    }
  | {
      key: string;
      kind: 'step';
      step: number;
      planStep?: number;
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
      startedBy?: 'mcp';
      blocks?: true;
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
          ...(event.startedBy ? { startedBy: event.startedBy } : {}),
          ...(event.plan ? { plan: event.plan.steps.map((step) => step.instruction) } : {}),
          ...(event.blocks ? { blocks: true } : {}),
        },
      ];
    case 'thinking':
      return [
        ...entries,
        {
          key: `${runKey(entries)}-${event.step}`,
          kind: 'step',
          step: event.step,
          thinking: true,
          ...(event.planStep !== undefined ? { planStep: event.planStep } : {}),
        },
      ];
    case 'plan-add': {
      // The step's name, for the divider above its first action.
      const current = runKey(entries);
      return entries.map((e) => {
        if (e.kind !== 'start' || e.key !== current) return e;
        const plan = [...(e.plan ?? [])];
        plan[event.index] = event.step.instruction;
        return { ...e, plan };
      });
    }
    case 'plan-step':
    case 'plan-checks':
    case 'paused':
      return entries;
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
          ...(start?.kind === 'start' && start.startedBy ? { startedBy: start.startedBy } : {}),
          ...(start?.kind === 'start' && start.blocks ? { blocks: true } : {}),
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
  onOpenAccounts,
  onOpenSettings,
  onOpenConnectors,
  draft,
}: {
  models: ModelsState | null;
  onOpenModels: () => void;
  onOpenAutomations: () => void;
  onOpenAccounts: () => void;
  onOpenSettings: () => void;
  onOpenConnectors: () => void;
  /** Text to put in the goal box, from another section. */
  draft: { text: string } | null;
}) {
  const [goal, setGoal] = useState('');
  const [connectors, setConnectors] = useState<ConnectorView[]>([]);
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [dexter, setDexter] = useState<DexterView | null>(null);
  const [mode, setMode] = useState<RunMode>(
    () => (localStorage.getItem(MODE_KEY) as RunMode | null) ?? 'direct',
  );
  const [goalOpen, setGoalOpen] = useState(false);
  const [plan, setPlan] = useState<PlanDraft | null>(null);
  const [planGoal, setPlanGoal] = useState('');
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState('');
  const [paused, setPaused] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const goalBox = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const unsubscribe = api.onDexterChanged(setDexter);
    void api.dexterState().then((s) => setDexter((current) => current ?? s));
    return unsubscribe;
  }, []);

  useEffect(() => {
    void api.connectors().then(setConnectors);
    return api.onConnectorsChanged(setConnectors);
  }, []);

  useEffect(() => {
    if (!draft) return;
    setGoal(draft.text);
    setGoalOpen(true);
    setTimeout(() => goalBox.current?.focus());
  }, [draft]);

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
        if (event.type === 'started') {
          setRunning(true);
          // The blocks of an automation are edited in Automations, not here.
          if (event.blocks) setPlan(null);
          // A plan started from elsewhere (an automation): show it.
          else if (event.plan) {
            const started = event.plan;
            setPlan(
              (current) =>
                current ?? {
                  steps: started.steps.map((s) => ({ ...s, status: 'pending' })),
                  domains: started.domains,
                  ...(started.live ? { live: true } : {}),
                },
            );
          }
        }
        if (event.type === 'plan-step') {
          setPlan((current) =>
            current
              ? {
                  ...current,
                  steps: current.steps.map((s, i) =>
                    i === event.index
                      ? {
                          ...s,
                          status: event.status,
                          ...(event.status === 'done' && event.message
                            ? { result: event.message }
                            : {}),
                        }
                      : s,
                  ),
                }
              : current,
          );
        }
        if (event.type === 'plan-add') {
          setPlan((current) => {
            if (!current) return current;
            const steps = [...current.steps];
            steps[event.index] = { ...event.step, status: 'pending' };
            return { ...current, steps };
          });
        }
        if (event.type === 'plan-checks') {
          setPlan((current) =>
            current ? { ...current, checks: event.checks, domains: event.domains } : current,
          );
        }
        if (event.type === 'paused') setPaused(event.paused);
        if (event.type === 'finished') {
          setRunning(false);
          setPaused(false);
        }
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

  const chooseMode = (next: RunMode) => {
    setMode(next);
    localStorage.setItem(MODE_KEY, next);
  };

  /** Run the plan from `fromStep`; earlier steps keep their status and results. */
  const startPlan = async (draft: PlanDraft, forGoal: string, fromStep = 0) => {
    const reset: PlanDraft = {
      ...draft,
      ...(draft.checks ? { checks: draft.checks.map((c) => ({ text: c.text, done: false })) } : {}),
      // Wrong turns of a live plan are not taken again, unless the user edited them.
      steps: (draft.live
        ? draft.steps.filter((s, i) => i < fromStep || s.status !== 'failed')
        : draft.steps
      ).map((s, i) =>
        i < fromStep ? s : { instruction: s.instruction, expect: s.expect, status: 'pending' },
      ),
    };
    setPlan(reset);
    setRunning(true);
    try {
      await api.runGoal(forGoal, {
        plan: {
          goal: forGoal,
          steps: reset.steps.map((s) => ({ instruction: s.instruction, expect: s.expect })),
          domains: reset.domains,
          ...(reset.live
            ? { live: true, ...(reset.checks ? { checks: reset.checks.map((c) => c.text) } : {}) }
            : {}),
        },
        ...(fromStep > 0
          ? {
              fromStep,
              earlierResults: reset.steps.slice(0, fromStep).map((s) => s.result ?? null),
            }
          : {}),
      });
    } finally {
      setRunning(false);
    }
  };

  const run = async (event: FormEvent) => {
    event.preventDefault();
    if (!goal.trim() || running || planning) return;
    setPlanError('');
    if (mode === 'direct') {
      setPlan(null);
      setRunning(true);
      try {
        await api.runGoal(goal);
      } finally {
        setRunning(false);
      }
      return;
    }
    if (mode === 'live') {
      setPlanGoal(goal);
      await startPlan({ steps: [], domains: [], live: true }, goal);
      return;
    }
    setPlanning(true);
    let made: PlanDraft;
    try {
      const result = await api.planGoal(goal);
      made = {
        steps: result.steps.map((s) => ({ ...s, status: 'pending' })),
        domains: result.domains,
      };
    } catch (e) {
      setPlanError(
        String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ''),
      );
      return;
    } finally {
      setPlanning(false);
    }
    setPlanGoal(goal);
    setPlan(made);
    if (mode === 'plan') await startPlan(made, goal);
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

      {running && !goalOpen && (
        <div className="row">
          <button type="button" className="stop" onClick={() => api.stopGoal()}>
            Stop
          </button>
          <button type="button" className="secondary" onClick={() => api.pauseGoal(!paused)}>
            {paused ? 'Resume' : 'Pause'}
          </button>
          <span className="hint">{paused ? 'Paused before its next action.' : 'Esc to stop.'}</span>
        </div>
      )}

      <button
        type="button"
        className="free-goal"
        aria-expanded={goalOpen}
        onClick={() => setGoalOpen(!goalOpen)}
      >
        <span aria-hidden>{goalOpen ? '▾' : '▸'}</span> Let the agent improvise
        <span className="pill">experimental</span>
      </button>
      <form className="card" onSubmit={run} hidden={!goalOpen}>
        <p className="hint small">
          The agent finds its own way to a goal, one action at a time. Small models often get lost
          on the way:{' '}
          <button type="button" className="link" onClick={onOpenAutomations}>
            an automation made of blocks
          </button>{' '}
          is faster and surer.
        </p>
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
            Sessions. To sign in to a site, add it in{' '}
            <button type="button" className="link" onClick={onOpenAccounts}>
              Accounts
            </button>
            . For another value, store it in{' '}
            <button type="button" className="link" onClick={onOpenSettings}>
              Settings → Secrets
            </button>{' '}
            and write <code>{'{{secret:name}}'}</code>.
          </p>
        )}
        <div className="row">
          {running ? (
            <button type="button" className="stop" onClick={() => api.stopGoal()}>
              Stop
            </button>
          ) : (
            <button type="submit" disabled={!ready || !goal.trim() || planning}>
              {planning ? 'Planning…' : mode === 'review' ? 'Plan' : 'Run'}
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
        <div className="folder-chips" aria-label="Folders for this goal">
          {connectors
            .filter((c) => c.enabled && c.available)
            .map((c) => (
              <button
                key={c.id}
                type="button"
                className="pill"
                title={`Add the folder to the goal (${c.files} files)`}
                onClick={() => {
                  setGoal(
                    (text) => `${text.trimEnd()}${text.trim() ? ' ' : ''}"${c.name}" folder `,
                  );
                  goalBox.current?.focus();
                }}
              >
                📁 {c.name}
              </button>
            ))}
          <button type="button" className="link small" onClick={onOpenConnectors}>
            + Add a folder
          </button>
        </div>
        <div className="run-modes" role="radiogroup" aria-label="How to run">
          {RUN_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              className={mode === m.id ? 'segment small selected' : 'segment small'}
              title={m.hint}
              onClick={() => chooseMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
        {planError && <p className="error-text">Could not plan this goal: {planError}</p>}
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

      {plan && (
        <PlanCard
          plan={plan}
          running={running}
          paused={paused}
          onChange={setPlan}
          onStart={(fromStep) => void startPlan(plan, planGoal || goal, fromStep)}
          onDiscard={() => setPlan(null)}
        />
      )}

      <div className="card grow">
        <div className="row">
          <span className="label">Actions</span>
          {entries.length > 0 && !running && (
            <button type="button" className="small" onClick={() => setEntries([])}>
              Clear
            </button>
          )}
        </div>
        <div className="log">
          {entries.length === 0 && (
            <p className="hint">
              Run an automation and follow it here, block by block. Whatever needs your OK is asked
              here too.
            </p>
          )}
          {entries
            .map((entry, i) => <PlanDivider key={`d-${entry.key}`} entries={entries} index={i} />)
            .flatMap((divider, i) => [
              divider,
              <EntryView
                key={entries[i]!.key}
                entry={entries[i]!}
                onOpenAutomations={onOpenAutomations}
              />,
            ])}
          <div ref={end} />
        </div>
      </div>
    </div>
  );
}

/** "Step 2 · Search for Lyon" above the first action of each plan step. */
function PlanDivider({ entries, index }: { entries: Entry[]; index: number }) {
  const entry = entries[index]!;
  if (entry.kind !== 'step' || entry.planStep === undefined) return null;
  const previous = entries
    .slice(0, index)
    .reverse()
    .find((e) => e.kind === 'step' || e.kind === 'start');
  if (previous?.kind === 'step' && previous.planStep === entry.planStep) return null;
  const start = entries
    .slice(0, index)
    .reverse()
    .find((e) => e.kind === 'start');
  const instruction = start?.kind === 'start' ? start.plan?.[entry.planStep] : undefined;
  if (start?.kind === 'start' && start.blocks) {
    return <div className="plan-divider">{instruction}</div>;
  }
  return (
    <div className="plan-divider">
      Step {entry.planStep + 1}
      {instruction ? ` · ${instruction}` : ''}
    </div>
  );
}

function AnswerForm({
  placeholder,
  onAnswer,
}: {
  placeholder: string;
  onAnswer: (text: string) => void;
}) {
  const [text, setText] = useState('');
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onAnswer(text.trim());
      }}
    >
      <input
        className="grow"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label="Answer"
        autoFocus
      />
      <button type="submit" className="small" disabled={!text.trim()}>
        Send
      </button>
    </form>
  );
}

function EntryView({ entry, onOpenAutomations }: { entry: Entry; onOpenAutomations: () => void }) {
  const [saved, setSaved] = useState<string | null>(null);
  switch (entry.kind) {
    case 'start':
      return (
        <div className="entry start">
          <strong>{entry.goal}</strong>
          <span className="hint">
            with {entry.model}
            {entry.startedBy === 'mcp' && ', asked by another app (MCP)'}
          </span>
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
      if (request.kind === 'step-failed') {
        return (
          <div className="entry confirm" role="alertdialog" aria-label="A step failed">
            <strong>Step {request.index + 1} did not work</strong>
            <div>{request.message}</div>
            <div className="hint">
              Try it again, tell the agent what to do, skip it, or stop and edit the plan.
            </div>
            <div className="row">
              <button type="button" onClick={() => api.answerAgent(request.id, 'retry')}>
                Retry
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => api.answerAgent(request.id, 'skip')}
              >
                Skip
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => api.answerAgent(request.id, 'stop')}
              >
                Stop
              </button>
            </div>
            <AnswerForm
              placeholder="Tell the agent, e.g. use the search box"
              onAnswer={(text) => api.answerAgent(request.id, text)}
            />
          </div>
        );
      }
      return (
        <div
          className="entry confirm"
          role="alertdialog"
          aria-label={request.handoff ? 'Your turn' : 'The agent asks'}
        >
          <strong>{request.handoff ? 'Your turn' : 'The agent asks'}</strong>
          <div>{request.question}</div>
          <div className="answers">
            {request.options?.map((option) => (
              <button
                key={option}
                type="button"
                className="small"
                onClick={() => api.answerAgent(request.id, option)}
              >
                {option}
              </button>
            ))}
            <button
              type="button"
              className="small secondary"
              onClick={() => api.answerAgent(request.id, null)}
            >
              {request.decline ?? 'Decide for me'}
            </button>
          </div>
          {!request.handoff && (
            <>
              <AnswerForm
                placeholder={request.options?.length ? 'Or type another answer' : 'Your answer'}
                onAnswer={(text) => api.answerAgent(request.id, text)}
              />
              <div className="hint small">
                The model reads your answer: do not type a password here. You can also act in the
                browser yourself.
              </div>
            </>
          )}
        </div>
      );
    }
    case 'end':
      return (
        <div className={`entry end ${entry.status === 'done' ? 'ok' : 'error'}`}>
          <strong>
            {STATUS_TEXT[entry.status]} · {entry.steps} action{entry.steps === 1 ? '' : 's'} ·{' '}
            {entry.seconds.toFixed(1)} s
          </strong>
          <span>{entry.message}</span>
          {entry.tokens > 0 && (
            <span className="hint small">
              {entry.tokens.toLocaleString()} tokens,{' '}
              {entry.sentTo ? `sent to ${entry.sentTo}` : 'all on this PC'}
            </span>
          )}
          {entry.startedBy === 'mcp' && (
            <span className="hint small">The result went to the app that asked for it</span>
          )}
          {entry.status === 'done' && !entry.blocks && entry.sessionId && entry.goal && (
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
                    void api.saveSessionAsAutomation(entry.sessionId!).then((a) => setSaved(a.name))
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

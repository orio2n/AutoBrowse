import { useEffect, useState, type ReactNode } from 'react';
import type {
  AutomationView,
  Schedule,
  TableData,
  Trigger,
  Workflow,
  WorkflowNode,
  WorkflowNodeKind,
} from '../../shared/ipc';
import { api } from './api';
import { timeAgo } from './format';
import { STATUS_LABEL } from './SessionsView';
import { ExportButtons, ProposalCard, TableBlock, TableResults } from './TableParts';

/** Monday first, as people read a week; values are JavaScript day numbers. */
const DAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' },
];

const BLOCKS: { kind: WorkflowNodeKind; label: string; icon: string; hint: string }[] = [
  { kind: 'run', label: 'Run a goal', icon: '▶', hint: 'The agent carries out a goal' },
  { kind: 'wait', label: 'Wait', icon: '⏳', hint: 'Pause for a few minutes' },
  {
    kind: 'condition',
    label: 'Only continue if…',
    icon: '◇',
    hint: 'Stop here unless the previous run went a certain way',
  },
  { kind: 'notify', label: 'Notify me', icon: '🔔', hint: 'A desktop notification' },
];

const blockInfo = (kind: WorkflowNodeKind) => BLOCKS.find((b) => b.kind === kind)!;

let localId = 0;
const newId = () => `n${Date.now().toString(36)}${(localId++).toString(36)}`;

function newNode(kind: WorkflowNodeKind): WorkflowNode {
  switch (kind) {
    case 'run':
      return { id: newId(), kind, goal: '', mode: 'direct', onFailure: 'stop' };
    case 'wait':
      return { id: newId(), kind, minutes: 10 };
    case 'condition':
      return { id: newId(), kind, check: 'succeeded' };
    case 'notify':
      return { id: newId(), kind, message: 'Result: {{previous}}' };
  }
}

const SCHEDULES: Record<Schedule['every'], Schedule> = {
  day: { every: 'day', times: ['09:00'], days: [] },
  hours: { every: 'hours', interval: 2, minute: 0 },
  minutes: { every: 'minutes', interval: 30 },
  once: { every: 'once', at: '' },
};

function daysText(days: number[]): string {
  if (days.length === 0 || days.length === 7) return 'every day';
  const sorted = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (sorted.join() === '1,2,3,4,5') return 'Monday to Friday';
  if (sorted.join() === '6,0') return 'on weekends';
  return sorted.map((d) => DAYS.find((x) => x.day === d)!.label).join(', ');
}

/** "Every day at 08:30, 18:00", "At 08:30, Monday to Friday", "Every 2 hours at :00" */
export function describeTrigger(trigger: Trigger): string {
  if (trigger.kind === 'manual') return 'When you press Run';
  const s = trigger.schedule;
  switch (s.every) {
    case 'day': {
      const times = [...s.times].sort().join(', ');
      const days = daysText(s.days);
      return days === 'every day' ? `Every day at ${times}` : `At ${times}, ${days}`;
    }
    case 'hours':
      return s.interval === 1
        ? `Every hour at :${String(s.minute).padStart(2, '0')}`
        : `Every ${s.interval} hours at :${String(s.minute).padStart(2, '0')}`;
    case 'minutes':
      return `Every ${s.interval} minutes`;
    case 'once':
      return s.at ? `Once, on ${formatWhen(new Date(s.at))}` : 'Once';
  }
}

/** "today 18:00", "tomorrow 08:30", "Wed 24 Dec 09:00" */
function formatWhen(date: Date): string {
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return `today ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  return `${date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

function nodeSummary(node: WorkflowNode): string {
  switch (node.kind) {
    case 'run':
      return node.goal || 'Run a goal';
    case 'wait':
      return `Wait ${node.minutes} min`;
    case 'condition':
      return node.check === 'contains'
        ? `If the result contains "${node.text ?? ''}"`
        : node.check === 'failed'
          ? 'If the run failed'
          : 'If the run succeeded';
    case 'notify':
      return 'Notify me';
  }
}

interface Draft {
  id?: string;
  name: string;
  workflow: Workflow;
  enabled: boolean;
  catchUp: boolean;
  /** The table shown: the one it has, or the one just chosen. */
  table: (Omit<TableData, 'delimiter'> & { total: number }) | null;
  /** Set once the user chooses a file or removes the table. */
  newTable?: TableData | null;
}

/** Automations: workflows with a trigger (by hand or on a schedule) and a chain of blocks. */
export function AutomationsView({ onRun, ready }: { onRun: () => void; ready: boolean }) {
  const [automations, setAutomations] = useState<AutomationView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    const unsubscribe = api.onAutomationsChanged(setAutomations);
    void api.automations().then(setAutomations);
    return unsubscribe;
  }, []);

  if (draft) {
    return <WorkflowEditor draft={draft} onChange={setDraft} onClose={() => setDraft(null)} />;
  }

  return (
    <div className="page">
      <header className="section-header">
        <h2>Automations</h2>
        <span className="hint">{automations.length}</span>
        <button
          type="button"
          onClick={() =>
            setDraft({
              name: '',
              workflow: { trigger: { kind: 'manual' }, nodes: [newNode('run')] },
              enabled: true,
              catchUp: true,
              table: null,
            })
          }
        >
          New automation
        </button>
      </header>
      <p className="hint">
        An automation starts when you press Run or on a schedule (every day at chosen times, every
        few hours…), then runs its blocks in order: goals for the agent, waits, conditions and
        notifications. Scheduled ones run while AutoBrowse is open, or from its tray icon.
      </p>

      {automations.length === 0 && (
        <div className="empty-detail">
          <p className="hint">
            No automations yet. Create one with <strong>New automation</strong>, or press{' '}
            <strong>Save as automation</strong> on a run that worked.
          </p>
        </div>
      )}

      <div className="automation-grid">
        {automations.map((a) => (
          <AutomationCard
            key={a.id}
            automation={a}
            ready={ready}
            onRun={(rows) => {
              onRun();
              void api.runAutomation(a.id, rows);
            }}
            onEdit={async () => {
              const table = a.table ? await api.automationTable(a.id) : null;
              setDraft({
                id: a.id,
                name: a.name,
                workflow: structuredClone(a.workflow),
                enabled: a.enabled,
                catchUp: a.catchUp,
                table: table && {
                  fileName: table.fileName,
                  columns: table.columns,
                  rows: table.rows.map((r) => r.values),
                  total: table.rows.length,
                },
              });
            }}
          />
        ))}
      </div>
    </div>
  );
}

function AutomationCard({
  automation: a,
  ready,
  onRun,
  onEdit,
}: {
  automation: AutomationView;
  ready: boolean;
  onRun: (rows: 'all' | 'left') => void;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { table } = a;
  const left = table ? table.total - table.done : 0;
  const started = table !== undefined && table.done + table.failed > 0;
  // A replay needs no model, unless the page changed.
  const canRun =
    ready ||
    a.workflow.nodes.every((n) => n.kind !== 'run' || (n.mode === 'replay' && n.recording));
  const scheduled = a.workflow.trigger.kind === 'schedule';
  const running = a.runningNode !== undefined;
  const status = [
    scheduled && a.enabled && a.nextRunAt ? `Next: ${formatWhen(new Date(a.nextRunAt))}` : '',
    scheduled && !a.enabled ? 'Schedule off' : '',
    a.lastRun
      ? `last ${timeAgo(a.lastRun.at)}: ${STATUS_LABEL[a.lastRun.status as keyof typeof STATUS_LABEL] ?? a.lastRun.status}`
      : 'Never run',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <article className={`card automation ${running ? 'running' : ''}`}>
      <div className="row">
        <strong className="grow">{a.name}</strong>
        {scheduled && (
          <label
            className="switch"
            title={a.enabled ? 'Scheduled runs are on' : 'Scheduled runs are off'}
          >
            <input
              type="checkbox"
              checked={a.enabled}
              aria-label={`Schedule of ${a.name}`}
              onChange={(e) =>
                void api.saveAutomation({
                  id: a.id,
                  name: a.name,
                  workflow: a.workflow,
                  enabled: e.target.checked,
                  catchUp: a.catchUp,
                })
              }
            />
            <span />
          </label>
        )}
      </div>
      <div className="trigger-line">
        <span aria-hidden>{scheduled ? '⏰' : '▷'}</span> {describeTrigger(a.workflow.trigger)}
      </div>
      <ol className="chain">
        {a.workflow.nodes.map((node, i) => (
          <li
            key={node.id}
            className={running && a.runningNode === i ? 'current' : ''}
            title={nodeSummary(node)}
          >
            <span aria-hidden>{blockInfo(node.kind).icon}</span> {nodeSummary(node)}
          </li>
        ))}
      </ol>
      <div className="hint small">
        {running
          ? `Running ${a.runningRow !== undefined && table ? `row ${a.runningRow + 1} of ${table.total}, ` : ''}block ${a.runningNode! + 1} of ${a.workflow.nodes.length}…`
          : a.queued
            ? 'Waiting for the current run to end…'
            : status}
      </div>
      {a.lastRun && !running && a.lastRun.message && (
        <div className={`hint small last-message ${a.lastRun.status === 'done' ? 'ok' : ''}`}>
          {a.lastRun.message}
        </div>
      )}
      {table && (
        <div className="table-progress">
          <div className="row">
            <span className="hint small grow">
              ▦ {table.fileName} · {table.done} of {table.total} rows done
              {table.failed > 0 && `, ${table.failed} did not work`}
            </span>
            <button type="button" className="link small" onClick={() => setOpen((v) => !v)}>
              {open ? 'Hide rows' : 'Show rows'}
            </button>
          </div>
          <progress value={table.done + table.failed} max={table.total} />
          {open && <TableResults automation={a} />}
        </div>
      )}
      {!running && <ProposalCard automation={a} />}
      {!running && (a.history.length > 0 || started) && <ExportButtons id={a.id} />}
      <div className="row">
        {running || a.queued ? (
          <button type="button" className="stop" onClick={() => api.stopAutomation(a.id)}>
            Stop
          </button>
        ) : (
          <button
            type="button"
            disabled={!canRun}
            title={canRun ? 'Run it now in the Browser section' : 'Choose a model first'}
            onClick={() => onRun('all')}
          >
            {table ? 'Run all rows' : 'Run now'}
          </button>
        )}
        {!running && !a.queued && started && left > 0 && (
          <button
            type="button"
            className="secondary"
            disabled={!canRun}
            onClick={() => onRun('left')}
          >
            Run the {left} left
          </button>
        )}
        <button type="button" className="secondary" onClick={onEdit}>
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
  );
}

/** The workflow builder: a trigger, then blocks joined by lines, with + buttons in between. */
function WorkflowEditor({
  draft,
  onChange,
  onClose,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const nodes = draft.workflow.nodes;
  const setWorkflow = (workflow: Workflow) => onChange({ ...draft, workflow });
  const setNodes = (next: WorkflowNode[]) => setWorkflow({ ...draft.workflow, nodes: next });
  const updateNode = (index: number, node: WorkflowNode) =>
    setNodes(nodes.map((n, i) => (i === index ? node : n)));
  const insert = (index: number, kind: WorkflowNodeKind) =>
    setNodes([...nodes.slice(0, index), newNode(kind), ...nodes.slice(index)]);
  const move = (index: number, by: -1 | 1) => {
    const next = [...nodes];
    const [node] = next.splice(index, 1);
    next.splice(index + by, 0, node!);
    setNodes(next);
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await api.saveAutomation({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        workflow: draft.workflow,
        enabled: draft.enabled,
        catchUp: draft.catchUp,
        ...(draft.newTable === undefined ? {} : { table: draft.newTable }),
      });
      onClose();
    } catch (e) {
      setError(
        String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ''),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page workflow-editor">
      <header className="section-header">
        <h2>{draft.id ? 'Edit automation' : 'New automation'}</h2>
        <span className="grow" />
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="button" disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </header>
      <label className="workflow-name">
        <span className="label">Name</span>
        <input
          value={draft.name}
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
          placeholder="e.g. Morning price check (default: the first goal)"
          maxLength={120}
          autoFocus
        />
      </label>
      {error && <p className="error-text workflow-error">{error}</p>}

      <div className="flow">
        <TriggerBlock
          draft={draft}
          onChange={(trigger) => setWorkflow({ ...draft.workflow, trigger })}
          onOptions={(patch) => onChange({ ...draft, ...patch })}
        />
        <TableBlock
          table={draft.table}
          onChange={(table) =>
            onChange({
              ...draft,
              table: table && { ...table, total: table.rows.length },
              newTable: table,
            })
          }
        />
        {nodes.map((node, i) => (
          <div key={node.id} className="flow-item">
            <Connector onInsert={(kind) => insert(i, kind)} />
            <Block
              index={i}
              node={node}
              count={nodes.length}
              onChange={(n) => updateNode(i, n)}
              onMove={(by) => move(i, by)}
              onDelete={() => setNodes(nodes.filter((_, j) => j !== i))}
            />
          </div>
        ))}
        <Connector onInsert={(kind) => insert(nodes.length, kind)} last />
        <p className="hint small flow-tip">
          In goals and messages, <code>{'{{previous}}'}</code> is the previous run's result,{' '}
          <code>{'{{today}}'}</code> today's date and <code>{'{{now}}'}</code> the time. Write
          passwords as <code>{'{{secret:name}}'}</code> (Settings → Secrets).
        </p>
      </div>
    </div>
  );
}

function TriggerBlock({
  draft,
  onChange,
  onOptions,
}: {
  draft: Draft;
  onChange: (trigger: Trigger) => void;
  onOptions: (patch: Partial<Pick<Draft, 'enabled' | 'catchUp'>>) => void;
}) {
  const trigger = draft.workflow.trigger;
  const schedule = trigger.kind === 'schedule' ? trigger.schedule : null;
  const setSchedule = (s: Schedule) => onChange({ kind: 'schedule', schedule: s });

  return (
    <section className="card block trigger" aria-label="When it runs">
      <div className="block-title">
        <span className="block-icon" aria-hidden>
          ⏰
        </span>
        <strong>When</strong>
      </div>
      <Segments
        label="When it runs"
        value={trigger.kind}
        options={[
          { value: 'manual', label: 'When I press Run' },
          { value: 'schedule', label: 'On a schedule' },
        ]}
        onChange={(kind) =>
          onChange(
            kind === 'manual' ? { kind: 'manual' } : { kind: 'schedule', schedule: SCHEDULES.day },
          )
        }
      />
      {schedule && (
        <>
          <Segments
            label="How often"
            value={schedule.every}
            options={[
              { value: 'day', label: 'Every day' },
              { value: 'hours', label: 'Every few hours' },
              { value: 'minutes', label: 'Every few minutes' },
              { value: 'once', label: 'Once' },
            ]}
            onChange={(every) => setSchedule(SCHEDULES[every])}
          />
          {schedule.every === 'day' && (
            <>
              <div className="field-row">
                <span className="label">At</span>
                {schedule.times.map((time, i) => (
                  <span key={i} className="time-chip">
                    <input
                      type="time"
                      value={time}
                      aria-label={`Time ${i + 1}`}
                      onChange={(e) =>
                        setSchedule({
                          ...schedule,
                          times: schedule.times.map((t, j) => (j === i ? e.target.value : t)),
                        })
                      }
                    />
                    {schedule.times.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove time ${i + 1}`}
                        onClick={() =>
                          setSchedule({
                            ...schedule,
                            times: schedule.times.filter((_, j) => j !== i),
                          })
                        }
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
                <button
                  type="button"
                  className="link"
                  onClick={() => setSchedule({ ...schedule, times: [...schedule.times, '12:00'] })}
                >
                  + Add a time
                </button>
              </div>
              <div className="field-row" role="group" aria-label="Days">
                <span className="label">On</span>
                {DAYS.map(({ day, label }) => {
                  const all = schedule.days.length === 0;
                  const on = all || schedule.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      className={on ? 'segment small selected' : 'segment small'}
                      aria-pressed={on}
                      onClick={() => {
                        const current = all ? DAYS.map((d) => d.day) : schedule.days;
                        const next = on ? current.filter((d) => d !== day) : [...current, day];
                        if (next.length === 0) return;
                        setSchedule({ ...schedule, days: next.length === 7 ? [] : next });
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {schedule.every === 'hours' && (
            <div className="field-row">
              <span className="label">Every</span>
              <input
                type="number"
                min={1}
                max={24}
                value={schedule.interval}
                aria-label="Hours between runs"
                onChange={(e) => setSchedule({ ...schedule, interval: Number(e.target.value) })}
              />
              <span>hours, at minute</span>
              <input
                type="number"
                min={0}
                max={59}
                value={schedule.minute}
                aria-label="Minute of the hour"
                onChange={(e) => setSchedule({ ...schedule, minute: Number(e.target.value) })}
              />
            </div>
          )}
          {schedule.every === 'minutes' && (
            <div className="field-row">
              <span className="label">Every</span>
              <input
                type="number"
                min={5}
                max={720}
                value={schedule.interval}
                aria-label="Minutes between runs"
                onChange={(e) => setSchedule({ ...schedule, interval: Number(e.target.value) })}
              />
              <span>minutes</span>
            </div>
          )}
          {schedule.every === 'once' && (
            <div className="field-row">
              <span className="label">On</span>
              <input
                type="datetime-local"
                value={schedule.at}
                aria-label="Date and time"
                onChange={(e) => setSchedule({ ...schedule, at: e.target.value })}
              />
            </div>
          )}
          <p className="hint small">{describeTrigger(trigger)}</p>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => onOptions({ enabled: e.target.checked })}
            />
            Scheduled runs are on
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.catchUp}
              onChange={(e) => onOptions({ catchUp: e.target.checked })}
            />
            If AutoBrowse was closed at that time, run it when it opens (up to 12 hours late)
          </label>
        </>
      )}
    </section>
  );
}

/** The line between two blocks, with a + that adds a block there. */
function Connector({
  onInsert,
  last = false,
}: {
  onInsert: (kind: WorkflowNodeKind) => void;
  last?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`connector ${last ? 'last' : ''}`}>
      <span className="connector-line" />
      <button
        type="button"
        className="connector-add"
        aria-label={last ? 'Add a block at the end' : 'Add a block here'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        +
      </button>
      {open && (
        <div className="block-menu" role="menu">
          {BLOCKS.map((b) => (
            <button
              key={b.kind}
              type="button"
              role="menuitem"
              onClick={() => {
                onInsert(b.kind);
                setOpen(false);
              }}
            >
              <span aria-hidden>{b.icon}</span> <strong>{b.label}</strong>
              <span className="hint small"> {b.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Block({
  index,
  node,
  count,
  onChange,
  onMove,
  onDelete,
}: {
  index: number;
  node: WorkflowNode;
  count: number;
  onChange: (node: WorkflowNode) => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
}) {
  const info = blockInfo(node.kind);
  let body: ReactNode;
  switch (node.kind) {
    case 'run':
      body = (
        <>
          <textarea
            rows={2}
            value={node.goal}
            onChange={(e) => onChange({ ...node, goal: e.target.value })}
            placeholder="e.g. What is the price of the Lumen desk lamp on shop.example?"
            aria-label={`Goal of block ${index + 1}`}
            spellCheck={false}
          />
          <input
            value={node.startUrl ?? ''}
            onChange={(e) => {
              const rest = { ...node };
              delete rest.startUrl;
              onChange(e.target.value ? { ...rest, startUrl: e.target.value } : rest);
            }}
            placeholder="Start page (optional), e.g. fr.wikipedia.org"
            aria-label={`Start page of block ${index + 1}`}
            spellCheck={false}
          />
          <Segments
            label={`How block ${index + 1} runs`}
            value={node.mode}
            options={[
              { value: 'replay' as const, label: 'Replay, no model' },
              ...(node.plan
                ? [
                    {
                      value: 'saved' as const,
                      label: `Saved plan (${node.plan.steps.length} steps)`,
                    },
                  ]
                : []),
              { value: 'plan' as const, label: 'Plan each time' },
              { value: 'direct' as const, label: 'Run directly' },
            ]}
            onChange={(mode) => onChange({ ...node, mode })}
          />
          {node.mode === 'replay' && <ReplayHint node={node} />}
          <label className="field-row">
            <span className="label">If it fails</span>
            <select
              value={node.onFailure}
              onChange={(e) =>
                onChange({ ...node, onFailure: e.target.value as 'stop' | 'continue' })
              }
            >
              <option value="stop">stop the automation</option>
              <option value="continue">go on with the next block</option>
            </select>
          </label>
        </>
      );
      break;
    case 'wait':
      body = (
        <div className="field-row">
          <span>Wait</span>
          <input
            type="number"
            min={1}
            max={1440}
            value={node.minutes}
            aria-label={`Minutes to wait in block ${index + 1}`}
            onChange={(e) => onChange({ ...node, minutes: Number(e.target.value) })}
          />
          <span>minutes</span>
        </div>
      );
      break;
    case 'condition':
      body = (
        <div className="field-row">
          <span>Continue only if the previous run</span>
          <select
            value={node.check}
            aria-label={`Condition of block ${index + 1}`}
            onChange={(e) => {
              const check = e.target.value as 'succeeded' | 'failed' | 'contains';
              onChange(
                check === 'contains'
                  ? { id: node.id, kind: 'condition', check, text: node.text ?? '' }
                  : { id: node.id, kind: 'condition', check },
              );
            }}
          >
            <option value="succeeded">succeeded</option>
            <option value="failed">failed</option>
            <option value="contains">answered with a text containing</option>
          </select>
          {node.check === 'contains' && (
            <input
              value={node.text ?? ''}
              onChange={(e) => onChange({ ...node, text: e.target.value })}
              placeholder="e.g. in stock"
              aria-label={`Text to look for in block ${index + 1}`}
            />
          )}
        </div>
      );
      break;
    case 'notify':
      body = (
        <input
          value={node.message}
          onChange={(e) => onChange({ ...node, message: e.target.value })}
          placeholder="e.g. The lamp costs {{previous}}"
          aria-label={`Message of block ${index + 1}`}
        />
      );
      break;
  }
  return (
    <section className={`card block ${node.kind}`} aria-label={`Block ${index + 1}: ${info.label}`}>
      <div className="block-title">
        <span className="block-icon" aria-hidden>
          {info.icon}
        </span>
        <strong className="grow">
          {index + 1}. {info.label}
        </strong>
        <button
          type="button"
          className="small"
          aria-label={`Move block ${index + 1} up`}
          disabled={index === 0}
          onClick={() => onMove(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="small"
          aria-label={`Move block ${index + 1} down`}
          disabled={index === count - 1}
          onClick={() => onMove(1)}
        >
          ↓
        </button>
        <button
          type="button"
          className="small"
          aria-label={`Delete block ${index + 1}`}
          disabled={count === 1}
          onClick={onDelete}
        >
          ✕
        </button>
      </div>
      {body}
    </section>
  );
}

/** What "Replay" will do for this block, as it is now. */
function ReplayHint({ node }: { node: Extract<WorkflowNode, { kind: 'run' }> }) {
  const { recording } = node;
  if (!recording || recording.goal !== node.goal) {
    return (
      <p className="hint small">
        The first run uses the model and is recorded. The next ones repeat its actions
        {recording ? ' (this goal was edited, so it will be recorded again)' : ''}.
      </p>
    );
  }
  const count = recording.steps.reduce((sum, s) => sum + s.actions.length, 0);
  return (
    <>
      <p className="hint small">
        Repeats {count} recorded action{count === 1 ? '' : 's'}. If the page has changed, the model
        does that step and you are asked whether to keep the correction.
      </p>
      {recording.choice && (
        <p className="warning small">
          This goal picks something from the page. A replay picks the same thing every time, even if
          another one is now cheaper, newer or first.
        </p>
      )}
    </>
  );
}

function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segments" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'segment small selected' : 'segment small'}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

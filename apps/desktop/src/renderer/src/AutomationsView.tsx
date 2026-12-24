import { useEffect, useState, type ReactNode } from 'react';
import type {
  AutomationView,
  ModelsState,
  RecordedAutomationView,
  Schedule,
  TableData,
  TableView,
  Trigger,
  Workflow,
  WorkflowNode,
  WorkflowNodeKind,
} from '../../shared/ipc';
import { api } from './api';
import {
  BLOCK_GROUPS,
  blockInfo,
  copiedValues,
  isTaskNode,
  needsModel,
  newNode,
  nodeSummary,
} from './blocks';
import { CreateAutomation } from './CreateAutomation';
import { readable } from './errors';
import { timeAgo } from './format';
import { STATUS_LABEL } from './SessionsView';
import { ExportButtons, ProposalCard, TableBlock, TableResults } from './TableParts';
import { FailureChoice, TaskFields } from './TaskFields';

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
  /** What to look at, for a draft made by the model, from an example or from a recording. */
  notes?: string[];
}

const newDraft = (name: string, workflow: Workflow, notes: string[] = []): Draft => ({
  name,
  workflow,
  enabled: true,
  catchUp: true,
  table: null,
  notes,
});

const draftOf = (a: AutomationView, table: TableView | null, notes: string[] = []): Draft => ({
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
  notes,
});

/**
 * The home of the app: say what to automate, check the blocks, then save, run or schedule them.
 * Below, the automations there are.
 */
export function AutomationsView({
  models,
  ready,
  onRun,
  onOpenModels,
  onRecord,
  recorded,
}: {
  models: ModelsState | null;
  ready: boolean;
  onRun: () => void;
  onOpenModels: () => void;
  onRecord: () => void;
  /** What was just recorded: opened here, to be checked. */
  recorded: RecordedAutomationView | null;
}) {
  const [automations, setAutomations] = useState<AutomationView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    const unsubscribe = api.onAutomationsChanged(setAutomations);
    void api.automations().then(setAutomations);
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!recorded) return;
    // It is saved, and in the list: never replace what the user was editing.
    setDraft((current) => current ?? draftOf(recorded.automation, null, recorded.notes));
  }, [recorded]);

  if (draft) {
    return (
      <WorkflowEditor
        draft={draft}
        ready={ready}
        onChange={setDraft}
        onClose={() => setDraft(null)}
        onSaveAndRun={(id) => {
          onRun();
          void api.runAutomation(id);
        }}
      />
    );
  }

  return (
    <div className="page">
      <CreateAutomation
        models={models}
        ready={ready}
        onOpenModels={onOpenModels}
        onRecord={onRecord}
        // A description may take a while: never replace what the user opened meanwhile.
        onDraft={(made) =>
          setDraft((current) => current ?? newDraft(made.name, made.workflow, made.notes))
        }
      />

      <header className="section-header">
        <h2>Your automations</h2>
        <span className="hint">{automations.length}</span>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            setDraft(newDraft('', { trigger: { kind: 'manual' }, nodes: [newNode('open')] }))
          }
        >
          New automation
        </button>
      </header>

      {automations.length === 0 && (
        <div className="empty-detail">
          <p className="hint">
            No automations yet. Describe one above, record it, start from an example, or build it
            block by block with <strong>New automation</strong>.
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
              setDraft(draftOf(a, a.table ? await api.automationTable(a.id) : null));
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
  const canRun = ready || !a.workflow.nodes.some(needsModel);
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
  ready,
  onChange,
  onClose,
  onSaveAndRun,
}: {
  draft: Draft;
  ready: boolean;
  onChange: (draft: Draft) => void;
  onClose: () => void;
  onSaveAndRun: (id: string) => void;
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

  const canRun = ready || !nodes.some(needsModel);
  const columns = draft.table?.columns ?? [];
  const values = [...new Set([...columns, ...copiedValues(nodes)])];

  const save = async (thenRun: boolean) => {
    setSaving(true);
    setError('');
    try {
      const saved = await api.saveAutomation({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        workflow: draft.workflow,
        enabled: draft.enabled,
        catchUp: draft.catchUp,
        ...(draft.newTable === undefined ? {} : { table: draft.newTable }),
      });
      onClose();
      if (thenRun) onSaveAndRun(saved.id);
    } catch (e) {
      setError(readable(e));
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
        <button
          type="button"
          className="secondary"
          disabled={saving || !canRun}
          title={canRun ? 'Watch it once in the Browser section' : 'Choose a model first'}
          onClick={() => void save(true)}
        >
          Save and run
        </button>
        <button type="button" disabled={saving} onClick={() => void save(false)}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </header>
      {draft.notes && draft.notes.length > 0 && (
        <div className="warning draft-notes" role="note">
          <strong>{draft.id ? 'Before you run it' : 'Before you save'}</strong>
          <ul>
            {draft.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}
      <label className="workflow-name">
        <span className="label">Name</span>
        <input
          value={draft.name}
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
          placeholder="e.g. Morning price check"
          maxLength={120}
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
              values={[...new Set([...columns, ...copiedValues(nodes, i)])]}
              onChange={(n) => updateNode(i, n)}
              onMove={(by) => move(i, by)}
              onDelete={() => setNodes(nodes.filter((_, j) => j !== i))}
            />
          </div>
        ))}
        <Connector onInsert={(kind) => insert(nodes.length, kind)} last />
        <p className="hint small flow-tip">
          In any text:{' '}
          {values.map((name) => (
            <span key={name}>
              <code>{`{{${name}}}`}</code>,{' '}
            </span>
          ))}
          <code>{'{{previous}}'}</code> (the last text found), <code>{'{{today}}'}</code>,{' '}
          <code>{'{{now}}'}</code>. Write passwords as <code>{'{{secret:name}}'}</code> (Settings →
          Secrets).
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
        <div
          className="block-menu"
          role="menu"
          // At the end of the list, the menu would open below the window.
          ref={(menu) => menu?.scrollIntoView({ block: 'nearest' })}
        >
          {BLOCK_GROUPS.map((group) => (
            <div key={group.title} role="group" aria-label={group.title}>
              <div className="label">{group.title}</div>
              {group.blocks.map((b) => (
                <button
                  key={b.kind}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onInsert(b.kind);
                    setOpen(false);
                  }}
                >
                  <span className="block-icon" aria-hidden>
                    {b.icon}
                  </span>{' '}
                  <strong>{b.label}</strong>
                  <span className="hint small"> {b.hint}</span>
                </button>
              ))}
            </div>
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
  values,
  onChange,
  onMove,
  onDelete,
}: {
  index: number;
  node: WorkflowNode;
  count: number;
  /** Names that this block can compare: columns, and what the blocks before it copy. */
  values: string[];
  onChange: (node: WorkflowNode) => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
}) {
  const info = blockInfo(node.kind);
  let body: ReactNode;
  switch (node.kind) {
    default:
      if (isTaskNode(node)) {
        body = <TaskFields node={node} number={index + 1} onChange={onChange} />;
      }
      break;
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
          <FailureChoice
            value={node.onFailure}
            onChange={(onFailure) => onChange({ ...node, onFailure })}
          />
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
      body = <ConditionFields node={node} number={index + 1} values={values} onChange={onChange} />;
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

type Condition = Extract<WorkflowNode, { kind: 'condition' }>;

/** Compare a value, or look at how the previous block ended. No model is involved. */
function ConditionFields({
  node,
  number,
  values,
  onChange,
}: {
  node: Condition;
  number: number;
  values: string[];
  onChange: (node: Condition) => void;
}) {
  const about =
    node.check === 'succeeded' || node.check === 'failed' ? 'block' : (node.of ?? 'last');
  const { id, kind } = node;
  // A value named here that no block copies any more stays visible, to be corrected.
  const names = node.of && !values.includes(node.of) ? [node.of, ...values] : values;
  return (
    <div className="field-row">
      <span>Go on only if</span>
      <select
        value={about}
        aria-label={`What block ${number} looks at`}
        onChange={(e) => {
          const next = e.target.value;
          if (next === 'block') return onChange({ id, kind, check: 'succeeded' });
          const check =
            node.check === 'succeeded' || node.check === 'failed' ? 'contains' : node.check;
          const text = node.text ?? '';
          onChange({ id, kind, check, text, ...(next === 'last' ? {} : { of: next }) });
        }}
      >
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
        <option value="last">the last text found</option>
        <option value="block">the previous block</option>
      </select>
      <select
        value={node.check}
        aria-label={`Condition of block ${number}`}
        onChange={(e) => onChange({ ...node, check: e.target.value as Condition['check'] })}
      >
        {about === 'block' ? (
          <>
            <option value="succeeded">succeeded</option>
            <option value="failed">failed</option>
          </>
        ) : (
          <>
            <option value="below">is below</option>
            <option value="above">is above</option>
            <option value="contains">contains</option>
          </>
        )}
      </select>
      {about !== 'block' && (
        <input
          value={node.text ?? ''}
          onChange={(e) => onChange({ ...node, text: e.target.value })}
          placeholder={node.check === 'contains' ? 'e.g. in stock' : 'e.g. 200'}
          aria-label={`Compared with, in block ${number}`}
        />
      )}
    </div>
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

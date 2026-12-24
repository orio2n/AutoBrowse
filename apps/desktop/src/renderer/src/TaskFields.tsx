import type { ReactNode } from 'react';
import type { TaskNode, WorkflowNode } from '../../shared/ipc';

const PASSWORD_FIELD = /\b(password|passcode|mot de passe|mdp|passwort|contraseña|senha)\b/i;

/** What a block that works in the page needs to know, in one or two short fields. */
export function TaskFields({
  node,
  number,
  onChange,
}: {
  node: TaskNode;
  /** The block's place, for the names screen readers give its fields. */
  number: number;
  onChange: (node: TaskNode) => void;
}) {
  let fields: ReactNode;
  switch (node.kind) {
    case 'open':
      fields = (
        <input
          value={node.url}
          onChange={(e) => onChange({ ...node, url: e.target.value })}
          placeholder="e.g. shop.example/lamp"
          aria-label={`Address of block ${number}`}
          spellCheck={false}
        />
      );
      break;

    case 'fill':
      fields = (
        <>
          <Rows
            rows={node.fields}
            add="+ Add a field"
            empty={{ field: '', value: '' }}
            onChange={(next) => onChange({ ...node, fields: next })}
            render={(row, i, set) => (
              <>
                <input
                  value={row.field}
                  onChange={(e) => set({ ...row, field: e.target.value })}
                  placeholder="Field, e.g. Email"
                  aria-label={`Field ${i + 1} of block ${number}`}
                />
                <input
                  value={row.value}
                  onChange={(e) => set({ ...row, value: e.target.value })}
                  placeholder="What to put, e.g. {{email}}"
                  aria-label={`Value ${i + 1} of block ${number}`}
                  spellCheck={false}
                />
              </>
            )}
          />
          {node.fields.some(
            (f) => PASSWORD_FIELD.test(f.field) && f.value && !f.value.includes('{{'),
          ) && (
            <p className="warning small">
              This password would be kept in clear. Store it in Settings → Secrets and write{' '}
              <code>{'{{secret:name}}'}</code> here, or add the site in Accounts: the browser then
              signs in by itself.
            </p>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={node.enter ?? false}
              onChange={(e) => {
                const { enter: _enter, ...rest } = node;
                onChange(e.target.checked ? { ...rest, enter: true } : rest);
              }}
            />
            Then press Enter (for a search box)
          </label>
          <p className="hint small">
            For a box to tick, write <strong>yes</strong> or <strong>no</strong>. For a list, write
            the option.
          </p>
        </>
      );
      break;

    case 'click':
      fields = (
        <>
          <input
            value={node.what}
            onChange={(e) => onChange({ ...node, what: e.target.value })}
            placeholder="The button or link, e.g. Sign up"
            aria-label={`What to click in block ${number}`}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={node.optional ?? false}
              onChange={(e) => {
                const { optional: _optional, ...rest } = node;
                onChange(e.target.checked ? { ...rest, optional: true } : rest);
              }}
            />
            Only if it is there (a pop-up to close, a “Log in” link)
          </label>
        </>
      );
      break;

    case 'extract':
      fields = (
        <>
          <Rows
            rows={node.values}
            add="+ Get something else"
            empty={{ name: '' }}
            onChange={(next) => onChange({ ...node, values: next })}
            render={(row, i, set) => (
              <>
                <input
                  value={row.name}
                  onChange={(e) => set({ ...row, name: e.target.value })}
                  placeholder="Name, e.g. price"
                  aria-label={`Name ${i + 1} of block ${number}`}
                  maxLength={40}
                />
                <input
                  value={row.what ?? ''}
                  onChange={(e) =>
                    set(
                      e.target.value
                        ? { name: row.name, what: e.target.value }
                        : { name: row.name },
                    )
                  }
                  placeholder="What it is, if the name is not enough"
                  aria-label={`What to get ${i + 1} in block ${number}`}
                />
              </>
            )}
          />
          <p className="hint small">
            Copied word for word from the page, or left empty when it is not there. The next blocks
            use it as{' '}
            <code>{`{{${node.values.find((v) => v.name.trim())?.name.trim() ?? 'price'}}}`}</code>.
          </p>
        </>
      );
      break;

    case 'check':
      fields = (
        <>
          <input
            value={node.question}
            onChange={(e) => onChange({ ...node, question: e.target.value })}
            placeholder="A yes-or-no question, e.g. Is the lamp in stock?"
            aria-label={`Question of block ${number}`}
          />
          <label className="field-row">
            <span>Go on only if the answer is</span>
            <select
              value={node.expect}
              onChange={(e) => onChange({ ...node, expect: e.target.value as 'yes' | 'no' })}
            >
              <option value="yes">yes</option>
              <option value="no">no</option>
            </select>
          </label>
        </>
      );
      break;

    case 'summarize':
      fields = (
        <>
          <label className="field-row">
            <span>Summarize</span>
            <select
              value={node.source}
              onChange={(e) => onChange({ ...node, source: e.target.value as 'page' | 'results' })}
            >
              <option value="page">the page</option>
              <option value="results">what the blocks before found</option>
            </select>
          </label>
          <input
            value={node.focus ?? ''}
            onChange={(e) => {
              const { focus: _focus, ...rest } = node;
              onChange(e.target.value ? { ...rest, focus: e.target.value } : rest);
            }}
            placeholder="What matters to you (optional), in the language you want"
            aria-label={`What matters in block ${number}`}
          />
        </>
      );
      break;
  }

  return (
    <>
      {fields}
      <FoundTargets node={node} />
      <FailureChoice value={node.onFailure} onChange={(v) => onChange({ ...node, onFailure: v })} />
    </>
  );
}

export function FailureChoice({
  value,
  onChange,
}: {
  value: 'stop' | 'continue';
  onChange: (value: 'stop' | 'continue') => void;
}) {
  return (
    <label className="field-row failure">
      <span>If it fails,</span>
      <select value={value} onChange={(e) => onChange(e.target.value as 'stop' | 'continue')}>
        <option value="stop">stop the automation</option>
        <option value="continue">go on with the next block</option>
      </select>
    </label>
  );
}

/** The controls used last time or in the recording, so that the user can tell a wrong one. */
function FoundTargets({ node }: { node: WorkflowNode }) {
  if (node.kind !== 'fill' && node.kind !== 'click') return null;
  const words = node.kind === 'fill' ? node.fields.map((f) => f.field) : [node.what];
  const found = Object.entries(node.targets ?? {}).filter(([name]) => words.includes(name));
  if (found.length === 0) return null;
  return (
    <p className="hint small">
      Found on the page:{' '}
      {found
        .map(
          ([name, target]) =>
            `${name} → ${target.role} “${target.name}”${target.nth === undefined ? '' : `, number ${target.nth + 1} with this name`}`,
        )
        .join('; ')}
      . If one is wrong, write its exact label.
    </p>
  );
}

/** Lines of two fields each, with a button to remove one and another to add one. */
function Rows<T>({
  rows,
  empty,
  add,
  render,
  onChange,
}: {
  rows: readonly T[];
  empty: T;
  add: string;
  render: (row: T, index: number, set: (row: T) => void) => ReactNode;
  onChange: (rows: T[]) => void;
}) {
  return (
    <div className="pair-rows">
      {rows.map((row, i) => (
        <div key={i} className="pair-row">
          {render(row, i, (next) => onChange(rows.map((r, j) => (j === i ? next : r))))}
          <button
            type="button"
            className="link"
            aria-label={`Remove line ${i + 1}`}
            disabled={rows.length === 1}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            ×
          </button>
        </div>
      ))}
      <button type="button" className="link pair-add" onClick={() => onChange([...rows, empty])}>
        {add}
      </button>
    </div>
  );
}

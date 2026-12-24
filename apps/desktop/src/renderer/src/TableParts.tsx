import { useEffect, useRef, useState } from 'react';
import type { AutomationView, TableData, TableView } from '../../shared/ipc';
import { api } from './api';
import { readable } from './errors';
import { STATUS_LABEL } from './SessionsView';

const PREVIEW_ROWS = 3;

/** In the editor: the CSV file an automation runs for, and the columns to use in blocks. */
export function TableBlock({
  table,
  onChange,
}: {
  table: { fileName: string; columns: string[]; total: number; rows: string[][] } | null;
  onChange: (table: TableData | null) => void;
}) {
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const read = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    try {
      onChange(await api.parseTable(file.name, new Uint8Array(await file.arrayBuffer())));
    } catch (e) {
      setError(readable(e));
    } finally {
      // The same file can be chosen again after it was corrected.
      if (input.current) input.current.value = '';
    }
  };

  return (
    <section className="card block table-block" aria-label="Rows of a CSV file">
      <div className="block-title">
        <span className="block-icon" aria-hidden>
          ▦
        </span>
        <strong className="grow">For each row of a CSV file (optional)</strong>
        {table && (
          <button type="button" className="small" onClick={() => onChange(null)}>
            Remove
          </button>
        )}
      </div>
      {table ? (
        <>
          <p className="hint">
            {table.fileName} · {table.total} row{table.total === 1 ? '' : 's'}. The blocks run once
            per row. A row that fails does not stop the others.
          </p>
          <div className="chips" aria-label="Columns">
            {table.columns.map((name) => (
              <button
                key={name}
                type="button"
                className="pill column"
                title="Copy, then paste it in a block"
                onClick={() => void navigator.clipboard.writeText(`{{${name}}}`)}
              >
                {`{{${name}}}`}
              </button>
            ))}
          </div>
          <TableGrid columns={table.columns} rows={table.rows.slice(0, PREVIEW_ROWS)} />
          {table.total > PREVIEW_ROWS && (
            <p className="hint small">
              … and {table.total - PREVIEW_ROWS} more. Write a column in a block as{' '}
              <code>{`{{${table.columns[0]}}}`}</code>.
            </p>
          )}
        </>
      ) : (
        <p className="hint">
          Its first line names the columns. Use them in blocks: <code>{'{{email}}'}</code> types the
          email of each row.
        </p>
      )}
      <div>
        <button type="button" className="secondary" onClick={() => input.current?.click()}>
          {table ? 'Choose another file' : 'Choose a CSV file'}
        </button>
      </div>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <input
        ref={input}
        type="file"
        accept=".csv,.tsv,.txt,text/csv"
        hidden
        aria-label="CSV file"
        onChange={(e) => void read(e.target.files?.[0])}
      />
    </section>
  );
}

function TableGrid({ columns, rows }: { columns: string[]; rows: string[][] }) {
  return (
    <div className="table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            {columns.map((name) => (
              <th key={name}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((value, j) => (
                <td key={j}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The rows of an automation with their results, kept up to date while it runs. */
export function TableResults({ automation }: { automation: AutomationView }) {
  const [table, setTable] = useState<TableView | null>(null);
  const { id, table: summary, runningRow } = automation;
  useEffect(() => {
    let current = true;
    void api.automationTable(id).then((t) => {
      if (current) setTable(t);
    });
    return () => {
      current = false;
    };
  }, [id, summary?.done, summary?.failed, runningRow]);
  if (!table) return null;
  // Values copied from the pages, one column each, as in the exported file.
  const names = [...new Set(table.rows.flatMap((r) => Object.keys(r.found ?? {})))];
  return (
    <TableGrid
      columns={['#', ...table.columns, ...names, 'status', 'result']}
      rows={table.rows.map((row, i) => [
        String(i + 1),
        ...row.values,
        ...names.map((name) => row.found?.[name] ?? ''),
        runningRow === i
          ? 'Running…'
          : row.status
            ? (STATUS_LABEL[row.status as keyof typeof STATUS_LABEL] ?? row.status)
            : 'Not run',
        row.result ?? '',
      ])}
    />
  );
}

export function ExportButtons({ id }: { id: string }) {
  const [message, setMessage] = useState('');
  const save = async (format: 'csv' | 'json') => {
    setMessage('');
    try {
      const path = await api.exportResults(id, format);
      if (path) setMessage(`Saved to ${path}`);
    } catch (e) {
      setMessage(readable(e));
    }
  };
  return (
    <div className="export">
      <span className="hint small">Export results:</span>
      <button type="button" className="link small" onClick={() => void save('csv')}>
        CSV
      </button>
      <button type="button" className="link small" onClick={() => void save('json')}>
        JSON
      </button>
      {message && (
        <span className="hint small export-message" role="status">
          {message}
        </span>
      )}
    </div>
  );
}

/** A run to repeat without the model, or a correction: the user decides. */
export function ProposalCard({ automation }: { automation: AutomationView }) {
  const { proposal } = automation;
  if (!proposal) return null;
  const corrected = proposal.changes.length > 0;
  const count = proposal.recording.steps.reduce((sum, s) => sum + s.actions.length, 0);
  return (
    <div className="proposal" role="group" aria-label="Proposed recording">
      <strong>{corrected ? 'The site changed' : 'Replay without the model next time?'}</strong>
      {corrected ? (
        <>
          <span className="hint small">The model found another way. Use it from now on?</span>
          <ul>
            {proposal.changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        </>
      ) : (
        <span className="hint small">
          The {count} action{count === 1 ? '' : 's'} of this run can be repeated, faster and without
          loading a model. Risky actions still ask you first.
        </span>
      )}
      <div className="row">
        <button
          type="button"
          className="small"
          onClick={() => void api.answerProposal(automation.id, true)}
        >
          {corrected ? 'Use the correction' : 'Yes, replay it'}
        </button>
        <button
          type="button"
          className="small secondary"
          onClick={() => void api.answerProposal(automation.id, false)}
        >
          No
        </button>
      </div>
    </div>
  );
}

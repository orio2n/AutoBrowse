import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AutomationView, TableData, TableRowView, TableView } from '../shared/ipc';
import { readJson, writeJson } from './store';

/**
 * Tables: a CSV file whose rows an automation runs for, one by one, and the files results are
 * exported to. Each automation's table is its own JSON file, with the result of every row.
 */

export const MAX_ROWS = 1000;
const MAX_COLUMNS = 50;
const MAX_BYTES = 5 * 1024 * 1024;

/** Excel saves CSV as UTF-8, UTF-16 or, in many countries, Windows-1252. */
function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Cells of a CSV text (RFC 4180: quotes, doubled quotes, line breaks inside quotes). */
function parseCells(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (c === delimiter) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (quoted) throw new Error('This file has a quote (") that is never closed');
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows.filter((r) => r.some((value) => value.trim() !== ''));
}

/** Read a CSV file: comma, semicolon or tab, whichever splits its first line the most. */
export function parseTable(fileName: string, bytes: Uint8Array): TableData {
  if (bytes.length > MAX_BYTES) throw new Error('This file is over 5 MB');
  const text = decode(bytes).replace(/^\uFEFF/, '');
  const firstLine = (/^(?:"(?:[^"]|"")*"|[^\r\n"])*/.exec(text)?.[0] ?? '').replace(
    /"(?:[^"]|"")*"/g,
    '',
  );
  const delimiter = [',', ';', '\t']
    .map((d) => ({ d, n: firstLine.split(d).length }))
    .sort((a, b) => b.n - a.n)[0]!.d;
  const [header, ...body] = parseCells(text, delimiter);
  if (!header || body.length === 0) {
    throw new Error('This file needs a first line with column names, then at least one row');
  }
  if (header.length > MAX_COLUMNS) throw new Error(`${MAX_COLUMNS} columns at most`);
  if (body.length > MAX_ROWS) {
    throw new Error(`${body.length} rows: ${MAX_ROWS} at most. Split the file in several.`);
  }
  const columns: string[] = [];
  header.forEach((raw, i) => {
    // Braces and colons would clash with {{column}} and {{secret:name}}.
    const name = raw.replace(/[{}:]/g, ' ').replace(/\s+/g, ' ').trim() || `column ${i + 1}`;
    columns.push(uniqueName(name, columns));
  });
  return {
    fileName,
    columns,
    delimiter,
    rows: body.map((cells) => columns.map((_, i) => (cells[i] ?? '').trim())),
  };
}

function uniqueName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  let unique = name;
  for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${name} ${n}`;
  return unique;
}

/** Check a table sent by the UI. */
export function readTable(input: unknown): TableData {
  const value = (input ?? {}) as Partial<TableData>;
  const text = (v: unknown): v is string => typeof v === 'string';
  if (
    !text(value.fileName) ||
    !text(value.delimiter) ||
    !Array.isArray(value.columns) ||
    !value.columns.every(text) ||
    value.columns.length > MAX_COLUMNS ||
    !Array.isArray(value.rows) ||
    value.rows.length === 0 ||
    value.rows.length > MAX_ROWS ||
    !value.rows.every(
      (r) => Array.isArray(r) && r.length === value.columns!.length && r.every(text),
    )
  ) {
    throw new Error('Invalid table');
  }
  return {
    fileName: value.fileName.slice(0, 200),
    delimiter: [',', ';', '\t'].includes(value.delimiter) ? value.delimiter : ',',
    columns: value.columns,
    rows: value.rows,
  };
}

/** The tables of automations, one file each. */
export class TableStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Invalid automation id');
    return join(this.dir, `${id}.json`);
  }

  get(id: string): TableView | null {
    return readJson<TableView | null>(this.file(id), null);
  }

  set(id: string, data: TableData | null): TableView | null {
    if (!data) {
      rmSync(this.file(id), { force: true });
      return null;
    }
    const table: TableView = { ...data, rows: data.rows.map((values) => ({ values })) };
    writeJson(this.file(id), table);
    return table;
  }

  save(id: string, table: TableView): void {
    writeJson(this.file(id), table);
  }
}

export function summarizeTable(table: TableView): NonNullable<AutomationView['table']> {
  return {
    fileName: table.fileName,
    columns: table.columns,
    total: table.rows.length,
    done: table.rows.filter((r) => r.status === 'done').length,
    failed: table.rows.filter((r) => r.status && r.status !== 'done').length,
  };
}

/** A row as `{{column}}` values. */
export function rowValues(table: TableView, row: TableRowView): Record<string, string> {
  return Object.fromEntries(table.columns.map((name, i) => [name, row.values[i] ?? '']));
}

// ── export ──────────────────────────────────────────────────────────────────

/** Column names and rows of an automation's results: its table's rows, or else its past runs. */
function resultRows(
  automation: Pick<AutomationView, 'history'>,
  table: TableView | null,
): { columns: string[]; rows: string[][] } {
  // Each value copied from the pages has its own column.
  const names = [
    ...new Set((table?.rows ?? automation.history).flatMap((r) => Object.keys(r.found ?? {}))),
  ];
  const found = (r: { found?: Record<string, string> }) => names.map((n) => r.found?.[n] ?? '');
  const columns = table ? [...table.columns] : ['date', 'started by', 'status'];
  const ends = table ? ['result', 'status', 'date'] : ['result'];
  for (const name of [...names, ...ends]) columns.push(uniqueName(name, columns));
  return {
    columns,
    rows: table
      ? table.rows.map((r) => [
          ...r.values,
          ...found(r),
          r.result ?? '',
          r.status ?? 'not run',
          r.at ?? '',
        ])
      : automation.history.map((r) => [r.at, r.trigger, r.status, ...found(r), r.message]),
  };
}

/**
 * A cell that starts like a formula would run in Excel, and results come from web pages: such a
 * cell gets a leading apostrophe. Plain numbers and phone numbers are left alone.
 */
function csvCell(value: string, delimiter: string): string {
  const safe =
    /^[=+\-@\t\r]/.test(value) && !/^[+-]?[\d\s.,()/-]+$/.test(value) ? `'${value}` : value;
  return safe.includes(delimiter) || /["\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function exportResults(
  automation: Pick<AutomationView, 'history'>,
  table: TableView | null,
  format: 'csv' | 'json',
): string {
  const { columns, rows } = resultRows(automation, table);
  if (format === 'json') {
    const items = rows.map((r) => Object.fromEntries(columns.map((name, i) => [name, r[i]])));
    return `${JSON.stringify(items, null, 2)}\n`;
  }
  // Same separator as the file that came in; the mark tells Excel that the file is UTF-8.
  const delimiter = table?.delimiter ?? ',';
  const lines = [columns, ...rows].map((r) => r.map((c) => csvCell(c, delimiter)).join(delimiter));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

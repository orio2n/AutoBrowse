import { describe, expect, it } from 'vitest';
import { exportResults, parseTable } from './table';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('tables', () => {
  it('reads files as Excel saves them, in French too', () => {
    // "Prénom;Ville" in Windows-1252, where é is a single byte.
    const latin = Uint8Array.from([...'Prénom;Ville\r\nZoé;Lyon\r\n'].map((c) => c.charCodeAt(0)));
    expect(parseTable('a.csv', latin)).toMatchObject({
      delimiter: ';',
      columns: ['Prénom', 'Ville'],
      rows: [['Zoé', 'Lyon']],
    });
    const quoted = parseTable('b.csv', bytes('\uFEFFname,note\nAda,"a, ""b""\nc"\nBob\n'));
    expect(quoted.rows).toEqual([
      ['Ada', 'a, "b"\nc'],
      ['Bob', ''],
    ]);
  });

  it('exports rows with their results, without letting a page write a formula', () => {
    const table = {
      ...parseTable('a.csv', bytes('name;result\nAda;x\nBob;y')),
      rows: [
        {
          values: ['Ada', 'x'],
          status: 'done' as const,
          result: '=HYPERLINK("http://bad")',
          at: 'T',
        },
        { values: ['Bob', '-5'] },
      ],
    };
    expect(exportResults({ history: [] }, table, 'csv')).toBe(
      '\uFEFFname;result;result 2;status;date\r\n' +
        `Ada;x;"'=HYPERLINK(""http://bad"")";done;T\r\n` +
        'Bob;-5;;not run;\r\n',
    );
    expect(JSON.parse(exportResults({ history: [] }, table, 'json'))[1]).toEqual({
      name: 'Bob',
      result: '-5',
      'result 2': '',
      status: 'not run',
      date: '',
    });
  });
});

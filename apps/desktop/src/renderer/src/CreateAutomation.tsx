import { useState, type FormEvent } from 'react';
import { DEMO_URL } from '../../shared/demo';
import type { AutomationDraftView, ModelsState, Workflow } from '../../shared/ipc';
import { api } from './api';
import { newId } from './blocks';
import { readable } from './errors';
import { GettingStarted } from './GettingStarted';

const day = (time: string, days: number[] = []): Workflow['trigger'] => ({
  kind: 'schedule',
  schedule: { every: 'day', times: [time], days },
});
const stop = 'stop' as const;

/**
 * Automations to start from: blocks in place, and what is left to say in the notes. The first one
 * has nothing left to say: it runs as it is, on the demo page.
 */
const TEMPLATES: { icon: string; title: string; hint: string; make: () => AutomationDraftView }[] =
  [
    {
      icon: '▷',
      title: 'Try the demo',
      hint: 'Ready to run, on a shop built into the app',
      make: () => ({
        name: 'Ask about a lamp',
        workflow: {
          trigger: { kind: 'manual' },
          nodes: [
            { id: newId(), kind: 'open', url: DEMO_URL, onFailure: stop },
            { id: newId(), kind: 'extract', values: [{ name: 'price' }], onFailure: stop },
            { id: newId(), kind: 'condition', of: 'price', check: 'below', text: '30' },
            {
              id: newId(),
              kind: 'fill',
              fields: [
                { field: 'Name', value: 'Ada Martin' },
                { field: 'Email', value: 'ada@example.com' },
                { field: 'Message', value: 'Hello, is the lamp still available at {{price}}?' },
              ],
              onFailure: stop,
            },
            { id: newId(), kind: 'click', what: 'Send', onFailure: stop },
          ],
        },
        notes: [
          'Nothing to fill in: press Save and run to watch it. The shop is made up, and the message stays on this PC.',
          'The model reads the price, the app compares it, and sending the message waits for your OK.',
        ],
      }),
    },
    {
      icon: '▤',
      title: 'Watch a price',
      hint: 'Every day, tell me when it drops',
      make: () => ({
        name: 'Watch a price',
        workflow: {
          trigger: day('09:00'),
          nodes: [
            { id: newId(), kind: 'open', url: '', onFailure: stop },
            { id: newId(), kind: 'extract', values: [{ name: 'price' }], onFailure: stop },
            { id: newId(), kind: 'condition', of: 'price', check: 'below', text: '' },
            { id: newId(), kind: 'notify', message: 'The price is now {{price}}' },
          ],
        },
        notes: ['Type the address of the product in block 1, and your price in block 3.'],
      }),
    },
    {
      icon: '✎',
      title: 'Fill in a form for each person',
      hint: 'One run per row of a CSV file',
      make: () => ({
        name: 'Fill in a form',
        workflow: {
          trigger: { kind: 'manual' },
          nodes: [
            { id: newId(), kind: 'open', url: '', onFailure: stop },
            {
              id: newId(),
              kind: 'fill',
              fields: [
                { field: 'Name', value: '{{name}}' },
                { field: 'Email', value: '{{email}}' },
              ],
              onFailure: stop,
            },
            { id: newId(), kind: 'click', what: 'Send', onFailure: stop },
          ],
        },
        notes: [
          'Choose a CSV file whose columns are the values to type, here name and email.',
          'Type the address of the form in block 1. Each sending waits for your OK.',
        ],
      }),
    },
    {
      icon: '▦',
      title: 'Collect information from many pages',
      hint: 'A list of addresses in, a table out',
      make: () => ({
        name: 'Collect information',
        workflow: {
          trigger: { kind: 'manual' },
          nodes: [
            { id: newId(), kind: 'open', url: '{{address}}', onFailure: stop },
            {
              id: newId(),
              kind: 'extract',
              values: [
                { name: 'phone' },
                { name: 'opening hours', what: 'the opening hours, one day per line' },
              ],
              onFailure: stop,
            },
          ],
        },
        notes: [
          'Choose a CSV file with a column named address. The results can be exported to CSV, with one column per value.',
        ],
      }),
    },
    {
      icon: '≡',
      title: 'Morning summary',
      hint: 'A page summed up on weekdays',
      make: () => ({
        name: 'Morning summary',
        workflow: {
          trigger: day('08:00', [1, 2, 3, 4, 5]),
          nodes: [
            { id: newId(), kind: 'open', url: '', onFailure: stop },
            { id: newId(), kind: 'summarize', source: 'page', onFailure: stop },
            { id: newId(), kind: 'notify', message: '{{previous}}' },
          ],
        },
        notes: ['Type the address of the page in block 1.'],
      }),
    },
  ];

/** The front door: say what to automate, do it once by hand, or start from an example. */
export function CreateAutomation({
  models,
  ready,
  onOpenModels,
  onRecord,
  onDraft,
}: {
  models: ModelsState | null;
  ready: boolean;
  onOpenModels: () => void;
  /** Do the task by hand in the browser, to have it done again. */
  onRecord: () => void;
  onDraft: (draft: AutomationDraftView) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || busy || !ready) return;
    setBusy(true);
    setError('');
    try {
      onDraft(await api.draftAutomation(text));
      setText('');
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {models && !models.active && <GettingStarted models={models} onOpenModels={onOpenModels} />}
      <form className="card create" onSubmit={(e) => void create(e)}>
        <label htmlFor="describe" className="create-title">
          What do you want to automate?
        </label>
        <textarea
          id="describe"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void create(e);
          }}
          placeholder="e.g. Every weekday at 8:30, check the price of the lamp on shop.example/lamp and tell me when it is under 30 €"
          maxLength={2000}
        />
        <div className="row">
          <button type="submit" disabled={!ready || busy || !text.trim()}>
            {busy ? 'Writing the blocks…' : 'Create the blocks'}
          </button>
          <button
            type="button"
            className="secondary record"
            title="Click through the task once in the browser. No model is needed"
            onClick={onRecord}
          >
            <span className="record-dot" aria-hidden /> Record it myself
          </button>
          <span className="hint">
            {!ready
              ? 'Choose a model to describe it, or record it without one.'
              : busy && models?.active?.status !== 'ready'
                ? 'The model is loading: the first time takes a moment.'
                : 'You check the blocks before anything runs.'}
          </span>
        </div>
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
      </form>
      <div className="templates" aria-label="Start from an example">
        {TEMPLATES.map((t) => (
          <button
            key={t.title}
            type="button"
            className="template"
            onClick={() => onDraft(t.make())}
          >
            <span className="block-icon" aria-hidden>
              {t.icon}
            </span>
            <span>
              <strong>{t.title}</strong>
              <span className="hint small">{t.hint}</span>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

import { useEffect, useRef } from 'react';
import type { RecorderView } from '../../shared/ipc';

/** Beside the page while the user records: what was understood so far, and how to stop. */
export function RecorderPanel({
  recorder,
  busy,
  onFinish,
  onCancel,
}: {
  recorder: RecorderView;
  /** It is being saved. */
  busy: boolean;
  onFinish: () => void;
  onCancel: () => void;
}) {
  const { blocks, notes, full } = recorder;
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'nearest' }), [blocks.length]);

  return (
    <section className="recorder" aria-label="Recording">
      <div className="row">
        <span className="record-dot on" aria-hidden />
        <strong className="grow">Recording</strong>
      </div>
      <p className="hint">
        Do the task in the page, as you usually do: open a site, click, fill in fields. Each action
        becomes a block. The page is real: what you send or buy here is sent or bought.
      </p>
      {blocks.length === 0 ? (
        <p className="hint empty">Start by typing an address above the page.</p>
      ) : (
        <ol className="recorded" aria-live="polite">
          {blocks.map((text, i) => (
            <li key={i} ref={i === blocks.length - 1 ? end : null}>
              {text}
            </li>
          ))}
        </ol>
      )}
      {notes.length > 0 && (
        <ul className="recorded-notes hint small">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {full && <p className="warning small">This is as long as an automation can be.</p>}
      <div className="row">
        <button type="button" className="stop" disabled={busy} onClick={onFinish}>
          {busy ? 'Saving…' : 'Stop and save'}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
          Discard
        </button>
      </div>
    </section>
  );
}

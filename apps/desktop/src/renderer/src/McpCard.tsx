import { useEffect, useState } from 'react';
import type { McpSetup, McpView } from '../../shared/ipc';
import { api } from './api';
import { BrandAvatar } from './Avatar';
import { readable } from './errors';
import { timeOfDay } from './format';

/** Claude Code, or another app of this PC, starting runs over MCP: on or off, and how to connect. */
export function McpCard() {
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<McpView | null>(null);
  const [copied, setCopied] = useState<McpSetup | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void api.preferences().then((p) => setEnabled(p.mcpServer));
    return api.onPreferencesChanged((p) => setEnabled(p.mcpServer));
  }, []);
  useEffect(() => {
    void api.mcpState().then(setState);
    return api.onMcpChanged(setState);
  }, []);

  const copy = (setup: McpSetup) => {
    setError('');
    api.copyMcpSetup(setup).then(
      () => {
        setCopied(setup);
        setTimeout(() => setCopied(null), 1500);
      },
      (e: unknown) => setError(readable(e)),
    );
  };
  const problem = error || (enabled ? state?.error : undefined);

  return (
    <article className={`tile ${enabled ? '' : 'off'}`} aria-label="Claude Code">
      <div className="tile-head">
        <BrandAvatar name="Claude Code" />
        <div className="tile-title grow">
          <strong>Claude Code</strong>
          <span className={`fit-text ${state?.running ? 'gpu' : ''}`}>
            {!state?.running
              ? 'Off'
              : state.lastCallAt
                ? `Connected · last call at ${timeOfDay(state.lastCallAt)}`
                : 'On, waiting for a first call'}
          </span>
        </div>
        <label className="switch" title={enabled ? 'It can start runs' : 'Off'}>
          <input
            type="checkbox"
            checked={enabled}
            aria-label="Let Claude Code use AutoBrowse"
            onChange={(e) => {
              setError('');
              void api.setPreferences({ mcpServer: e.target.checked });
            }}
          />
          <span />
        </label>
      </div>
      <p className="tile-text">
        Ask Claude Code for a task on a website: it starts the run here, follows it and gets the
        result. Works with any app that speaks MCP.
      </p>
      {problem && (
        <p className="error-text" role="alert">
          {problem}
        </p>
      )}
      {state?.running && (
        <>
          <code className="address" title={state.url}>
            {state.url}
          </code>
          <p className="hint small">
            Run the command once in a terminal. Without the <code>claude</code> command, save the
            file as <code>.mcp.json</code> in your project. Both hold your access key: do not share
            them or commit them.
          </p>
          <div className="tile-actions">
            <button type="button" onClick={() => copy('command')}>
              {copied === 'command' ? 'Copied' : 'Copy command'}
            </button>
            <button type="button" className="secondary" onClick={() => copy('json')}>
              {copied === 'json' ? 'Copied' : 'Copy .mcp.json'}
            </button>
            <button
              type="button"
              className="secondary danger"
              onClick={() => {
                if (
                  confirm('Make a new key? Connected apps lose access until you set them up again.')
                ) {
                  void api.renewMcpToken().catch((e: unknown) => setError(readable(e)));
                }
              }}
            >
              New key
            </button>
          </div>
        </>
      )}
    </article>
  );
}

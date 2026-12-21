import { useEffect, useState } from 'react';
import type { DexterView } from '../../shared/ipc';
import { api } from './api';
import { formatBytes } from './format';

const STATUS_LABEL: Record<DexterView['status'], string> = {
  off: 'Off',
  installing: 'Installing…',
  starting: 'Starting…',
  ready: '✓ Ready',
  error: 'Problem',
};

/**
 * Dexter-1, the optional mouse model: the chat model plans, Dexter carries out mouse gestures
 * (drag, sliders, drawing, things without a number) by watching the embedded browser.
 */
export function DexterSection() {
  const [state, setState] = useState<DexterView | null>(null);
  const [showLog, setShowLog] = useState(false);

  useEffect(() => {
    const unsubscribe = api.onDexterChanged(setState);
    void api.dexterState().then((s) => setState((current) => current ?? s));
    return unsubscribe;
  }, []);

  if (!state) return null;
  const busy = state.status === 'installing' || state.status === 'starting';

  return (
    <div className={`model ${state.status === 'ready' ? 'active' : ''}`}>
      <div className="row">
        <strong>Dexter-1 0.8B</strong>
        <span
          className={`fit ${state.status === 'ready' ? 'gpu' : state.status === 'error' ? 'too-large' : 'cpu'}`}
        >
          {STATUS_LABEL[state.status]}
        </span>
      </div>
      <div className="hint">Mouse model · Steelman Labs · Apache-2.0</div>
      <div className="description">
        Lets the agent hand precise mouse work to a second model that watches the page: dragging,
        sliders, drawing, or clicking things the page does not describe. Needs an NVIDIA GPU and its
        own Python server.
      </div>

      {!state.modelFound ? (
        <p className="hint">
          Put a download of SteelmanLabs/Dexter-1-0.8B in <code>{state.modelDir}</code>.
        </p>
      ) : (
        <p className="hint small" title={state.modelDir}>
          Model found in your models folder: {state.modelDir.split(/[\\/]/).pop()} ·{' '}
          {formatBytes(state.modelSizeBytes)}
          {state.missingFiles.length > 0 && (
            <span className="error-text"> · missing {state.missingFiles.join(', ')}</span>
          )}
        </p>
      )}

      {!state.serverInstalled ? (
        <div className="row">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  'Install the Dexter server? AutoBrowse downloads its code from github.com/Steelman-Labs/dexter and its Python packages (PyTorch with CUDA, about 4 GB) with git and uv, into ' +
                    state.serverDir,
                )
              ) {
                void api.installDexter();
              }
            }}
          >
            {state.status === 'installing' ? 'Installing…' : 'Install the Dexter server (≈ 4 GB)'}
          </button>
        </div>
      ) : (
        <div className="row">
          <label className="toggle">
            <input
              type="checkbox"
              checked={state.enabled}
              disabled={busy || !state.modelFound}
              onChange={(e) => void api.setDexterEnabled(e.target.checked)}
            />{' '}
            Let the agent use Dexter for mouse gestures
          </label>
        </div>
      )}

      {state.detail && (
        <p className={state.status === 'error' ? 'error-text' : 'hint small'}>{state.detail}</p>
      )}
      {state.log.length > 0 && (
        <>
          <button type="button" className="link" onClick={() => setShowLog((v) => !v)}>
            {showLog ? 'Hide details' : 'Show details'}
          </button>
          {showLog && <pre className="server-log">{state.log.join('\n')}</pre>}
        </>
      )}
    </div>
  );
}

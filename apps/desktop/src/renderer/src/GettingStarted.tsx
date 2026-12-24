import type { ModelsState } from '../../shared/ipc';
import { api } from './api';
import { formatBytes } from './format';

/** First run: what to do, with the recommended model one click away. */
export function GettingStarted({
  models,
  onOpenModels,
}: {
  models: ModelsState;
  onOpenModels: () => void;
}) {
  const recommended = models.catalog.find((m) => m.recommended);
  const download = recommended?.download;
  return (
    <div className="card getting-started">
      <strong>Get started in three steps</strong>
      <ol>
        <li>
          Download a model. It runs on this PC: nothing is sent anywhere.
          {recommended && !recommended.installed && (
            <div className="row">
              {download?.status === 'downloading' ? (
                <>
                  <progress value={download.receivedBytes} max={download.totalBytes || 1} />
                  <span className="hint">
                    {Math.floor((download.receivedBytes / (download.totalBytes || 1)) * 100)} %
                  </span>
                </>
              ) : (
                <button type="button" onClick={() => api.downloadModel(recommended.source)}>
                  Download {recommended.source.name} ({formatBytes(recommended.source.sizeBytes)})
                </button>
              )}
            </div>
          )}
          {recommended?.installed && (
            <div className="row">
              <button
                type="button"
                onClick={() => void api.useModel({ kind: 'built-in', id: recommended.id })}
              >
                Use {recommended.source.name}
              </button>
            </div>
          )}
          <div>
            <button type="button" className="link" onClick={onOpenModels}>
              Other models
            </button>
          </div>
        </li>
        <li>
          Press <strong>Try the demo</strong> below: its blocks are ready to run, on a shop built
          into the app.
        </li>
        <li>
          Say what to automate, in any language. The model turns it into blocks you can edit, run
          and schedule. Risky actions wait for your OK.
        </li>
      </ol>
    </div>
  );
}

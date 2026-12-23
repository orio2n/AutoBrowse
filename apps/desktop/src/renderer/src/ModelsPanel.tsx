import { useState, type FormEvent } from 'react';
import type { Fit, HubFileView, HubResultView, ModelCardView, ModelsState } from '../../shared/ipc';
import { api } from './api';
import { BrandAvatar } from './Avatar';
import { DexterSection } from './DexterSection';
import { readable } from './errors';
import { formatBytes, formatCount } from './format';
import { Group } from './Group';
import { CloudTab, ServersTab } from './ProvidersPanel';

const FIT_LABEL: Record<Fit, string> = {
  gpu: 'Runs on your GPU',
  cpu: 'CPU only (slower)',
  'too-large': 'Too large for this PC',
};

type Tab = 'pc' | 'servers' | 'cloud';

/** Where the model in use lives, to open the section on its tab. */
function tabOf(state: ModelsState): Tab {
  const choice = state.active?.choice;
  if (choice?.kind === 'server') return 'servers';
  if (choice?.kind !== 'remote') return 'pc';
  const provider = state.providers.find((p) => p.id === choice.providerId);
  return provider && provider.preset !== 'custom' ? 'cloud' : 'servers';
}

export function ModelsPanel({ state }: { state: ModelsState | null }) {
  const [chosen, setChosen] = useState<Tab | null>(null);
  if (!state) return <p className="hint">Looking at your hardware…</p>;
  const tab = chosen ?? tabOf(state);
  const custom = state.providers.filter((p) => p.preset === 'custom').length;
  const tabs: { id: Tab; label: string; hint: string; count: number }[] = [
    {
      id: 'pc',
      label: 'On this PC',
      hint: 'Downloaded and run by AutoBrowse',
      count: [...state.catalog, ...state.others].filter((m) => m.installed).length,
    },
    {
      id: 'servers',
      label: 'Local servers',
      hint: 'Ollama, LM Studio or your own server',
      count: state.servers.length + custom,
    },
    {
      id: 'cloud',
      label: 'Cloud',
      hint: 'With your own API key',
      count: state.providers.length - custom,
    },
  ];

  return (
    <div className="models">
      <ActiveModel state={state} />
      <div className="source-tabs" role="tablist" aria-label="Where models run">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-label={t.label}
            className={tab === t.id ? 'source-tab selected' : 'source-tab'}
            onClick={() => setChosen(t.id)}
          >
            <span className="source-name">
              {t.label}
              {t.count > 0 && <span className="count">{t.count}</span>}
            </span>
            <span className="hint">{t.hint}</span>
          </button>
        ))}
      </div>
      <div className="source-body" role="tabpanel">
        {tab === 'pc' && <PcTab state={state} />}
        {tab === 'servers' && <ServersTab state={state} />}
        {tab === 'cloud' && <CloudTab state={state} />}
      </div>
    </div>
  );
}

const STATUS_TEXT = {
  idle: 'Ready to load',
  loading: 'Loading…',
  ready: 'Ready',
  error: 'Problem',
};

/** The model goals use now, whatever tab is open. */
function ActiveModel({ state }: { state: ModelsState }) {
  const { active } = state;
  if (!active) {
    return (
      <div className="active-model none">
        <span className="dot" />
        <span className="grow">No model chosen yet. Pick one below to run goals.</span>
      </div>
    );
  }
  return (
    <div className={`active-model ${active.status}`}>
      <span className="dot" />
      <BrandAvatar name={active.label} />
      <div className="tile-title grow">
        <span className="hint">Model in use</span>
        <strong>{active.label}</strong>
        <span className={active.status === 'error' ? 'error-text' : 'hint'}>
          {STATUS_TEXT[active.status]}
          {active.detail && ` · ${active.detail}`}
          {active.sentTo
            ? ` · goals and pages are sent to ${active.sentTo}`
            : ' · everything stays on this PC'}
        </span>
      </div>
      {active.choice.kind === 'built-in' &&
        (active.status === 'ready' ? (
          <button
            type="button"
            className="secondary"
            title="Free the memory it uses; it loads again on the next goal"
            onClick={() => void api.unloadModel()}
          >
            Unload
          </button>
        ) : (
          active.status === 'idle' && (
            <button type="button" className="secondary" onClick={() => void api.loadModel()}>
              Load now
            </button>
          )
        ))}
    </div>
  );
}

// ── on this PC ─────────────────────────────────────────────────────────────

function PcTab({ state }: { state: ModelsState }) {
  const activeId = state.active?.choice.kind === 'built-in' ? state.active.choice.id : null;
  const recommended = state.catalog.find((m) => m.recommended);
  const mine = [...state.catalog.filter((m) => m.installed && !m.recommended), ...state.others];
  const rest = state.catalog.filter((m) => !m.installed && !m.recommended);
  return (
    <>
      <Hardware state={state} />
      {recommended && (
        <Group title="Recommended for your PC">
          <ModelCard model={recommended} activeId={activeId} highlight />
        </Group>
      )}
      {mine.length > 0 && (
        <Group title="Your models">
          <div className="card-grid">
            {mine.map((m) => (
              <ModelCard key={m.id} model={m} activeId={activeId} />
            ))}
          </div>
        </Group>
      )}
      {rest.length > 0 && (
        <Group title="Catalog">
          <div className="card-grid">
            {rest.map((m) => (
              <ModelCard key={m.id} model={m} activeId={activeId} />
            ))}
          </div>
        </Group>
      )}
      <Group title="More on Hugging Face">
        <HubSearch state={state} activeId={activeId} />
      </Group>
      <Group title="Mouse model (optional)">
        <DexterSection />
      </Group>
      <p className="hint small">Models are stored in {state.modelsDir}</p>
    </>
  );
}

/** What this PC has, and whether built-in models run on its GPU (the default) or CPU. */
function Hardware({ state }: { state: ModelsState }) {
  const hw = state.hardware;
  if (!hw) return <p className="hint">Detecting hardware…</p>;
  const device = hw.gpu ? state.device : 'cpu';
  return (
    <div className="hardware-bar">
      <div className="tile-title grow">
        <strong>{hw.gpu ? (hw.gpuName ?? 'GPU') : 'No usable GPU'}</strong>
        <span className="hint">
          {hw.gpu && `${formatBytes(hw.vramBytes)} VRAM · ${hw.gpu.toUpperCase()} · `}
          {formatBytes(hw.ramBytes)} RAM
        </span>
      </div>
      <div className="segments" role="radiogroup" aria-label="Run models on">
        <span className="hint">Run models on</span>
        <button
          type="button"
          role="radio"
          aria-checked={device === 'gpu'}
          className={device === 'gpu' ? 'segment selected' : 'segment'}
          disabled={!hw.gpu}
          title={
            hw.gpu
              ? 'Fastest. Layers that do not fit in VRAM run on the CPU.'
              : 'No usable GPU found'
          }
          onClick={() => void api.setDevice('gpu')}
        >
          GPU
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={device === 'cpu'}
          className={device === 'cpu' ? 'segment selected' : 'segment'}
          title="Slower, several seconds per step, but leaves the graphics card free"
          onClick={() => void api.setDevice('cpu')}
        >
          CPU
        </button>
      </div>
    </div>
  );
}

function DownloadProgress({ model }: { model: ModelCardView }) {
  if (model.download?.status !== 'downloading') return null;
  const { receivedBytes, totalBytes } = model.download;
  return (
    <div className="tile-actions">
      <progress value={receivedBytes} max={totalBytes || 1} />
      <span className="hint">{Math.floor((receivedBytes / (totalBytes || 1)) * 100)} %</span>
      <button type="button" className="secondary" onClick={() => api.cancelDownload(model.id)}>
        Pause
      </button>
    </div>
  );
}

function ModelCard({
  model,
  activeId,
  highlight = false,
}: {
  model: ModelCardView;
  activeId: string | null;
  highlight?: boolean;
}) {
  const active = activeId === model.id;
  const { download, source } = model;
  const specs = [
    model.parameters,
    model.quantization,
    formatBytes(source.sizeBytes),
    model.license,
  ].filter(Boolean);
  return (
    <article
      className={`tile ${highlight ? 'highlight' : ''} ${active ? 'active' : ''}`}
      aria-label={source.name}
    >
      <div className="tile-head">
        <BrandAvatar name={source.name} />
        <div className="tile-title">
          <strong title={source.name}>{source.name}</strong>
          <span className={`fit-text ${model.fit}`}>{FIT_LABEL[model.fit]}</span>
        </div>
      </div>
      <div className="chips">
        {specs.map((spec) => (
          <span key={spec} className="pill">
            {spec}
          </span>
        ))}
      </div>
      {model.description && <p className="tile-text">{model.description}</p>}
      {download?.status === 'failed' && <p className="error-text">{download.error}</p>}

      {download?.status === 'downloading' ? (
        <DownloadProgress model={model} />
      ) : model.installed ? (
        <div className="tile-actions">
          {active ? (
            <span className="active-badge">✓ In use</span>
          ) : (
            <button
              type="button"
              onClick={() => void api.useModel({ kind: 'built-in', id: model.id })}
            >
              Use
            </button>
          )}
          <button
            type="button"
            className="secondary danger"
            onClick={() => {
              if (
                confirm(`Delete ${source.name} (${formatBytes(source.sizeBytes)}) from this PC?`)
              ) {
                void api.removeModel(model.id);
              }
            }}
          >
            Delete
          </button>
        </div>
      ) : (
        <div className="tile-actions">
          <button
            type="button"
            disabled={model.fit === 'too-large'}
            onClick={() => api.downloadModel(source)}
          >
            {download?.status === 'failed'
              ? 'Retry download'
              : `Download ${formatBytes(source.sizeBytes)}`}
          </button>
        </div>
      )}
    </article>
  );
}

function HubSearch({ state, activeId }: { state: ModelsState; activeId: string | null }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HubResultView[] | null>(null);
  const [files, setFiles] = useState<{ repo: string; files: HubFileView[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (work: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy(false);
    }
  };
  const search = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    void load(async () => {
      setFiles(null);
      setResults(await api.searchHub(query));
    });
  };
  const open = (repo: string) =>
    void load(async () => setFiles({ repo, files: await api.listHubFiles(repo) }));

  return (
    <div className="hub">
      <form className="row" onSubmit={search}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search any GGUF model, e.g. qwen 7b instruct"
          aria-label="Search models on Hugging Face"
        />
        <button type="submit" className="secondary" disabled={busy}>
          {busy ? 'Searching…' : 'Search'}
        </button>
      </form>
      {error && <p className="error-text">{error}</p>}
      {files ? (
        <div className="hub-files">
          <button type="button" className="link" onClick={() => setFiles(null)}>
            ← {files.repo}
          </button>
          {files.files.length === 0 && <p className="hint">No single-file GGUF model here.</p>}
          {files.files.map((f) => (
            <div key={f.source.file} className="row hub-file">
              <span className="grow">
                {f.quantization ?? f.source.file} · {formatBytes(f.source.sizeBytes)}{' '}
                <span className={`fit-text ${f.fit}`}>{FIT_LABEL[f.fit]}</span>
              </span>
              <HubFileAction
                file={f}
                card={[...state.catalog, ...state.others].find(
                  (c) => c.id === `${f.source.repo}/${f.source.file}`,
                )}
                activeId={activeId}
              />
            </div>
          ))}
          <p className="hint small">Models from search are not tested by AutoBrowse.</p>
        </div>
      ) : results?.length === 0 ? (
        <p className="hint">No model found. Try fewer words.</p>
      ) : (
        results && (
          <div className="card-grid">
            {results.map((r) => (
              <button
                key={r.repo}
                type="button"
                className="hub-result"
                onClick={() => open(r.repo)}
              >
                <BrandAvatar name={r.repo.split('/')[1] ?? r.repo} />
                <span className="tile-title">
                  <strong title={r.repo}>{r.repo.split('/')[1]}</strong>
                  <span className="hint">
                    {r.repo.split('/')[0]} · {formatCount(r.downloads)} downloads
                  </span>
                </span>
              </button>
            ))}
          </div>
        )
      )}
    </div>
  );
}

/** Download a file found on Hugging Face, follow the download, then serve it. */
function HubFileAction({
  file,
  card,
  activeId,
}: {
  file: HubFileView;
  card: ModelCardView | undefined;
  activeId: string | null;
}) {
  const download = card?.download;
  if (download?.status === 'downloading') {
    return (
      <span className="hint">
        {Math.floor((download.receivedBytes / (download.totalBytes || 1)) * 100)} %
      </span>
    );
  }
  if (card?.installed) {
    return activeId === card.id ? (
      <span className="active-badge">✓ In use</span>
    ) : (
      <button
        type="button"
        className="small"
        title="Load this model and use it for goals"
        onClick={() => void api.useModel({ kind: 'built-in', id: card.id })}
      >
        Serve
      </button>
    );
  }
  return (
    <button
      type="button"
      className="small"
      disabled={file.fit === 'too-large'}
      onClick={() => api.downloadModel(file.source)}
    >
      {download?.status === 'failed' ? 'Retry' : 'Download'}
    </button>
  );
}

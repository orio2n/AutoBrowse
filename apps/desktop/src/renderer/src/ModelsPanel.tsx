import { useEffect, useState, type FormEvent } from 'react';
import type {
  CloudPresetView,
  Fit,
  HubFileView,
  HubResultView,
  ModelCardView,
  ModelsState,
  RemoteProviderView,
} from '../../shared/ipc';
import { api } from './api';
import { DexterSection } from './DexterSection';
import { formatBytes, formatCount } from './format';

const FIT_LABEL: Record<Fit, string> = {
  gpu: 'Runs on your GPU',
  cpu: 'CPU only (slower)',
  'too-large': 'Too large for this PC',
};

export function ModelsPanel({ state }: { state: ModelsState | null }) {
  if (!state) return <p className="hint">Looking at your hardware…</p>;
  const activeId = state.active?.choice.kind === 'built-in' ? state.active.choice.id : null;
  const recommended = state.catalog.find((m) => m.recommended);
  const rest = state.catalog.filter((m) => !m.recommended);

  return (
    <div className="models">
      <HardwareLine state={state} />
      <DeviceChoice state={state} />
      {recommended && (
        <>
          <div className="label">Recommended for your PC</div>
          <ModelCard model={recommended} activeId={activeId} highlight />
        </>
      )}
      {state.others.length > 0 && (
        <>
          <div className="label">Your other models</div>
          {state.others.map((m) => (
            <ModelCard key={m.id} model={m} activeId={activeId} />
          ))}
        </>
      )}
      <div className="label">Mouse model (optional)</div>
      <DexterSection />
      <div className="label">Catalog</div>
      {rest.map((m) => (
        <ModelCard key={m.id} model={m} activeId={activeId} />
      ))}
      <HubSearch state={state} activeId={activeId} />
      <Servers state={state} />
      <CloudProviders state={state} />
      <p className="hint small">Models are stored in {state.modelsDir}</p>
    </div>
  );
}

function HardwareLine({ state }: { state: ModelsState }) {
  const hw = state.hardware;
  if (!hw) return <p className="hint">Detecting hardware…</p>;
  return (
    <p className="hardware">
      {hw.gpu ? (
        <>
          <strong>{hw.gpuName ?? 'GPU'}</strong> · {formatBytes(hw.vramBytes)} VRAM ·{' '}
          {hw.gpu.toUpperCase()}
        </>
      ) : (
        <strong>No usable GPU</strong>
      )}{' '}
      · {formatBytes(hw.ramBytes)} RAM
    </p>
  );
}

/** GPU (default) or CPU for built-in models. */
function DeviceChoice({ state }: { state: ModelsState }) {
  const hasGpu = Boolean(state.hardware?.gpu);
  const device = hasGpu ? state.device : 'cpu';
  return (
    <div className="device-choice" role="radiogroup" aria-label="Run models on">
      <span className="label">Run models on</span>
      <button
        type="button"
        role="radio"
        aria-checked={device === 'gpu'}
        className={device === 'gpu' ? 'segment selected' : 'segment'}
        disabled={!hasGpu}
        title={hasGpu ? 'Fastest: the model runs on your graphics card' : 'No usable GPU found'}
        onClick={() => void api.setDevice('gpu')}
      >
        GPU
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={device === 'cpu'}
        className={device === 'cpu' ? 'segment selected' : 'segment'}
        title="Slower, but leaves the graphics card free"
        onClick={() => void api.setDevice('cpu')}
      >
        CPU
      </button>
      <span className="hint small">
        {device === 'gpu'
          ? 'Default. Layers that do not fit in VRAM run on the CPU.'
          : 'Slower: expect several seconds per step.'}
      </span>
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
  const download = model.download;
  return (
    <div className={`model ${highlight ? 'highlight' : ''} ${active ? 'active' : ''}`}>
      <div className="row">
        <strong>{model.source.name}</strong>
        <span className={`fit ${model.fit}`}>{FIT_LABEL[model.fit]}</span>
      </div>
      <div className="hint">
        {[model.parameters, model.quantization, formatBytes(model.source.sizeBytes), model.license]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {model.description && <div className="description">{model.description}</div>}

      {download?.status === 'downloading' ? (
        <div className="row">
          <progress value={download.receivedBytes} max={download.totalBytes || 1} />
          <span className="hint">
            {Math.floor((download.receivedBytes / (download.totalBytes || 1)) * 100)} %
          </span>
          <button type="button" className="small" onClick={() => api.cancelDownload(model.id)}>
            Pause
          </button>
        </div>
      ) : model.installed ? (
        <div className="row">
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
            className="small"
            onClick={() => {
              if (
                confirm(
                  `Delete ${model.source.name} (${formatBytes(model.source.sizeBytes)}) from this PC?`,
                )
              ) {
                void api.removeModel(model.id);
              }
            }}
          >
            Delete
          </button>
        </div>
      ) : (
        <div className="row">
          <button
            type="button"
            disabled={model.fit === 'too-large'}
            onClick={() => api.downloadModel(model.source)}
          >
            {download?.status === 'failed'
              ? 'Retry download'
              : `Download ${formatBytes(model.source.sizeBytes)}`}
          </button>
          {download?.status === 'failed' && <span className="error-text">{download.error}</span>}
        </div>
      )}
    </div>
  );
}

function HubSearch({ state, activeId }: { state: ModelsState; activeId: string | null }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HubResultView[] | null>(null);
  const [files, setFiles] = useState<{ repo: string; files: HubFileView[] } | null>(null);
  const [error, setError] = useState('');

  const search = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setFiles(null);
    try {
      setResults(await api.searchHub(query));
    } catch (e) {
      setError(String(e));
    }
  };

  const open = async (repo: string) => {
    setError('');
    try {
      setFiles({ repo, files: await api.listHubFiles(repo) });
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="hub">
      <div className="label">Search Hugging Face</div>
      <form className="row" onSubmit={search}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="e.g. qwen 7b instruct"
          aria-label="Search models on Hugging Face"
        />
        <button type="submit" className="small">
          Search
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
                {f.quantization ?? f.source.file} · {formatBytes(f.source.sizeBytes)}
                <span className={`fit ${f.fit}`}>{FIT_LABEL[f.fit]}</span>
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
      ) : (
        results?.map((r) => (
          <button
            key={r.repo}
            type="button"
            className="hub-result"
            onClick={() => void open(r.repo)}
          >
            <span>{r.repo}</span>
            <span className="hint">↓ {formatCount(r.downloads)}</span>
          </button>
        ))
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

function Servers({ state }: { state: ModelsState }) {
  const active = state.active?.choice.kind === 'server' ? state.active.choice : null;
  return (
    <div className="servers">
      <div className="row">
        <span className="label">Other apps on this PC</span>
        <button
          type="button"
          className="small"
          onClick={() => void api.modelsState({ refreshServers: true })}
        >
          Detect
        </button>
      </div>
      {state.servers.length === 0 ? (
        <p className="hint">
          Optional: models served by Atomic Chat, Ollama, LM Studio or llama-server also work.
        </p>
      ) : (
        state.servers.map((s) =>
          s.models.map((m) => (
            <div key={`${s.id}/${m}`} className="row">
              <span className="grow">
                {m} <span className="hint">· {s.label}</span>
              </span>
              {active?.serverId === s.id && active.model === m ? (
                <span className="active-badge">✓ In use</span>
              ) : (
                <button
                  type="button"
                  className="small"
                  onClick={() => void api.useModel({ kind: 'server', serverId: s.id, model: m })}
                >
                  Use
                </button>
              )}
            </div>
          )),
        )
      )}
    </div>
  );
}

/** Cloud providers and other OpenAI-compatible servers: an explicit opt-in, with the user's key. */
function CloudProviders({ state }: { state: ModelsState }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="cloud">
      <div className="row">
        <span className="label">Cloud and other servers</span>
        {!adding && (
          <button type="button" className="small" onClick={() => setAdding(true)}>
            + Add
          </button>
        )}
      </div>
      <p className="hint small">
        Optional, if you prefer not to run a model on this PC: OpenAI, Anthropic, Gemini, Mistral,
        Groq, OpenRouter or any server that speaks the OpenAI API. Your goals and the pages the
        agent reads are then sent to that provider. Keys are stored encrypted on this PC, and
        secrets you type through the agent are never sent.
      </p>
      {adding && <ProviderForm presets={state.cloudPresets} onDone={() => setAdding(false)} />}
      {state.providers.map((p) => (
        <ProviderCard key={p.id} provider={p} state={state} />
      ))}
    </div>
  );
}

function ProviderForm({
  presets,
  provider,
  onDone,
}: {
  presets: CloudPresetView[];
  provider?: RemoteProviderView;
  onDone: () => void;
}) {
  const [presetId, setPresetId] = useState(provider?.preset ?? presets[0]?.id ?? 'openai');
  const preset = presets.find((p) => p.id === presetId);
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [label, setLabel] = useState(provider?.label ?? '');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const custom = presetId === 'custom';

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.saveProvider({
        ...(provider ? { id: provider.id } : {}),
        preset: presetId,
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        ...(apiKey ? { apiKey } : {}),
      });
      onDone();
    } catch (e) {
      setError(
        String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ''),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card provider-form" onSubmit={save}>
      <label>
        Provider
        <select
          value={presetId}
          onChange={(e) => setPresetId(e.target.value as typeof presetId)}
          disabled={Boolean(provider)}
        >
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Address
        <input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder={custom ? 'http://localhost:8000/v1' : preset?.baseUrl}
          spellCheck={false}
          required={custom}
        />
      </label>
      {custom && (
        <label>
          Name
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="My server" />
        </label>
      )}
      <label>
        API key{custom ? ' (if the server needs one)' : ''}
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={provider?.hasKey ? 'Stored. Type a new key to replace it.' : ''}
          autoComplete="off"
          spellCheck={false}
          required={!custom && !provider?.hasKey}
        />
      </label>
      {preset?.keyUrl && (
        <a className="hint small" href={preset.keyUrl} target="_blank" rel="noreferrer">
          Where to get an API key for {preset.label}
        </a>
      )}
      {error && <p className="error-text">{error}</p>}
      <div className="row">
        <button type="submit" disabled={busy}>
          {busy ? 'Connecting…' : provider ? 'Save' : 'Add'}
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ProviderCard({ provider, state }: { provider: RemoteProviderView; state: ModelsState }) {
  const active =
    state.active?.choice.kind === 'remote' && state.active.choice.providerId === provider.id
      ? state.active.choice.model
      : null;
  const [model, setModel] = useState(active ?? provider.lastModel ?? provider.models[0] ?? '');
  const [editing, setEditing] = useState(false);
  // Models arrive after the provider is added: pick the first one if none is chosen yet.
  useEffect(() => {
    if (!model && provider.models[0]) setModel(provider.models[0]);
  }, [model, provider.models]);
  const listId = `models-${provider.id}`;
  if (editing) {
    return (
      <ProviderForm
        presets={state.cloudPresets}
        provider={provider}
        onDone={() => setEditing(false)}
      />
    );
  }
  return (
    <div className={`model ${active ? 'active' : ''}`}>
      <div className="row">
        <strong className="grow">{provider.label}</strong>
        <span className="hint small">{provider.baseUrl}</span>
      </div>
      <div className="row">
        <input
          className="grow"
          list={listId}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="Model name"
          aria-label={`Model at ${provider.label}`}
          spellCheck={false}
        />
        <datalist id={listId}>
          {provider.models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        {active && active === model ? (
          <span className="active-badge">✓ In use</span>
        ) : (
          <button
            type="button"
            className="small"
            disabled={!model.trim()}
            onClick={() =>
              void api.useModel({ kind: 'remote', providerId: provider.id, model: model.trim() })
            }
          >
            Use
          </button>
        )}
      </div>
      {provider.error && (
        <p className="hint small">
          Could not list its models ({provider.error}). Type a model name.
        </p>
      )}
      <div className="row">
        <button
          type="button"
          className="small"
          onClick={() => void api.refreshProvider(provider.id)}
        >
          Refresh models
        </button>
        <button type="button" className="small" onClick={() => setEditing(true)}>
          Edit
        </button>
        <button
          type="button"
          className="small"
          onClick={() => {
            if (confirm(`Remove ${provider.label} and its stored key?`)) {
              void api.removeProvider(provider.id);
            }
          }}
        >
          Remove
        </button>
      </div>
    </div>
  );
}

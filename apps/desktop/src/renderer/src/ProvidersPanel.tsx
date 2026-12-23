import { useState, type FormEvent } from 'react';
import type {
  ActiveModelChoice,
  CloudPresetView,
  ModelsState,
  RemoteProviderView,
  ServerProbeView,
} from '../../shared/ipc';
import { api } from './api';
import { BrandAvatar } from './Avatar';
import { readable } from './errors';
import { Group } from './Group';

// ── local servers ──────────────────────────────────────────────────────────

/** Models served by another program: apps found on this PC, and servers the user added. */
export function ServersTab({ state }: { state: ModelsState }) {
  const [scanning, setScanning] = useState(false);
  const mine = state.providers.filter((p) => p.preset === 'custom');
  const active = state.active?.choice.kind === 'server' ? state.active.choice : null;
  const scan = async () => {
    setScanning(true);
    await api.modelsState({ refreshServers: true }).finally(() => setScanning(false));
  };

  return (
    <>
      <Group title="Add your server">
        <ServerForm />
      </Group>
      {mine.length > 0 && (
        <Group title="Your servers">
          <div className="card-grid servers-added">
            {mine.map((p) => (
              <ProviderCard key={p.id} provider={p} state={state} />
            ))}
          </div>
        </Group>
      )}
      <Group
        title="Apps on this PC"
        action={
          <button
            type="button"
            className="secondary"
            disabled={scanning}
            onClick={() => void scan()}
          >
            {scanning ? 'Looking…' : 'Look again'}
          </button>
        }
      >
        <div className="card-grid">
          {state.knownServers.map((known) => {
            const running = state.servers.find((s) => s.id === known.id);
            const inUse = active?.serverId === known.id ? active.model : null;
            return (
              <article
                key={known.id}
                className={`tile ${inUse ? 'active' : ''} ${running ? '' : 'off'}`}
                aria-label={known.label}
              >
                <div className="tile-head">
                  <BrandAvatar name={known.label} />
                  <div className="tile-title">
                    <strong>{known.label}</strong>
                    <span className={`fit-text ${running ? 'gpu' : ''}`}>
                      {running ? 'Running' : 'Not running'}
                    </span>
                  </div>
                </div>
                <code className="address">{known.baseUrl}</code>
                {!running ? (
                  <p className="hint">Start it, then press Look again.</p>
                ) : running.models.length === 0 ? (
                  <p className="hint">It has no model yet: load one there.</p>
                ) : (
                  <ModelPicker
                    label={known.label}
                    models={running.models}
                    inUse={inUse}
                    choose={(model) => ({ kind: 'server', serverId: known.id, model })}
                  />
                )}
              </article>
            );
          })}
        </div>
      </Group>
    </>
  );
}

/** Address, test, add. The address is forgiving: "localhost:8000" is enough. */
function ServerForm({ provider, onDone }: { provider?: RemoteProviderView; onDone?: () => void }) {
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [label, setLabel] = useState(provider?.label ?? '');
  const [apiKey, setApiKey] = useState('');
  const [probe, setProbe] = useState<ServerProbeView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);

  const attempt = async (kind: 'test' | 'save', work: () => Promise<void>) => {
    setBusy(kind);
    setError('');
    setProbe(null);
    try {
      await work();
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy(null);
    }
  };
  const key = apiKey ? { apiKey } : {};
  const test = () =>
    void attempt('test', async () => setProbe(await api.probeServer({ baseUrl, ...key })));
  const save = (event: FormEvent) => {
    event.preventDefault();
    void attempt('save', async () => {
      await api.saveProvider({
        ...(provider ? { id: provider.id } : {}),
        preset: 'custom',
        baseUrl,
        ...(label.trim() ? { label: label.trim() } : {}),
        ...key,
      });
      setBaseUrl('');
      setLabel('');
      setApiKey('');
      onDone?.();
    });
  };

  return (
    <form className="tile server-form" aria-label="Server" onSubmit={save}>
      <div className="form-grid">
        <label className="full">
          Address
          <input
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              setProbe(null);
            }}
            placeholder="http://localhost:8000/v1"
            spellCheck={false}
            required
          />
        </label>
        <label>
          Name (optional)
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="My server" />
        </label>
        <label>
          API key (if it needs one)
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={provider?.hasKey ? 'Stored. Type a new key to replace it.' : ''}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      </div>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {probe && (
        <p className="ok-text" role="status">
          ✓ Connected to {probe.baseUrl}:{' '}
          {probe.models.length === 0
            ? 'no model loaded yet'
            : probe.models.length === 1
              ? probe.models[0]
              : `${probe.models.length} models`}
        </p>
      )}
      <div className="tile-actions">
        <button type="submit" disabled={busy !== null || !baseUrl.trim()}>
          {busy === 'save' ? 'Connecting…' : provider ? 'Save' : 'Add server'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy !== null || !baseUrl.trim()}
          onClick={test}
        >
          {busy === 'test' ? 'Testing…' : 'Test connection'}
        </button>
        {onDone && (
          <button type="button" className="secondary" onClick={onDone}>
            Cancel
          </button>
        )}
        {!provider && (
          <span className="hint grow">
            Any server that speaks the OpenAI API: vLLM, llama.cpp, LocalAI, Jan…
          </span>
        )}
      </div>
    </form>
  );
}

// ── cloud ──────────────────────────────────────────────────────────────────

/** Cloud providers: an explicit opt-in, with the user's own key. */
export function CloudTab({ state }: { state: ModelsState }) {
  const [opened, setOpened] = useState<string | null>(null);
  const connected = state.providers.filter((p) => p.preset !== 'custom');
  const presets = state.cloudPresets.filter(
    (preset) => preset.id !== 'custom' && !connected.some((p) => p.preset === preset.id),
  );
  return (
    <>
      <p className="warning">
        With a cloud model, your goals and the pages the agent reads are sent to that provider.
        Saved passwords and secrets are not. Keys are stored encrypted on this PC.
      </p>
      {connected.length > 0 && (
        <Group title="Connected">
          <div className="card-grid">
            {connected.map((p) => (
              <ProviderCard key={p.id} provider={p} state={state} />
            ))}
          </div>
        </Group>
      )}
      {presets.length > 0 && (
        <Group title="Available providers">
          <div className="card-grid">
            {presets.map((preset) =>
              opened === preset.id ? (
                <KeyForm key={preset.id} preset={preset} onDone={() => setOpened(null)} />
              ) : (
                <article key={preset.id} className="tile" aria-label={preset.label}>
                  <div className="tile-head">
                    <BrandAvatar name={preset.label} />
                    <div className="tile-title">
                      <strong>{preset.label}</strong>
                      <span className="hint">{new URL(preset.baseUrl).host}</span>
                    </div>
                  </div>
                  <div className="tile-actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setOpened(preset.id)}
                    >
                      Connect
                    </button>
                  </div>
                </article>
              ),
            )}
          </div>
        </Group>
      )}
    </>
  );
}

function KeyForm({
  preset,
  provider,
  onDone,
}: {
  preset: CloudPresetView;
  provider?: RemoteProviderView;
  onDone: () => void;
}) {
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.saveProvider({
        ...(provider ? { id: provider.id, label: provider.label, baseUrl: provider.baseUrl } : {}),
        preset: preset.id,
        ...(apiKey ? { apiKey } : {}),
      });
      onDone();
    } catch (e) {
      setError(readable(e));
      setBusy(false);
    }
  };
  return (
    <form className="tile server-form" aria-label={preset.label} onSubmit={save}>
      <div className="tile-head">
        <BrandAvatar name={preset.label} />
        <strong>{preset.label}</strong>
      </div>
      <label>
        API key
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={provider?.hasKey ? 'Stored. Type a new key to replace it.' : ''}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          required
        />
      </label>
      {preset.keyUrl && (
        <a className="hint" href={preset.keyUrl} target="_blank" rel="noreferrer">
          Get an API key
        </a>
      )}
      {error && <p className="error-text">{error}</p>}
      <div className="tile-actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Connecting…' : provider ? 'Save' : 'Connect'}
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── shared by both ─────────────────────────────────────────────────────────

function ProviderCard({ provider, state }: { provider: RemoteProviderView; state: ModelsState }) {
  const [editing, setEditing] = useState(false);
  const choice = state.active?.choice;
  const inUse =
    choice?.kind === 'remote' && choice.providerId === provider.id ? choice.model : null;
  if (editing) {
    const preset = state.cloudPresets.find((p) => p.id === provider.preset);
    const done = () => setEditing(false);
    return provider.preset === 'custom' || !preset ? (
      <ServerForm provider={provider} onDone={done} />
    ) : (
      <KeyForm preset={preset} provider={provider} onDone={done} />
    );
  }
  return (
    <article className={`tile ${inUse ? 'active' : ''}`} aria-label={provider.label}>
      <div className="tile-head">
        <BrandAvatar name={provider.label} />
        <div className="tile-title">
          <strong>{provider.label}</strong>
          <span className={`fit-text ${provider.error ? 'too-large' : 'gpu'}`}>
            {provider.error ? 'Could not list its models' : 'Connected'}
          </span>
        </div>
      </div>
      <code className="address">{provider.baseUrl}</code>
      {provider.preset === 'custom' && !provider.local && (
        <p className="hint">Not on this PC: goals and pages are sent to this address.</p>
      )}
      {provider.error && <p className="error-text">{provider.error}</p>}
      <ModelPicker
        label={provider.label}
        models={provider.models}
        inUse={inUse}
        last={provider.lastModel}
        choose={(model) => ({ kind: 'remote', providerId: provider.id, model })}
      />
      <div className="tile-links">
        <button
          type="button"
          className="link"
          onClick={() => void api.refreshProvider(provider.id)}
        >
          Refresh
        </button>
        <button type="button" className="link" onClick={() => setEditing(true)}>
          Edit
        </button>
        <button
          type="button"
          className="link danger"
          onClick={() => {
            if (confirm(`Remove ${provider.label} and its stored key?`)) {
              void api.removeProvider(provider.id);
            }
          }}
        >
          Remove
        </button>
      </div>
    </article>
  );
}

/** Choose one of a server's models, or type a name when it cannot list them. */
function ModelPicker({
  label,
  models,
  inUse,
  last,
  choose,
}: {
  label: string;
  models: string[];
  inUse: string | null;
  last?: string;
  choose: (model: string) => ActiveModelChoice;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const model = picked ?? inUse ?? last ?? models[0] ?? '';
  const name = `Model at ${label}`;
  return (
    <div className="tile-actions">
      {models.length > 0 ? (
        <select
          className="grow"
          value={model}
          onChange={(e) => setPicked(e.target.value)}
          aria-label={name}
        >
          {[...new Set([...(model ? [model] : []), ...models])].map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      ) : (
        <input
          className="grow"
          value={model}
          onChange={(e) => setPicked(e.target.value)}
          placeholder="Model name"
          aria-label={name}
          spellCheck={false}
        />
      )}
      {inUse && inUse === model ? (
        <span className="active-badge">✓ In use</span>
      ) : (
        <button
          type="button"
          disabled={!model.trim()}
          onClick={() => void api.useModel(choose(model.trim()))}
        >
          Use
        </button>
      )}
    </div>
  );
}

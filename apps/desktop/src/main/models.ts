import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  CLOUD_PROVIDERS,
  normalizeServerUrl,
  OpenAICompatibleProvider,
  PROVIDER_PRESETS,
  type CloudProviderId,
  type LlmProvider,
} from '@autobrowse/inference';
import { detectHardware, type HardwareInfo } from '@autobrowse/inference/hardware';
import type { LlamaCppProvider as LlamaCppProviderType } from '@autobrowse/inference/llama-cpp';
import {
  assessFit,
  CATALOG,
  listHubGgufFiles,
  ModelLibrary,
  modelId,
  recommend,
  searchHubModels,
  type DownloadState,
} from '@autobrowse/marketplace';
import { errorMessage } from '@autobrowse/shared';
import type {
  ActiveModelChoice,
  ActiveModelView,
  DownloadView,
  HubFileView,
  HubResultView,
  ModelCardView,
  ModelSourceView,
  ModelDevice,
  ModelsState,
  RemoteProviderInput,
  RemoteProviderView,
  ServerProbeView,
} from '../shared/ipc';
import type { EncryptedStore } from './vault';

interface Settings {
  activeModel?: ActiveModelChoice;
  /** Where built-in models run. GPU by default; CPU leaves the graphics card free. */
  device?: ModelDevice;
  /** Cloud providers and other servers the user added. Their keys live in the encrypted store. */
  providers?: RemoteProviderConfig[];
}

interface RemoteProviderConfig {
  id: string;
  preset: CloudProviderId;
  label: string;
  baseUrl: string;
  models: string[];
  lastModel?: string;
}

/** Hosts on this machine: a server there keeps everything local. */
function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '[::1]' || /^127\./.test(host);
  } catch {
    return false;
  }
}

/** Model ids that are not chat models (embeddings, speech, images). */
const NOT_CHAT = /embed|whisper|tts|moderation|dall-e|image|transcri|audio|realtime/i;

/**
 * Models in the app: hardware, catalog, downloads, installed models, local servers, and the one
 * provider the agent uses. Emits the whole state on every change; it is small.
 */
export class ModelService {
  private readonly library: ModelLibrary;
  private hardware: HardwareInfo | null = null;
  private failures = new Map<string, string>();
  /** The built-in model being loaded, or the last one that was. Never rejects. */
  private loading: Promise<void> | undefined;
  private progress = new Map<string, { receivedBytes: number; totalBytes: number }>();
  private settings: Settings;
  private provider: LlmProvider | null = null;
  private providerKey = '';
  private active: ActiveModelView | null = null;
  private listeners = new Set<(state: ModelsState) => void>();
  private emitTimer: NodeJS.Timeout | undefined;
  /** The built-in model was unloaded to make room for Dexter and should come back after. */
  private released = false;
  /** Why a provider's models could not be listed, by provider id. */
  private providerErrors = new Map<string, string>();

  constructor(
    private readonly dir: string,
    private readonly settingsFile: string,
    private readonly keys: EncryptedStore,
  ) {
    this.library = new ModelLibrary(dir);
    this.settings = this.readSettings();
  }

  async init(): Promise<void> {
    this.hardware = await detectHardware();
    // The user chose a model meanwhile: it is loading, or ready.
    if (this.active) {
      this.emit();
      return;
    }
    const choice = this.settings.activeModel;
    if (choice?.kind === 'built-in') {
      // Remember the last model without loading it: a 5 GB model should not fill the GPU at
      // every start. It loads on the first goal, or when the user presses Load.
      const model = this.library.get(choice.id);
      this.active = model
        ? { choice, label: model.name, status: 'idle', detail: 'loads when you run a goal' }
        : null;
      this.emit();
    } else if (choice) {
      // Servers and cloud providers have nothing to load.
      await this.use(choice).catch(() => undefined);
    } else {
      this.emit();
    }
  }

  /** The provider for a run: loads the chosen built-in model first if needed. */
  async ensureReady(): Promise<LlmProvider | null> {
    if (this.active?.status === 'idle') await this.use(this.active.choice);
    await this.loading;
    return this.currentProvider();
  }

  /** Unload the built-in model to free memory; it stays chosen and loads again when needed. */
  async unloadActive(): Promise<void> {
    if (this.active?.choice.kind !== 'built-in' || !this.provider) return;
    await this.dropProvider();
    this.released = false;
    this.active = { ...this.active, status: 'idle', detail: 'loads when you run a goal' };
    this.emit();
  }

  device(): ModelDevice {
    return this.settings.device ?? 'gpu';
  }

  /** Run built-in models on the GPU or the CPU. A loaded model is loaded again on the new one. */
  async setDevice(device: ModelDevice): Promise<void> {
    if (device === this.device()) return;
    this.settings.device = device;
    this.saveSettings();
    if (this.active?.choice.kind === 'built-in' && this.provider) {
      const choice = this.active.choice;
      await this.dropProvider();
      await this.use(choice);
    } else {
      this.emit();
    }
  }

  onChange(listener: (state: ModelsState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  state(): ModelsState {
    const machine = this.machine();
    const installed = this.library.list();
    const installedIds = new Set(installed.map((m) => m.id));
    const best = machine ? recommend(CATALOG.models, machine) : undefined;

    const catalog: ModelCardView[] = CATALOG.models.map((m) => {
      const source: ModelSourceView = {
        repo: m.repo,
        file: m.file,
        name: m.name,
        sizeBytes: m.sizeBytes,
        sha256: m.sha256,
        catalogId: m.id,
      };
      return this.card(source, {
        description: m.description,
        parameters: m.parameters,
        quantization: m.quantization,
        license: m.license,
        recommended: best?.id === m.id,
        installed: installedIds.has(modelId(source)),
      });
    });
    const catalogIds = new Set(catalog.map((c) => c.id));
    const others = installed
      .filter((m) => !catalogIds.has(m.id))
      .map((m) => this.card(m, { description: m.repo, recommended: false, installed: true }));
    // Downloads started from a search that are not finished yet.
    for (const [id] of this.progress) {
      if (!catalogIds.has(id) && !others.some((o) => o.id === id)) {
        const [owner, name, ...rest] = id.split('/');
        const source = {
          repo: `${owner}/${name}`,
          file: rest.join('/'),
          name: rest.join('/'),
          sizeBytes: this.progress.get(id)!.totalBytes,
        };
        others.push(
          this.card(source, { description: source.repo, recommended: false, installed: false }),
        );
      }
    }

    return {
      hardware: this.hardware
        ? {
            ramBytes: this.hardware.ramBytes,
            gpu: this.hardware.gpu,
            gpuName: this.hardware.gpuNames[0],
            vramBytes: this.hardware.vramBytes,
          }
        : null,
      catalog,
      others,
      active: this.active,
      device: this.device(),
      providers: (this.settings.providers ?? []).map((p) => this.providerView(p)),
      cloudPresets: CLOUD_PROVIDERS.map((p) => ({
        id: p.id,
        label: p.label,
        baseUrl: p.baseUrl,
        ...(p.keyUrl ? { keyUrl: p.keyUrl } : {}),
      })),
      modelsDir: this.dir,
    };
  }

  download(source: ModelSourceView): void {
    const id = modelId(source);
    this.failures.delete(id);
    this.progress.set(id, { receivedBytes: 0, totalBytes: source.sizeBytes });
    this.emit();
    void this.library.download(source, (downloadId: string, state: DownloadState) => {
      if (state.status === 'downloading') {
        this.progress.set(downloadId, {
          receivedBytes: state.receivedBytes,
          totalBytes: state.totalBytes,
        });
      } else {
        this.progress.delete(downloadId);
        if (state.status === 'failed') this.failures.set(downloadId, state.error);
      }
      this.emit();
    });
  }

  cancel(id: string): void {
    this.library.cancel(id);
  }

  async remove(id: string): Promise<void> {
    if (this.active?.choice.kind === 'built-in' && this.active.choice.id === id) {
      await this.dropProvider();
      this.active = null;
      this.settings.activeModel = undefined;
      this.saveSettings();
    }
    await this.library.remove(id);
    this.emit();
  }

  /** Make a model the one the agent uses, and load it. */
  async use(choice: ActiveModelChoice): Promise<void> {
    const key = JSON.stringify(choice);
    this.settings.activeModel = choice;
    this.saveSettings();
    if (key === this.providerKey && this.provider) return;
    await this.dropProvider();

    if (choice.kind === 'remote') {
      const config = this.settings.providers?.find((p) => p.id === choice.providerId);
      if (!config) throw new Error('This provider was removed');
      const preset = CLOUD_PROVIDERS.find((p) => p.id === config.preset);
      const apiKey = this.keys.get(config.id);
      this.provider = new OpenAICompatibleProvider({
        id: `remote:${config.id}`,
        label: config.label,
        baseUrl: config.baseUrl,
        model: choice.model,
        timeoutMs: 120_000,
        ...(apiKey ? { apiKey } : {}),
        ...(preset?.quirks ? { quirks: preset.quirks } : {}),
      });
      this.providerKey = key;
      config.lastModel = choice.model;
      this.saveSettings();
      const local = isLocalUrl(config.baseUrl);
      this.active = {
        choice,
        label: `${choice.model} · ${config.label}`,
        status: 'ready',
        ...(local ? {} : { sentTo: config.label }),
      };
      this.emit();
      return;
    }

    if (choice.kind === 'server') {
      const preset = PROVIDER_PRESETS.find((p) => p.id === choice.serverId);
      if (!preset) throw new Error(`Unknown server ${choice.serverId}`);
      this.provider = new OpenAICompatibleProvider({ ...preset, model: choice.model });
      this.providerKey = key;
      this.active = { choice, label: `${choice.model} · ${preset.label}`, status: 'ready' };
      this.emit();
      return;
    }

    const model = this.library.get(choice.id);
    if (!model) {
      this.active = {
        choice,
        label: choice.id,
        status: 'error',
        detail: 'This model is not downloaded',
      };
      this.emit();
      return;
    }
    const { LlamaCppProvider } = await import('@autobrowse/inference/llama-cpp');
    const provider: LlamaCppProviderType = new LlamaCppProvider({
      modelPath: model.path,
      modelName: model.name,
      gpu: this.device() === 'cpu' ? false : 'auto',
      onLoadProgress: (p) => {
        if (this.active?.status === 'loading') {
          this.active = { ...this.active, detail: `${Math.round(p * 100)} %` };
          this.emit();
        }
      },
    });
    this.provider = provider;
    this.providerKey = key;
    this.active = { choice, label: model.name, status: 'loading' };
    this.emit();
    this.loading = this.loadBuiltIn(provider, choice, model.name);
    await this.loading;
  }

  private async loadBuiltIn(
    provider: LlamaCppProviderType,
    choice: ActiveModelChoice,
    label: string,
  ): Promise<void> {
    try {
      await provider.load();
      const backend = await provider.backend();
      if (this.provider === provider) {
        this.active = {
          choice,
          label,
          status: 'ready',
          detail: backend ? `on ${backend.toUpperCase()}` : 'on CPU',
        };
      }
    } catch (error) {
      if (this.provider === provider) {
        this.provider = null;
        this.providerKey = '';
        this.active = { choice, label, status: 'error', detail: errorMessage(error) };
      }
    }
    this.emit();
  }

  /**
   * Free the GPU while another model (Dexter) loads. `reload` brings the built-in model back,
   * sized to the memory that is left.
   */
  async unload(reason: string): Promise<void> {
    const choice = this.settings.activeModel;
    // Nothing to free when no built-in model is loaded, or when it runs on the CPU.
    if (!choice || choice.kind !== 'built-in' || !this.provider || this.device() === 'cpu') return;
    await this.dropProvider();
    this.released = true;
    if (this.active) this.active = { ...this.active, status: 'loading', detail: reason };
    this.emit();
  }

  async reload(): Promise<void> {
    const choice = this.settings.activeModel;
    if (!this.released || !choice || choice.kind !== 'built-in') return;
    this.released = false;
    await this.dropProvider();
    await this.use(choice);
  }

  /** The provider the agent should use, once ready. */
  currentProvider(): LlmProvider | null {
    return this.active?.status === 'ready' ? this.provider : null;
  }

  // ── cloud providers and other servers ────────────────────────────────────

  /** Add or update a provider, store its key encrypted, and list its models. */
  async saveProvider(input: RemoteProviderInput): Promise<RemoteProviderView> {
    const preset = CLOUD_PROVIDERS.find((p) => p.id === input.preset);
    if (!preset) throw new Error('Unknown provider');
    const baseUrl = normalizeServerUrl(
      preset.id === 'custom' ? (input.baseUrl ?? '') : input.baseUrl || preset.baseUrl,
    );
    const url = new URL(baseUrl);
    if (url.protocol === 'http:' && preset.id !== 'custom') {
      throw new Error('Cloud providers must use https://');
    }

    const providers = (this.settings.providers ??= []);
    let config = input.id ? providers.find((p) => p.id === input.id) : undefined;
    if (!config) {
      config = { id: randomUUID(), preset: preset.id, label: '', baseUrl, models: [] };
      providers.push(config);
    }
    config.preset = preset.id;
    config.baseUrl = baseUrl;
    config.label = input.label || (preset.id === 'custom' ? url.host : preset.label);
    if (input.apiKey) this.keys.set(config.id, input.apiKey);
    this.saveSettings();

    await this.refreshProvider(config.id);
    // A changed key or address applies to the model in use right away.
    if (this.active?.choice.kind === 'remote' && this.active.choice.providerId === config.id) {
      await this.dropProvider();
      await this.use(this.active.choice);
    }
    return this.providerView(config);
  }

  /** Ask an address for its models without adding it. */
  async probeServer(address: string, apiKey?: string): Promise<ServerProbeView> {
    const baseUrl = normalizeServerUrl(address);
    const client = new OpenAICompatibleProvider({
      label: 'Server',
      baseUrl,
      model: '',
      timeoutMs: 8_000,
      ...(apiKey ? { apiKey } : {}),
    });
    const models = (await client.listModels()).map((m) => m.id).filter((m) => !NOT_CHAT.test(m));
    return { baseUrl, models: models.sort((a, b) => a.localeCompare(b)) };
  }

  async removeProvider(id: string): Promise<void> {
    const providers = this.settings.providers ?? [];
    this.settings.providers = providers.filter((p) => p.id !== id);
    this.keys.delete(id);
    this.providerErrors.delete(id);
    if (this.active?.choice.kind === 'remote' && this.active.choice.providerId === id) {
      await this.dropProvider();
      this.active = null;
      this.settings.activeModel = undefined;
    }
    this.saveSettings();
    this.emit();
  }

  /** Ask a provider for its models; fall back to its suggestions when it cannot list them. */
  async refreshProvider(id: string): Promise<void> {
    const config = this.settings.providers?.find((p) => p.id === id);
    if (!config) return;
    const preset = CLOUD_PROVIDERS.find((p) => p.id === config.preset);
    const apiKey = this.keys.get(id);
    const client = new OpenAICompatibleProvider({
      label: config.label,
      baseUrl: config.baseUrl,
      model: '',
      timeoutMs: 15_000,
      ...(apiKey ? { apiKey } : {}),
    });
    try {
      const listed = (await client.listModels()).map((m) => m.id).filter((m) => !NOT_CHAT.test(m));
      config.models = listed.sort((a, b) => a.localeCompare(b));
      this.providerErrors.delete(id);
    } catch (error) {
      config.models = preset?.suggestedModels ?? config.models;
      this.providerErrors.set(id, errorMessage(error));
    }
    this.saveSettings();
    this.emit();
  }

  async searchHub(query: string): Promise<HubResultView[]> {
    return searchHubModels(query);
  }

  async listHubFiles(repo: string): Promise<HubFileView[]> {
    const machine = this.machine();
    const files = await listHubGgufFiles(repo);
    return files.map((f) => ({
      source: {
        repo,
        file: f.file,
        name: f.file.replace(/\.gguf$/i, ''),
        sizeBytes: f.sizeBytes,
        ...(f.sha256 ? { sha256: f.sha256 } : {}),
      },
      ...(f.quantization ? { quantization: f.quantization } : {}),
      fit: machine ? assessFit(f.sizeBytes, machine) : 'cpu',
    }));
  }

  async dispose(): Promise<void> {
    await this.dropProvider();
  }

  // ── internals ────────────────────────────────────────────────────────────

  private machine() {
    return this.hardware
      ? {
          ramBytes: this.hardware.ramBytes,
          vramBytes: this.hardware.vramBytes,
          gpu: this.hardware.gpu,
        }
      : null;
  }

  private card(
    source: ModelSourceView,
    extra: Omit<ModelCardView, 'id' | 'source' | 'fit' | 'download'>,
  ): ModelCardView {
    const id = modelId(source);
    const machine = this.machine();
    const progress = this.progress.get(id);
    const failure = this.failures.get(id);
    const download: DownloadView | undefined = progress
      ? { status: 'downloading', ...progress }
      : failure
        ? { status: 'failed', error: failure }
        : undefined;
    return {
      id,
      source,
      fit: machine ? assessFit(source.sizeBytes, machine) : 'cpu',
      ...extra,
      ...(download ? { download } : {}),
    };
  }

  private providerView(config: RemoteProviderConfig): RemoteProviderView {
    const preset = CLOUD_PROVIDERS.find((p) => p.id === config.preset);
    const error = this.providerErrors.get(config.id);
    return {
      id: config.id,
      preset: config.preset,
      label: config.label,
      baseUrl: config.baseUrl,
      hasKey: this.keys.has(config.id),
      models: config.models,
      local: isLocalUrl(config.baseUrl),
      ...(config.lastModel ? { lastModel: config.lastModel } : {}),
      ...(error ? { error } : {}),
      ...(preset?.keyUrl ? { keyUrl: preset.keyUrl } : {}),
    };
  }

  private async dropProvider(): Promise<void> {
    const previous = this.provider;
    this.provider = null;
    this.providerKey = '';
    if (previous && 'dispose' in previous) {
      await (previous as LlamaCppProviderType).dispose().catch(() => undefined);
    }
  }

  private emit(): void {
    // Downloads report often; coalesce updates to a few per second.
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      const state = this.state();
      for (const listener of this.listeners) listener(state);
    }, 100);
  }

  private readSettings(): Settings {
    try {
      return existsSync(this.settingsFile)
        ? (JSON.parse(readFileSync(this.settingsFile, 'utf-8')) as Settings)
        : {};
    } catch {
      return {};
    }
  }

  private saveSettings(): void {
    mkdirSync(dirname(this.settingsFile), { recursive: true });
    writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 2));
  }
}

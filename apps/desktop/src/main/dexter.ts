import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DexterHands,
  DexterServerProcess,
  dexterServerCommand,
  inspectDexterModel,
  installDexterServer,
} from '@autobrowse/inference/dexter';
import { errorMessage } from '@autobrowse/shared';
import type { DexterStatus, DexterView } from '../shared/ipc';

/**
 * Dexter-1 0.8B, the optional mouse model. It does not run in the built-in llama.cpp runtime: it
 * needs its own Python server, which AutoBrowse installs on request and runs as a child process
 * bound to 127.0.0.1 with a per-launch key. The model folder is the user's own download.
 */

/** Folder names a Dexter download may have under the models folder. */
const MODEL_FOLDERS = [
  'Dexter-1-0.8B',
  'SteelmanLabs__Dexter-1-0.8B',
  join('SteelmanLabs', 'Dexter-1-0.8B'),
];
const LOG_LINES = 12;

interface DexterSettings {
  enabled?: boolean;
}

export class DexterService {
  private status: DexterStatus = 'off';
  private detail: string | undefined;
  private log: string[] = [];
  private settings: DexterSettings;
  private server: DexterServerProcess | null = null;
  private currentHands: DexterHands | null = null;
  private model: { dir: string; sizeBytes: number; missing: string[] } | null = null;
  private listeners = new Set<(state: DexterView) => void>();
  private work: Promise<void> = Promise.resolve();

  constructor(
    private readonly modelsDir: string,
    private readonly runtimesDir: string,
    private readonly settingsFile: string,
    /**
     * Dexter and the chat model share the GPU. The chat model steps aside while Dexter loads, then
     * comes back sized to what is left (and again at full size when Dexter stops).
     */
    private readonly gpu: { release(reason: string): Promise<void>; restore(): Promise<void> } = {
      release: async () => undefined,
      restore: async () => undefined,
    },
  ) {
    this.settings = this.readSettings();
  }

  get serverDir(): string {
    return join(this.runtimesDir, 'dexter');
  }

  /** The hands to give the agent, while the server is up. */
  get hands(): DexterHands | null {
    return this.status === 'ready' ? this.currentHands : null;
  }

  async init(): Promise<void> {
    await this.findModel();
    this.emit();
    if (this.settings.enabled) await this.setEnabled(true);
  }

  onChange(listener: (state: DexterView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  state(): DexterView {
    const modelDir = this.model?.dir ?? join(this.modelsDir, MODEL_FOLDERS[0]!);
    return {
      modelDir,
      modelFound: this.model !== null,
      modelSizeBytes: this.model?.sizeBytes ?? 0,
      missingFiles: this.model?.missing ?? [],
      serverDir: this.serverDir,
      serverInstalled: dexterServerCommand(this.serverDir) !== null,
      enabled: this.settings.enabled ?? false,
      status: this.status,
      ...(this.detail ? { detail: this.detail } : {}),
      log: this.log,
    };
  }

  /** Start or stop Dexter. Calls run one after the other. */
  setEnabled(enabled: boolean): Promise<void> {
    this.settings.enabled = enabled;
    this.saveSettings();
    this.work = this.work.then(() => (enabled ? this.start() : this.stop()));
    return this.work;
  }

  install(): Promise<void> {
    this.work = this.work.then(async () => {
      this.setStatus('installing', 'Downloading the Dexter server and PyTorch (several GB)…');
      try {
        await installDexterServer(this.serverDir, (line) => this.addLog(line));
        this.setStatus('off', 'Installed');
      } catch (error) {
        this.setStatus('error', errorMessage(error));
      }
    });
    return this.work;
  }

  async dispose(): Promise<void> {
    await this.stop();
  }

  private async start(): Promise<void> {
    if (this.status === 'ready') return;
    await this.findModel();
    if (!this.model) return this.setStatus('error', 'No Dexter model folder found');
    if (this.model.missing.length > 0) {
      return this.setStatus('error', `The model folder lacks ${this.model.missing.join(', ')}`);
    }
    if (!dexterServerCommand(this.serverDir)) {
      return this.setStatus('error', 'Install the Dexter server first');
    }
    this.setStatus('starting', 'Loading Dexter on the GPU…');
    this.log = [];
    await this.gpu.release('Waiting for Dexter to load…');
    try {
      this.server ??= new DexterServerProcess({
        serverDir: this.serverDir,
        modelDir: this.model.dir,
        workDir: join(this.runtimesDir, 'dexter-work'),
        onLog: (line) => this.addLog(line),
      });
      const endpoint = await this.server.start();
      const hands = new DexterHands(endpoint);
      await hands.connect();
      this.currentHands = hands;
      this.setStatus('ready', `Running on ${endpoint.url.replace(/\/ws$/, '')}`);
    } catch (error) {
      await this.server?.stop();
      this.setStatus('error', errorMessage(error));
    } finally {
      await this.gpu.restore();
    }
  }

  private async stop(): Promise<void> {
    const wasRunning = this.server?.running ?? false;
    this.currentHands?.close();
    this.currentHands = null;
    await this.server?.stop();
    if (this.status !== 'error' || !this.settings.enabled) this.setStatus('off');
    // Give the chat model the whole GPU again.
    if (wasRunning) await this.gpu.restore();
  }

  private async findModel(): Promise<void> {
    for (const folder of MODEL_FOLDERS) {
      const info = await inspectDexterModel(join(this.modelsDir, folder));
      if (info) {
        this.model = info;
        return;
      }
    }
    this.model = null;
  }

  private setStatus(status: DexterStatus, detail?: string): void {
    this.status = status;
    this.detail = detail;
    this.emit();
  }

  private addLog(line: string): void {
    this.log = [...this.log, line.slice(0, 300)].slice(-LOG_LINES);
    this.emit();
  }

  private emit(): void {
    const state = this.state();
    for (const listener of this.listeners) listener(state);
  }

  private readSettings(): DexterSettings {
    try {
      return existsSync(this.settingsFile)
        ? (JSON.parse(readFileSync(this.settingsFile, 'utf-8')) as DexterSettings)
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

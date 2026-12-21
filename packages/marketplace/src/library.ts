import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { copyFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errorMessage } from '@autobrowse/shared';
import { huggingFaceFileUrl } from './catalog';
import { downloadFile, type DownloadProgress } from './downloader';

/** Where a model comes from: a Hugging Face file, from the catalog or from a search. */
export interface ModelSource {
  repo: string;
  file: string;
  name: string;
  sizeBytes: number;
  sha256?: string;
  catalogId?: string;
}

export interface InstalledModel extends ModelSource {
  /** `<repo>/<file>`: stable across catalog changes. */
  id: string;
  path: string;
  installedAt: string;
}

export type DownloadState =
  | { status: 'downloading'; receivedBytes: number; totalBytes: number }
  | { status: 'failed'; error: string }
  | { status: 'done' };

export type DownloadListener = (id: string, state: DownloadState) => void;

export function modelId(source: Pick<ModelSource, 'repo' | 'file'>): string {
  return `${source.repo}/${source.file}`;
}

/** Installed models on disk (with a small manifest) and the downloads in progress. */
export class ModelLibrary {
  private readonly manifestPath: string;
  private readonly downloads = new Map<
    string,
    { controller: AbortController; progress: DownloadProgress }
  >();

  constructor(
    readonly dir: string,
    private readonly options: { fetch?: typeof fetch; urlFor?: (s: ModelSource) => string } = {},
  ) {
    mkdirSync(dir, { recursive: true });
    this.manifestPath = join(dir, 'models.json');
  }

  list(): InstalledModel[] {
    return this.readManifest().filter((m) => existsSync(m.path));
  }

  get(id: string): InstalledModel | undefined {
    return this.list().find((m) => m.id === id);
  }

  isDownloading(id: string): DownloadProgress | undefined {
    return this.downloads.get(id)?.progress;
  }

  /** Start a download; resolves when it ends. Calling it again for the same model is a no-op. */
  async download(
    source: ModelSource,
    listener: DownloadListener,
  ): Promise<InstalledModel | undefined> {
    const id = modelId(source);
    const existing = this.get(id);
    if (existing) return existing;
    if (this.downloads.has(id)) return undefined;

    const controller = new AbortController();
    const entry = { controller, progress: { receivedBytes: 0, totalBytes: source.sizeBytes } };
    this.downloads.set(id, entry);
    const path = this.pathFor(source);
    try {
      await downloadFile({
        url: this.options.urlFor?.(source) ?? huggingFaceFileUrl(source.repo, source.file),
        dest: path,
        expectedBytes: source.sizeBytes || undefined,
        ...(source.sha256 ? { sha256: source.sha256 } : {}),
        signal: controller.signal,
        ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
        onProgress: (progress) => {
          entry.progress = progress;
          listener(id, { status: 'downloading', ...progress });
        },
      });
      const installed: InstalledModel = {
        ...source,
        id,
        path,
        installedAt: new Date().toISOString(),
      };
      this.writeManifest([...this.readManifest().filter((m) => m.id !== id), installed]);
      listener(id, { status: 'done' });
      return installed;
    } catch (error) {
      const message = controller.signal.aborted ? 'Cancelled' : errorMessage(error);
      listener(id, { status: 'failed', error: message });
      return undefined;
    } finally {
      this.downloads.delete(id);
    }
  }

  /** Where a model's file lives in the library. */
  pathFor(source: Pick<ModelSource, 'repo' | 'file'>): string {
    return join(this.dir, source.repo.replace('/', '__'), source.file);
  }

  /**
   * Add a .gguf file that is already on disk (moved by default, so a large file is not
   * duplicated). Checks the size, and the sha256 when the caller knows it.
   */
  async adopt(
    source: ModelSource,
    filePath: string,
    options: { move?: boolean; verify?: (path: string) => Promise<string> } = {},
  ): Promise<InstalledModel> {
    const { size } = await stat(filePath);
    if (source.sizeBytes && size !== source.sizeBytes) {
      throw new Error(`Expected ${source.sizeBytes} bytes, the file has ${size}`);
    }
    if (source.sha256 && options.verify) {
      const digest = await options.verify(filePath);
      if (digest !== source.sha256)
        throw new Error('The file does not match the expected checksum');
    }
    const id = modelId(source);
    const dest = this.pathFor(source);
    mkdirSync(dirname(dest), { recursive: true });
    if (options.move ?? true) {
      try {
        await rename(filePath, dest);
      } catch {
        // Different drive: copy, then remove the original.
        await copyFile(filePath, dest);
        await rm(filePath);
      }
    } else {
      await copyFile(filePath, dest);
    }
    const installed: InstalledModel = {
      ...source,
      sizeBytes: size,
      id,
      path: dest,
      installedAt: new Date().toISOString(),
    };
    this.writeManifest([...this.readManifest().filter((m) => m.id !== id), installed]);
    return installed;
  }

  /** Stop a download. Its partial file is kept, so starting again resumes it. */
  cancel(id: string): void {
    this.downloads.get(id)?.controller.abort();
  }

  async remove(id: string): Promise<void> {
    const model = this.readManifest().find((m) => m.id === id);
    this.writeManifest(this.readManifest().filter((m) => m.id !== id));
    if (model) {
      await rm(model.path, { force: true });
      await rm(`${model.path}.part`, { force: true });
    }
  }

  private readManifest(): InstalledModel[] {
    if (!existsSync(this.manifestPath)) return [];
    try {
      return JSON.parse(readFileSync(this.manifestPath, 'utf-8')) as InstalledModel[];
    } catch {
      return [];
    }
  }

  private writeManifest(models: InstalledModel[]): void {
    writeFileSync(this.manifestPath, JSON.stringify(models, null, 2));
  }
}

import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Connector, FileEntry, FolderConnector } from '@autobrowse/agent';
import type { ConnectorView } from '../shared/ipc';
import { readJson, writeJson } from './store';

/**
 * Connectors (ADR-018): what the user gives the agent besides web pages, kept in
 * `connectors.json`. Each kind has a view for the UI and an implementation of the agent's
 * `Connector` interface. Folders are the first kind.
 */

interface StoredConnector {
  id: string;
  kind: 'folder';
  name: string;
  path: string;
  enabled: boolean;
}

const MAX_FILES = 1000;
const MAX_DEPTH = 3;
const MAX_TEXT_BYTES = 200 * 1024;
const TEXT_FILE = /\.(txt|md|csv|tsv|json|ya?ml|xml|html?|srt|log)$/i;
/** Never offered: hidden files, system leftovers, keys and password databases. */
export const LEFT_OUT = /^\.|^(desktop\.ini|thumbs\.db)$|\.(pem|key|pfx|p12|kdbx|ppk)$/i;

const inside = (parent: string, child: string) => {
  const path = relative(parent, child);
  // On Windows, a folder of another drive comes back as a full path.
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
};

/** The files of a folder and of its subfolders, without following links out of it. */
async function listFolder(root: string): Promise<FileEntry[]> {
  const files: FileEntry[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      if (LEFT_OUT.test(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await visit(path, depth + 1).catch(() => undefined);
      } else if (entry.isFile()) {
        const info = await stat(path).catch(() => undefined);
        if (info) files.push({ name: relative(root, path).split(sep).join('/'), bytes: info.size });
      }
    }
  };
  await visit(root, 0);
  return files;
}

function folderConnector(stored: StoredConnector): FolderConnector {
  /** The real path of a listed file: a link or ".." cannot lead out of the folder. */
  const locate = async (file: string): Promise<string> => {
    const known = (await listFolder(stored.path)).find((f) => f.name === file);
    if (!known) throw new Error(`There is no file "${file}" in this folder`);
    const [root, path] = await Promise.all([
      realpath(stored.path),
      realpath(join(stored.path, file)),
    ]);
    if (!inside(root, path)) throw new Error(`"${file}" is outside this folder`);
    return path;
  };
  return {
    kind: 'folder',
    name: stored.name,
    list: () =>
      listFolder(stored.path).catch(() => {
        throw new Error(`The folder "${stored.name}" cannot be opened: it was moved or deleted`);
      }),
    path: locate,
    read: async (file) => {
      const path = await locate(file);
      if (!TEXT_FILE.test(path)) {
        throw new Error(`"${file}" is not a text file: it can be uploaded, not read`);
      }
      if ((await stat(path)).size > MAX_TEXT_BYTES)
        throw new Error(`"${file}" is too long to read`);
      return readFile(path, 'utf-8');
    },
  };
}

export class ConnectorStore {
  private items: StoredConnector[];
  private readonly listeners = new Set<(connectors: ConnectorView[]) => void>();

  constructor(
    private readonly file: string,
    /** The app's own data (settings, encrypted passwords): never to be given to the agent. */
    private readonly privateDir: string,
  ) {
    this.items = readJson<StoredConnector[]>(file, []).filter((c) => c.kind === 'folder');
  }

  onChange(listener: (connectors: ConnectorView[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async list(): Promise<ConnectorView[]> {
    return Promise.all(
      this.items.map(async (item) => {
        const files = await listFolder(item.path).catch(() => null);
        return {
          ...item,
          available: files !== null,
          files: files?.length ?? 0,
          images:
            files?.filter((f) => /\.(jpe?g|png|gif|webp|avif|heic|bmp|svg)$/i.test(f.name))
              .length ?? 0,
        };
      }),
    );
  }

  /** Why a folder cannot be given to the agent, or null when it can. */
  refusal(picked: string): string | null {
    const path = resolve(picked);
    if (dirname(path) === path || inside(path, homedir())) {
      return 'This gives access to too much. Choose a smaller folder, for one use.';
    }
    if (inside(path, this.privateDir) || inside(this.privateDir, path)) {
      return 'This folder holds the data of AutoBrowse itself. Choose another one.';
    }
    return this.items.some((c) => resolve(c.path) === path)
      ? 'This folder is already connected.'
      : null;
  }

  addFolder(picked: string): void {
    const path = resolve(picked);
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error('Choose a folder');
    const refused = this.refusal(path);
    if (refused) throw new Error(refused);
    this.items.push({
      id: randomUUID(),
      kind: 'folder',
      name: this.freeName(basename(path)),
      path,
      enabled: true,
    });
    this.changed();
  }

  update(id: string, patch: { name?: string; enabled?: boolean }): void {
    const item = this.items.find((c) => c.id === id);
    if (!item) throw new Error('This connector no longer exists');
    const name = patch.name?.replace(/["{}]/g, '').trim();
    if (name && name !== item.name) item.name = this.freeName(name.slice(0, 40), id);
    if (patch.enabled !== undefined) item.enabled = patch.enabled;
    this.changed();
  }

  /** Forget a connector. The folder itself is not touched. */
  delete(id: string): void {
    this.items = this.items.filter((c) => c.id !== id);
    this.changed();
  }

  /** What a run may use. A new array each time: approvals given to a run end with it. */
  forRun(): Connector[] {
    return this.items.filter((c) => c.enabled).map(folderConnector);
  }

  /** Names are how goals and the model call a connector: two never share one. */
  private freeName(name: string, self?: string): string {
    const taken = new Set(this.items.filter((c) => c.id !== self).map((c) => c.name.toLowerCase()));
    let free = name;
    for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} ${n}`;
    return free;
  }

  private changed(): void {
    writeJson(this.file, this.items);
    void this.list().then((list) => {
      for (const listener of this.listeners) listener(list);
    });
  }
}

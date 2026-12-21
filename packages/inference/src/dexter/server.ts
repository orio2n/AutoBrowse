import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, relative } from 'node:path';

/**
 * Runs the Dexter-1 server (Python, from github.com/Steelman-Labs/dexter) as a child process.
 * The server only loads its model from the Hugging Face cache, so AutoBrowse lays out a cache
 * folder whose files are hard links to the model folder the user already has: nothing is
 * downloaded again, and the server runs offline.
 */

export const DEXTER_MODEL_REPO = 'SteelmanLabs/Dexter-1-0.8B';
export const DEXTER_SERVER_REPO = 'https://github.com/Steelman-Labs/dexter';
/** Release 0.1.4 (2026-12-19). Pinned: the server is third-party code that runs on the user's machine. */
export const DEXTER_SERVER_COMMIT = '12c36012eb2ea81563d4bdb9543193995ed29bfb';

/** Files the server checks for before it loads the model (`dexter_server/config.py`). */
export const DEXTER_MODEL_FILES = [
  'model_settings.json',
  'pretrained_model/config.json',
  'pretrained_model/model.safetensors',
  'pretrained_model/policy_preprocessor_step_5_normalizer_processor.safetensors',
  'processor/chat_template.jinja',
  'processor/config.json',
  'processor/merges.txt',
  'processor/preprocessor_config.json',
  'processor/tokenizer.json',
  'processor/tokenizer_config.json',
  'processor/video_preprocessor_config.json',
  'processor/vocab.json',
] as const;

export interface DexterModelInfo {
  dir: string;
  sizeBytes: number;
  missing: string[];
}

/** Check a Dexter model folder (a download of the Hugging Face repo). */
export async function inspectDexterModel(dir: string): Promise<DexterModelInfo | null> {
  if (!existsSync(dir)) return null;
  const missing: string[] = [];
  let sizeBytes = 0;
  for (const file of DEXTER_MODEL_FILES) {
    try {
      sizeBytes += (await stat(join(dir, file))).size;
    } catch {
      missing.push(file);
    }
  }
  return { dir, sizeBytes, missing };
}

/** Where `uv sync` puts the server's command. */
export function dexterServerCommand(serverDir: string): string | null {
  const venv = join(serverDir, 'src', 'server', '.venv');
  const command =
    process.platform === 'win32'
      ? join(venv, 'Scripts', 'dexter-server.exe')
      : join(venv, 'bin', 'dexter-server');
  return existsSync(command) ? command : null;
}

function run(
  command: string,
  args: string[],
  cwd: string,
  onLog: (line: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, env: process.env });
    const forward = (data: Buffer) =>
      data
        .toString()
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .forEach(onLog);
    child.stdout.on('data', forward);
    child.stderr.on('data', forward);
    child.on('error', (error) =>
      reject(new Error(`Could not run ${command}: ${error.message}. Is it installed?`)),
    );
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} ${args[0]} failed (exit ${code})`)),
    );
  });
}

/**
 * Clone the server at the pinned commit and install its Python environment with uv. Downloads
 * several GB (PyTorch with CUDA): call it only after the user agreed to it.
 */
export async function installDexterServer(
  serverDir: string,
  onLog: (line: string) => void,
): Promise<void> {
  if (!existsSync(join(serverDir, '.git'))) {
    await mkdir(join(serverDir, '..'), { recursive: true });
    await run(
      'git',
      ['clone', '--filter=blob:none', '--no-checkout', DEXTER_SERVER_REPO, serverDir],
      join(serverDir, '..'),
      onLog,
    );
  }
  await run(
    'git',
    ['-c', 'advice.detachedHead=false', 'checkout', DEXTER_SERVER_COMMIT],
    serverDir,
    onLog,
  );
  await run('uv', ['sync', '--frozen'], join(serverDir, 'src', 'server'), onLog);
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.cache' || entry.name === '.git') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(path)));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

/** Same file without copying 4 GB when possible: hard link, then symbolic link, then copy. */
async function place(source: string, target: string): Promise<void> {
  try {
    const [a, b] = await Promise.all([stat(source), stat(target)]);
    if (a.size === b.size && a.ino === b.ino) return;
    await rm(target);
  } catch {
    // target missing
  }
  try {
    await link(source, target);
  } catch {
    try {
      await symlink(source, target);
    } catch {
      await copyFile(source, target);
    }
  }
}

/**
 * Lay out `hubDir` as a Hugging Face cache holding the Dexter repo, from a plain model folder.
 * Returns the hub folder to pass as HF_HUB_CACHE.
 */
export async function prepareDexterCache(modelDir: string, hubDir: string): Promise<string> {
  let revision = 'local';
  try {
    const meta = await readFile(
      join(modelDir, '.cache', 'huggingface', 'download', 'config.json.metadata'),
      'utf8',
    );
    const first = meta.split(/\r?\n/)[0]?.trim();
    if (first && /^[0-9a-f]{40}$/.test(first)) revision = first;
  } catch {
    // not a `hf download --local-dir` folder: any revision name works offline
  }
  const repoDir = join(hubDir, `models--${DEXTER_MODEL_REPO.replace('/', '--')}`);
  const snapshot = join(repoDir, 'snapshots', revision);
  for (const source of await filesUnder(modelDir)) {
    const target = join(snapshot, relative(modelDir, source));
    await mkdir(join(target, '..'), { recursive: true });
    await place(source, target);
  }
  await mkdir(join(repoDir, 'refs'), { recursive: true });
  await writeFile(join(repoDir, 'refs', 'main'), revision);
  return hubDir;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('no port')),
      );
    });
  });
}

export interface DexterServerOptions {
  /** The cloned repository (see `installDexterServer`). */
  serverDir: string;
  /** The model folder: a download of SteelmanLabs/Dexter-1-0.8B. */
  modelDir: string;
  /** Scratch space for the cache layout and temporary files; best on the model's drive. */
  workDir: string;
  /** Torch device: cuda:0 (default), cpu, or mlx on Apple silicon. */
  device?: string;
  onLog?: (line: string) => void;
  /** Longest wait for the model to load. Default 5 minutes. */
  startTimeoutMs?: number;
}

export interface DexterServerEndpoint {
  url: string;
  key: string;
}

/** The server as a child process on 127.0.0.1, with a fresh key so other programs cannot use it. */
export class DexterServerProcess {
  private child: ChildProcess | null = null;
  private endpoint: DexterServerEndpoint | null = null;

  constructor(private readonly options: DexterServerOptions) {}

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null;
  }

  get current(): DexterServerEndpoint | null {
    return this.running ? this.endpoint : null;
  }

  async start(): Promise<DexterServerEndpoint> {
    if (this.running && this.endpoint) return this.endpoint;
    const { serverDir, modelDir, workDir } = this.options;
    const log = this.options.onLog ?? (() => undefined);
    const command = dexterServerCommand(serverDir);
    if (!command) throw new Error('The Dexter server is not installed');
    const model = await inspectDexterModel(modelDir);
    if (!model) throw new Error(`No Dexter model in ${modelDir}`);
    if (model.missing.length > 0)
      throw new Error(`The Dexter model folder lacks ${model.missing.join(', ')}`);

    const hub = await prepareDexterCache(modelDir, join(workDir, 'hub'));
    const tmp = join(workDir, 'tmp');
    await mkdir(tmp, { recursive: true });
    const port = await freePort();
    const key = randomBytes(24).toString('hex');
    const device = this.options.device ?? (process.platform === 'darwin' ? 'mlx' : 'cuda:0');
    log(`Starting the Dexter server on port ${port} (${device})`);

    const child = spawn(
      command,
      [
        'serve',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--device',
        device,
        '--keep-running',
      ],
      {
        cwd: join(serverDir, 'src', 'server'),
        windowsHide: true,
        env: {
          ...process.env,
          HF_HUB_CACHE: hub,
          HF_HUB_OFFLINE: '1',
          HF_HUB_DISABLE_TELEMETRY: '1',
          DEXTER_SERVER_KEY: key,
          PYTHONUNBUFFERED: '1',
          // The server links the weights into a temporary folder; on the same drive that is a
          // hard link instead of a 4 GB copy.
          TMP: tmp,
          TEMP: tmp,
          TMPDIR: tmp,
        },
      },
    );
    this.child = child;
    const url = `ws://127.0.0.1:${port}/ws`;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('The Dexter server did not start in time'));
        void this.stop();
      }, this.options.startTimeoutMs ?? 300_000);
      let lastLines: string[] = [];
      const onData = (data: Buffer) => {
        for (const line of data.toString().split(/\r?\n/)) {
          if (!line.trim()) continue;
          log(line);
          lastLines = [...lastLines.slice(-4), line];
          if (line.includes('serving on ws://')) {
            clearTimeout(timer);
            resolve();
          }
        }
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(new Error(`Could not start the Dexter server: ${error.message}`));
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        this.child = null;
        reject(new Error(`The Dexter server stopped (exit ${code}): ${lastLines.join(' | ')}`));
      });
    });
    this.endpoint = { url, key };
    return this.endpoint;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.endpoint = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 5_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
  }
}

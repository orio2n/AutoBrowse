import { createHash, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { rename, rm, stat, truncate } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
}

export interface DownloadOptions {
  url: string;
  /** Final path. Data goes to `<dest>.part` until it is complete and verified. */
  dest: string;
  expectedBytes?: number;
  /** Lower-case hex. When given, a mismatch deletes the file and fails the download. */
  sha256?: string;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityError';
  }
}

async function hashFile(path: string, hash: Hash): Promise<void> {
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
}

/**
 * Download a large file with resume and integrity checks. A cancelled or interrupted download
 * keeps its `.part` file and continues from there next time (HTTP Range).
 */
export async function downloadFile(options: DownloadOptions): Promise<void> {
  const { url, dest, expectedBytes, onProgress, signal } = options;
  const part = `${dest}.part`;
  mkdirSync(dirname(dest), { recursive: true });

  let start = existsSync(part) ? (await stat(part)).size : 0;
  if (expectedBytes !== undefined && start > expectedBytes) {
    await rm(part);
    start = 0;
  }

  let hash = createHash('sha256');
  if (start > 0 && options.sha256) await hashFile(part, hash);

  const response = await (options.fetch ?? fetch)(url, {
    headers: start > 0 ? { range: `bytes=${start}-` } : {},
    redirect: 'follow',
    ...(signal ? { signal } : {}),
  });
  if (start > 0 && response.status === 200) {
    // The server ignored the range: start over.
    await truncate(part, 0);
    start = 0;
    hash = createHash('sha256');
  } else if (start > 0 && response.status === 416) {
    // Nothing left to fetch: the part file is already complete.
  } else if (!response.ok) {
    throw new Error(`Download failed: the server answered ${response.status}`);
  }

  const length = Number(response.headers.get('content-length') ?? 0);
  const totalBytes = expectedBytes ?? (length ? start + length : 0);
  let receivedBytes = start;
  let lastReport = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!onProgress || (!force && now - lastReport < 200)) return;
    lastReport = now;
    onProgress({ receivedBytes, totalBytes });
  };

  if (response.status !== 416 && response.body) {
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        receivedBytes += chunk.length;
        report();
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>),
      meter,
      createWriteStream(part, { flags: start > 0 ? 'a' : 'w' }),
      ...(signal ? [{ signal }] : []),
    );
  }
  report(true);

  const size = (await stat(part)).size;
  if (expectedBytes !== undefined && size !== expectedBytes) {
    throw new IntegrityError(`Incomplete download: ${size} of ${expectedBytes} bytes`);
  }
  if (options.sha256) {
    if (response.status === 416) {
      hash = createHash('sha256');
      await hashFile(part, hash);
    }
    const digest = hash.digest('hex');
    if (digest !== options.sha256.toLowerCase()) {
      await rm(part, { force: true });
      throw new IntegrityError('The downloaded file is corrupted (checksum mismatch). Try again.');
    }
  }
  await rename(part, dest);
}

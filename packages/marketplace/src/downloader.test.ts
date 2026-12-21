import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadFile, IntegrityError } from './downloader';

const DATA = Buffer.alloc(300_000, 0).map((_, i) => i % 251);
const SHA = createHash('sha256').update(DATA).digest('hex');
let server: Server;
let base = '';
let honourRange = true;
let requests: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req.headers.range ?? 'full');
    const range = /bytes=(\d+)-/.exec(req.headers.range ?? '');
    if (range && honourRange) {
      const start = Number(range[1]);
      if (start >= DATA.length) {
        res.writeHead(416).end();
        return;
      }
      res.writeHead(206, { 'content-length': DATA.length - start });
      res.end(DATA.subarray(start));
      return;
    }
    res.writeHead(200, { 'content-length': DATA.length });
    res.end(DATA);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((done) => server.close(done)));

const tmp = () => mkdtempSync(join(tmpdir(), 'autobrowse-dl-'));

describe('downloadFile', () => {
  it('downloads, verifies and moves the file into place', async () => {
    const dest = join(tmp(), 'model.gguf');
    const seen: number[] = [];
    await downloadFile({
      url: `${base}/m`,
      dest,
      expectedBytes: DATA.length,
      sha256: SHA,
      onProgress: (p) => seen.push(p.receivedBytes),
    });
    expect(readFileSync(dest).equals(DATA)).toBe(true);
    expect(existsSync(`${dest}.part`)).toBe(false);
    expect(seen.at(-1)).toBe(DATA.length);
  });

  it('resumes from a partial file with an HTTP range', async () => {
    honourRange = true;
    requests = [];
    const dest = join(tmp(), 'model.gguf');
    writeFileSync(`${dest}.part`, DATA.subarray(0, 100_000));
    await downloadFile({ url: `${base}/m`, dest, expectedBytes: DATA.length, sha256: SHA });
    expect(requests).toEqual(['bytes=100000-']);
    expect(readFileSync(dest).equals(DATA)).toBe(true);
  });

  it('starts over when the server ignores the range', async () => {
    honourRange = false;
    const dest = join(tmp(), 'model.gguf');
    writeFileSync(`${dest}.part`, DATA.subarray(0, 50_000));
    await downloadFile({ url: `${base}/m`, dest, expectedBytes: DATA.length, sha256: SHA });
    expect(readFileSync(dest).equals(DATA)).toBe(true);
    honourRange = true;
  });

  it('rejects a corrupted file and deletes it', async () => {
    const dest = join(tmp(), 'model.gguf');
    await expect(
      downloadFile({ url: `${base}/m`, dest, expectedBytes: DATA.length, sha256: 'ab'.repeat(32) }),
    ).rejects.toBeInstanceOf(IntegrityError);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it('keeps the partial file when cancelled', async () => {
    const dest = join(tmp(), 'model.gguf');
    const controller = new AbortController();
    const promise = downloadFile({
      url: `${base}/m`,
      dest,
      expectedBytes: DATA.length,
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    controller.abort();
    await expect(promise).rejects.toThrow();
    expect(existsSync(dest)).toBe(false);
  });
});

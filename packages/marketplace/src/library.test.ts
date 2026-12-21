import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ModelLibrary, modelId, type DownloadState } from './library';

const DATA = Buffer.from('GGUF fake model weights');
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((_req, res) => res.writeHead(200).end(DATA));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((done) => server.close(done)));

describe('ModelLibrary', () => {
  it('downloads, lists and removes models', async () => {
    const library = new ModelLibrary(mkdtempSync(join(tmpdir(), 'autobrowse-lib-')), {
      urlFor: (s) => `${base}/${s.file}`,
    });
    const source = {
      repo: 'org/Model-GGUF',
      file: 'model-Q4_K_M.gguf',
      name: 'Model',
      sizeBytes: DATA.length,
      sha256: createHash('sha256').update(DATA).digest('hex'),
    };
    const states: DownloadState['status'][] = [];
    const installed = await library.download(source, (_id, state) => states.push(state.status));

    expect(installed?.id).toBe(modelId(source));
    expect(states.at(-1)).toBe('done');
    expect(library.list().map((m) => m.id)).toEqual(['org/Model-GGUF/model-Q4_K_M.gguf']);
    expect(existsSync(installed!.path)).toBe(true);

    await library.remove(installed!.id);
    expect(library.list()).toEqual([]);
    expect(existsSync(installed!.path)).toBe(false);
  });

  it('reports a failed download', async () => {
    const library = new ModelLibrary(mkdtempSync(join(tmpdir(), 'autobrowse-lib-')), {
      urlFor: () => `${base}/x`,
    });
    const states: DownloadState[] = [];
    await library.download(
      { repo: 'a/b', file: 'c.gguf', name: 'C', sizeBytes: DATA.length, sha256: '00'.repeat(32) },
      (_id, state) => states.push(state),
    );
    expect(states.at(-1)).toMatchObject({ status: 'failed' });
    expect(library.list()).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { listHubGgufFiles, searchHubModels } from './huggingface';

function fakeFetch(routes: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: key ? 200 : 404 });
  }) as typeof fetch;
}

describe('Hugging Face search', () => {
  it('lists GGUF repositories', async () => {
    const fetch = fakeFetch({ '/api/models?': [{ id: 'org/A-GGUF', downloads: 5, likes: 1 }] });
    expect(await searchHubModels('a', { fetch })).toEqual([
      { repo: 'org/A-GGUF', downloads: 5, likes: 1 },
    ]);
  });

  it('lists single-file GGUF files with quantization, smallest first', async () => {
    const fetch = fakeFetch({
      '/tree/main': [
        { type: 'file', path: 'README.md', size: 10 },
        { type: 'file', path: 'model-Q8_0.gguf', size: 800, lfs: { oid: 'b'.repeat(64) } },
        { type: 'file', path: 'model-Q4_K_M.gguf', size: 400, lfs: { oid: 'a'.repeat(64) } },
        { type: 'file', path: 'mmproj-model-f16.gguf', size: 100 },
        { type: 'file', path: 'big-Q4_K_M-00001-of-00002.gguf', size: 900 },
      ],
    });
    expect(await listHubGgufFiles('org/A-GGUF', { fetch })).toEqual([
      { file: 'model-Q4_K_M.gguf', sizeBytes: 400, sha256: 'a'.repeat(64), quantization: 'Q4_K_M' },
      { file: 'model-Q8_0.gguf', sizeBytes: 800, sha256: 'b'.repeat(64), quantization: 'Q8_0' },
    ]);
  });
});

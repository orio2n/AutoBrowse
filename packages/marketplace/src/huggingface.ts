/** Hugging Face Hub search, used only when the user searches the marketplace. */

export interface HubModel {
  repo: string;
  downloads: number;
  likes: number;
}

export interface HubFile {
  file: string;
  sizeBytes: number;
  sha256?: string;
  /** e.g. `Q4_K_M`, read from the file name. */
  quantization?: string;
}

const API = 'https://huggingface.co/api';

async function getJson<T>(url: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<T> {
  const response = await fetchImpl(url, signal ? { signal } : {});
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status}`);
  return (await response.json()) as T;
}

/** GGUF repositories matching `query`, most downloaded first. */
export async function searchHubModels(
  query: string,
  options: { limit?: number; fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<HubModel[]> {
  const params = new URLSearchParams({
    search: query,
    filter: 'gguf',
    sort: 'downloads',
    limit: String(options.limit ?? 20),
  });
  const list = await getJson<{ id: string; downloads?: number; likes?: number }[]>(
    `${API}/models?${params}`,
    options.fetch ?? fetch,
    options.signal,
  );
  return list.map((m) => ({ repo: m.id, downloads: m.downloads ?? 0, likes: m.likes ?? 0 }));
}

const QUANT = /\b(I?Q[1-8](?:_[0-9A-Z]+)*|F16|BF16|F32)\b/i;

/** Single-file GGUF models in a repository (split files and vision projectors are left out). */
export async function listHubGgufFiles(
  repo: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<HubFile[]> {
  const tree = await getJson<
    { type: string; path: string; size?: number; lfs?: { oid: string } }[]
  >(`${API}/models/${repo}/tree/main?recursive=true`, options.fetch ?? fetch, options.signal);
  return tree
    .filter(
      (f) =>
        f.type === 'file' &&
        f.path.toLowerCase().endsWith('.gguf') &&
        !/mmproj/i.test(f.path) &&
        !/-\d{5}-of-\d{5}\.gguf$/i.test(f.path),
    )
    .map((f) => {
      const quantization = QUANT.exec(f.path.replace(/[-.]/g, ' '))?.[1]?.toUpperCase();
      return {
        file: f.path,
        sizeBytes: f.size ?? 0,
        ...(f.lfs?.oid ? { sha256: f.lfs.oid } : {}),
        ...(quantization ? { quantization } : {}),
      };
    })
    .sort((a, b) => a.sizeBytes - b.sizeBytes);
}

import catalogJson from '../../../catalog/models.json';

/** A model curated for browser tasks (`catalog/models.json`). */
export interface CatalogModel {
  id: string;
  name: string;
  parameters: string;
  quantization: string;
  /** Hugging Face repository, e.g. `unsloth/Qwen3-4B-Instruct-2507-GGUF`. */
  repo: string;
  file: string;
  sizeBytes: number;
  sha256: string;
  license: string;
  description: string;
}

export interface Catalog {
  version: number;
  updated: string;
  note: string;
  models: CatalogModel[];
}

export const CATALOG: Catalog = catalogJson as Catalog;

export function huggingFaceFileUrl(repo: string, file: string): string {
  const path = file.split('/').map(encodeURIComponent).join('/');
  return `https://huggingface.co/${repo}/resolve/main/${path}`;
}

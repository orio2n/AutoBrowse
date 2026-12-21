import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG } from '@autobrowse/marketplace';

/** Models downloaded by a development build of the app live here, unless overridden. */
export function devModelsDir(): string {
  if (process.env.AUTOBROWSE_MODELS_DIR) return process.env.AUTOBROWSE_MODELS_DIR;
  return join(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), '.dev-data', 'models');
}

/** Accept a path to a .gguf file, or a catalog id of a model already downloaded. */
export function resolveModelPath(model: string): string {
  if (model.endsWith('.gguf')) {
    if (!existsSync(model)) throw new Error(`No model file at ${model}`);
    return resolve(model);
  }
  const entry = CATALOG.models.find((m) => m.id === model);
  if (!entry) {
    throw new Error(
      `Unknown model "${model}". Catalog ids: ${CATALOG.models.map((m) => m.id).join(', ')}`,
    );
  }
  const path = join(devModelsDir(), entry.repo.replace('/', '__'), entry.file);
  if (!existsSync(path))
    throw new Error(`${entry.name} is not downloaded yet (expected at ${path})`);
  return path;
}

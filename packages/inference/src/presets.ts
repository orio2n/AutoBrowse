import { OpenAICompatibleProvider } from './openai-compatible';
import type { ModelInfo } from './types';

export interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
}

/** Local servers AutoBrowse knows out of the box. All of them stay on this machine. */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: 'atomic-chat', label: 'Atomic Chat', baseUrl: 'http://localhost:1337/v1' },
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
  { id: 'lm-studio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
  { id: 'llama-server', label: 'llama.cpp server', baseUrl: 'http://localhost:8080/v1' },
];

export interface DetectedServer extends ProviderPreset {
  models: ModelInfo[];
}

/** Probe the known local servers and return the ones that answer, with their models. */
export async function detectLocalServers(
  options: { timeoutMs?: number; fetch?: typeof fetch; presets?: readonly ProviderPreset[] } = {},
): Promise<DetectedServer[]> {
  const presets = options.presets ?? PROVIDER_PRESETS;
  const results = await Promise.all(
    presets.map(async (preset) => {
      const provider = new OpenAICompatibleProvider({
        ...preset,
        model: '',
        timeoutMs: options.timeoutMs ?? 800,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      try {
        return { ...preset, models: await provider.listModels() };
      } catch {
        return null;
      }
    }),
  );
  return results.filter((r): r is DetectedServer => r !== null);
}

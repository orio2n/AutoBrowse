import { OpenAICompatibleProvider, type ProviderQuirks } from './openai-compatible';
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

/** "localhost:8000" → "http://localhost:8000/v1": what people copy from a server's log. */
export function normalizeServerUrl(input: string): string {
  const typed = input.trim();
  if (!typed) throw new Error('Type the server address, for example http://localhost:8000/v1');
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`);
  } catch {
    throw new Error(`"${typed}" is not a valid address`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The address must start with https:// or http://');
  }
  // 0.0.0.0 is where a server listens, not an address to call.
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost';
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '');
  return `${url.origin}${path || '/v1'}`;
}

export type CloudProviderId =
  'openai' | 'anthropic' | 'gemini' | 'mistral' | 'groq' | 'openrouter' | 'custom';

/**
 * Providers outside this machine, all through their OpenAI-compatible endpoint. They are an
 * explicit opt-in (principle 2): the user adds one with their own key, and the UI says that goals
 * and page contents are sent to it.
 */
export interface CloudProviderPreset {
  id: CloudProviderId;
  label: string;
  /** Empty for `custom`: the user types the address. */
  baseUrl: string;
  /** Where to create an API key. */
  keyUrl?: string;
  /** Offered when the provider cannot list its models. */
  suggestedModels?: string[];
  quirks?: ProviderQuirks;
}

export const CLOUD_PROVIDERS: readonly CloudProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    baseUrl: 'https://api.anthropic.com/v1',
    keyUrl: 'https://platform.claude.com/keys/api-keys',
    suggestedModels: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    // Its compatibility layer accepts only strict JSON schemas, rejects a temperature below 1 on
    // recent models, and thinks by default, which takes output tokens.
    quirks: { temperature: false, strictSchema: true, minMaxTokens: 4096 },
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    keyUrl: 'https://console.mistral.ai/api-keys',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
  },
  { id: 'custom', label: 'Other OpenAI-compatible server', baseUrl: '' },
];

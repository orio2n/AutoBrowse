import { errorMessage } from '@autobrowse/shared';
import type { ChatRequest, ChatResponse, LlmProvider, ModelInfo } from './types';

export interface OpenAICompatibleOptions {
  /** Base URL including `/v1`, for example `http://localhost:11434/v1`. */
  baseUrl: string;
  model: string;
  id?: string;
  label?: string;
  /** Most local servers ignore it; some proxies need one. */
  apiKey?: string;
  /** Per-request timeout. Local models on CPU can be slow, so the default is generous. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Known differences of a server from the OpenAI API. Others are learned from its errors. */
  quirks?: ProviderQuirks;
}

export interface ProviderQuirks {
  /** Send `temperature`. Some models accept only their default (recent Claude, OpenAI reasoning). */
  temperature?: boolean;
  /** Send `strict: true` with a JSON schema (required by Anthropic's compatibility layer). */
  strictSchema?: boolean;
  /** Ask for at least this many output tokens, for models that think before answering. */
  minMaxTokens?: number;
}

/**
 * How to ask for structured output. Servers differ: llama-server, LM Studio and Ollama accept
 * `json_schema`; some only `json_object`; a few accept neither. We try the strongest first and
 * remember what worked.
 */
type StructuredMode = 'json_schema' | 'json_object' | 'none';
const MODE_ORDER: StructuredMode[] = ['json_schema', 'json_object', 'none'];

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

interface CompletionBody {
  model?: string;
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string } | string;
}

/** Talks to any local server that speaks the OpenAI chat completions API (ADR-003). */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly id: string;
  readonly label: string;
  readonly model: string;
  private readonly baseUrl: string;
  private structuredMode: StructuredMode = 'json_schema';
  private sendTemperature: boolean;
  private strictSchema: boolean;
  private maxTokensField: 'max_tokens' | 'max_completion_tokens' = 'max_tokens';

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.id = options.id ?? 'openai-compatible';
    this.label = options.label ?? this.baseUrl;
    this.sendTemperature = options.quirks?.temperature ?? true;
    this.strictSchema = options.quirks?.strictSchema ?? false;
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const start = Date.now();
    const modes = request.jsonSchema
      ? MODE_ORDER.slice(MODE_ORDER.indexOf(this.structuredMode))
      : (['none'] as StructuredMode[]);

    let lastError: unknown;
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[i]!;
      try {
        const body = await this.post(
          '/chat/completions',
          this.buildBody(request, mode),
          request.signal,
        );
        if (request.jsonSchema) this.structuredMode = mode;
        const content = body.choices?.[0]?.message?.content ?? '';
        const response: ChatResponse = {
          content,
          durationMs: Date.now() - start,
          model: body.model ?? this.model,
        };
        if (body.usage) {
          response.usage = {
            promptTokens: body.usage.prompt_tokens ?? 0,
            completionTokens: body.usage.completion_tokens ?? 0,
          };
        }
        return response;
      } catch (error) {
        lastError = error;
        // A parameter this server does not take: drop or rename it, then try the same mode again.
        if (error instanceof ProviderError && error.status === 400 && this.adapt(error, mode)) {
          i -= 1;
          continue;
        }
        // Only a rejected request format is worth retrying with a weaker mode.
        const rejected =
          error instanceof ProviderError &&
          error.status !== undefined &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 404;
        if (!rejected || mode === 'none') throw error;
      }
    }
    throw lastError;
  }

  async listModels(): Promise<ModelInfo[]> {
    const body = await this.request<{ data?: { id: string }[] }>('GET', '/models');
    return (body.data ?? []).map((m) => ({ id: m.id }));
  }

  /**
   * Learn from a 400 error that names a parameter: returns true when the request changed and is
   * worth sending again. Each change happens once, so this cannot loop.
   */
  private adapt(error: ProviderError, mode: StructuredMode): boolean {
    const message = error.message;
    if (this.sendTemperature && /temperature/i.test(message)) {
      this.sendTemperature = false;
      return true;
    }
    if (this.maxTokensField === 'max_tokens' && /max_completion_tokens/i.test(message)) {
      this.maxTokensField = 'max_completion_tokens';
      return true;
    }
    if (!this.strictSchema && mode === 'json_schema' && /\bstrict\b/i.test(message)) {
      this.strictSchema = true;
      return true;
    }
    return false;
  }

  private buildBody(request: ChatRequest, mode: StructuredMode): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: request.messages,
      stream: false,
    };
    if (this.sendTemperature) body.temperature = request.temperature ?? 0;
    if (request.maxTokens !== undefined) {
      body[this.maxTokensField] = Math.max(
        request.maxTokens,
        this.options.quirks?.minMaxTokens ?? 0,
      );
    }
    if (request.jsonSchema && mode === 'json_schema') {
      body.response_format = {
        type: 'json_schema',
        json_schema: {
          name: request.jsonSchema.name,
          schema: request.jsonSchema.schema,
          ...(this.strictSchema ? { strict: true } : {}),
        },
      };
    } else if (request.jsonSchema && mode === 'json_object') {
      body.response_format = { type: 'json_object' };
    }
    return body;
  }

  private post(path: string, body: unknown, signal?: AbortSignal): Promise<CompletionBody> {
    return this.request<CompletionBody>('POST', path, body, signal);
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const doFetch = this.options.fetch ?? fetch;
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 180_000);
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;

    let response: Response;
    try {
      response = await doFetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw new ProviderError('Request cancelled');
      if (timeout.aborted) throw new ProviderError(`${this.label} did not answer in time`);
      throw new ProviderError(
        `Cannot reach ${this.label} at ${this.baseUrl}. Is it running? (${errorMessage(error)})`,
      );
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const detail = readError(parsed) ?? text.slice(0, 300);
      throw new ProviderError(
        `${this.label} answered ${response.status}: ${detail}`,
        response.status,
      );
    }
    if (parsed === undefined)
      throw new ProviderError(`${this.label} sent a response that is not JSON`);
    return parsed as T;
  }
}

function readError(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const error = (body as CompletionBody).error;
  if (typeof error === 'string') return error;
  return error?.message;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface JsonSchemaFormat {
  /** Short identifier, letters, digits and underscores (required by some servers). */
  name: string;
  schema: Record<string, unknown>;
}

export interface ChatRequest {
  messages: ChatMessage[];
  /** Ask for output that follows this JSON schema, when the server supports it. */
  jsonSchema?: JsonSchemaFormat;
  /** Defaults to 0: the agent wants the most likely action, not creativity. */
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatResponse {
  content: string;
  usage?: TokenUsage;
  durationMs: number;
  model: string;
}

export interface ModelInfo {
  id: string;
}

/** Anything that can answer a chat request: a local server today, the built-in runtime in M3. */
export interface LlmProvider {
  readonly id: string;
  readonly label: string;
  readonly model: string;
  /** Any schema is followed exactly and at no cost, even one that changes on every request. */
  readonly exactSchema?: boolean;
  chat(request: ChatRequest): Promise<ChatResponse>;
  listModels(): Promise<ModelInfo[]>;
}

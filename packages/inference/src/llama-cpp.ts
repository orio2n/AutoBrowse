import { basename } from 'node:path';
import type {
  ChatHistoryItem,
  Llama,
  LlamaChatSession,
  LlamaContext,
  LlamaGrammar,
  LlamaModel,
} from 'node-llama-cpp';
import { toGbnfJsonSchema } from './gbnf-schema';
import type { ChatRequest, ChatResponse, LlmProvider, ModelInfo } from './types';

/** A page snapshot, the history and the answer take up to about 5k tokens. */
const MIN_CONTEXT = 6144;
const MAX_GRAMMARS = 16;

export interface LlamaCppOptions {
  /** Path to a .gguf file on disk. */
  modelPath: string;
  /** Name shown to the user; defaults to the file name. */
  modelName?: string;
  /** Upper bound for the context window, in tokens. */
  contextSize?: number;
  /** Force CPU with `false`; `auto` picks CUDA, Metal or Vulkan when available. */
  gpu?: 'auto' | false;
  onLoadProgress?: (progress: number) => void;
}

interface Loaded {
  llama: Llama;
  model: LlamaModel;
  context: LlamaContext;
  session: LlamaChatSession;
}

/**
 * The built-in runtime (ADR-003): llama.cpp through node-llama-cpp, running GGUF models on the
 * user's machine with grammar-constrained JSON output.
 *
 * One chat session is kept alive and its history replaced on every request, so the KV cache of
 * the shared prefix (system prompt) is reused between turns. Requests run one at a time.
 */
export class LlamaCppProvider implements LlmProvider {
  readonly id = 'built-in';
  readonly label = 'Built-in (llama.cpp)';
  readonly model: string;
  readonly exactSchema = true;
  private loading: Promise<Loaded> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly grammars = new Map<string, Promise<LlamaGrammar>>();

  constructor(private readonly options: LlamaCppOptions) {
    this.model = options.modelName ?? basename(options.modelPath);
  }

  /** Load the model now rather than on the first request. */
  load(): Promise<Loaded> {
    this.loading ??= this.doLoad().catch((error: unknown) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  /** GPU backend in use (`cuda`, `metal`, `vulkan`) or `false` for CPU, once loaded. */
  async backend(): Promise<string | false> {
    return (await this.load()).llama.gpu;
  }

  chat(request: ChatRequest): Promise<ChatResponse> {
    const run = this.queue.then(() => this.doChat(request));
    this.queue = run.catch(() => undefined);
    return run;
  }

  async listModels(): Promise<ModelInfo[]> {
    return [{ id: this.model }];
  }

  async dispose(): Promise<void> {
    const loaded = await this.loading?.catch(() => undefined);
    this.loading = undefined;
    if (!loaded) return;
    loaded.session.dispose();
    await loaded.context.dispose();
    await loaded.model.dispose();
  }

  private async doLoad(): Promise<Loaded> {
    // Imported lazily: the native binding is large and only needed once a model is used.
    const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
    const llama = await getLlama({ gpu: this.options.gpu ?? 'auto' });
    const contextSize = this.options.contextSize ?? 8192;
    // Leave room in VRAM for a full context. When another model shares the GPU (Dexter), "auto"
    // alone keeps every layer and shrinks the context below what one page needs; so ask for room
    // for the context, and if it still does not fit, keep fewer layers on the GPU, down to none.
    let gpuLayers: number | { fitContext: { contextSize: number } } = {
      fitContext: { contextSize },
    };
    let model: LlamaModel;
    let context: LlamaContext;
    for (;;) {
      model = await llama.loadModel({
        modelPath: this.options.modelPath,
        gpuLayers,
        ...(this.options.onLoadProgress ? { onLoadProgress: this.options.onLoadProgress } : {}),
      });
      try {
        context = await model.createContext({
          contextSize: { min: Math.min(MIN_CONTEXT, contextSize), max: contextSize },
          sequences: 1,
        });
        break;
      } catch (error) {
        const layers = model.gpuLayers;
        await model.dispose();
        if (layers === 0 || !/VRAM/i.test(String(error))) throw error;
        gpuLayers = Math.floor(layers / 2);
      }
    }
    const session = new LlamaChatSession({
      contextSequence: context.getSequence(),
      autoDisposeSequence: true,
    });
    return { llama, model, context, session };
  }

  private async doChat(request: ChatRequest): Promise<ChatResponse> {
    const start = Date.now();
    const { llama, model, session } = await this.load();

    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const turns = request.messages.filter((m) => m.role !== 'system');
    const last = turns.at(-1);
    if (!last || last.role !== 'user') throw new Error('The last message must come from the user');

    const history: ChatHistoryItem[] = [];
    if (system) history.push({ type: 'system', text: system });
    for (const message of turns.slice(0, -1)) {
      history.push(
        message.role === 'user'
          ? { type: 'user', text: message.content }
          : { type: 'model', response: [message.content] },
      );
    }
    session.setChatHistory(history);

    const grammar = request.jsonSchema
      ? await this.grammarFor(llama, request.jsonSchema.schema)
      : undefined;
    const content = await session.prompt(last.content, {
      ...(grammar ? { grammar } : {}),
      maxTokens: request.maxTokens ?? 512,
      temperature: request.temperature ?? 0,
      ...(request.signal ? { signal: request.signal } : {}),
    });

    const promptText = request.messages.map((m) => m.content).join('\n');
    return {
      content,
      model: this.model,
      durationMs: Date.now() - start,
      usage: {
        promptTokens: model.tokenize(promptText).length,
        completionTokens: model.tokenize(content).length,
      },
    };
  }

  private grammarFor(llama: Llama, schema: Record<string, unknown>): Promise<LlamaGrammar> {
    const key = JSON.stringify(schema);
    let grammar = this.grammars.get(key);
    if (!grammar) {
      grammar = llama.createGrammarForJsonSchema(toGbnfJsonSchema(schema) as never);
      this.grammars.set(key, grammar);
      // The agent's schema follows the page: keep only the latest ones.
      const oldest = this.grammars.keys().next();
      if (this.grammars.size > MAX_GRAMMARS && !oldest.done) this.grammars.delete(oldest.value);
    }
    return grammar;
  }
}

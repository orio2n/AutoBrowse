/** A program that serves models through the OpenAI API, and where to learn to use it. */
export interface Engine {
  name: string;
  /** Its address when nothing is changed, to copy into the form. */
  address: string;
  installUrl: string;
  serveUrl: string;
}

export const ENGINES: readonly Engine[] = [
  {
    name: 'vLLM',
    address: 'localhost:8000',
    installUrl: 'https://docs.vllm.ai/en/latest/getting_started/installation/',
    serveUrl: 'https://docs.vllm.ai/en/latest/serving/online_serving/',
  },
  {
    name: 'llama.cpp',
    address: 'localhost:8080',
    installUrl: 'https://github.com/ggml-org/llama.cpp#quick-start',
    serveUrl: 'https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md',
  },
  {
    name: 'Ollama',
    address: 'localhost:11434',
    installUrl: 'https://ollama.com/download',
    serveUrl: 'https://docs.ollama.com/quickstart',
  },
  {
    name: 'LM Studio',
    address: 'localhost:1234',
    installUrl: 'https://lmstudio.ai/download',
    serveUrl: 'https://lmstudio.ai/docs/developer/core/server',
  },
  {
    name: 'SGLang',
    address: 'localhost:30000',
    installUrl: 'https://docs.sglang.io/docs/get-started/install',
    serveUrl: 'https://docs.sglang.io/docs/get-started/quickstart',
  },
  {
    name: 'LocalAI',
    address: 'localhost:8080',
    installUrl: 'https://localai.io/docs/start/install/',
    serveUrl: 'https://localai.io/docs/start/quickstart/',
  },
];

/** Logos of the sites, models and servers shown on cards. They ship with the app. */
export interface Logo {
  src: string;
  /** Background of the tile, a CSS value. */
  tile: string;
}

const FILES = import.meta.glob<string>('./logos/*.{svg,png}', {
  eager: true,
  query: '?url',
  import: 'default',
});

/** White logos sit on the brand's colour; the others keep their colours on white. */
const WHITE = '#ffffff';

const TILES = {
  // sites
  instagram: 'linear-gradient(45deg, #f9ce34, #ee2a7b 50%, #6228d7)',
  facebook: '#0866ff',
  x: '#000000',
  linkedin: '#0a66c2',
  tiktok: '#000000',
  reddit: '#ff4500',
  pinterest: '#bd081c',
  discord: '#5865f2',
  github: '#24292f',
  netflix: '#e50914',
  // models, and the companies that make or serve them
  qwen: '#615ced',
  meta: WHITE,
  microsoft: WHITE,
  liquid: '#111111',
  gemma: WHITE,
  gemini: WHITE,
  mistral: WHITE,
  deepseek: WHITE,
  openai: '#111111',
  nvidia: WHITE,
  ibm: '#0f62fe',
  huggingface: WHITE,
  zhipu: WHITE,
  claude: WHITE,
  anthropic: '#191919',
  cohere: WHITE,
  internlm: WHITE,
  kimi: WHITE,
  minimax: WHITE,
  xai: '#000000',
  groq: '#f55036',
  openrouter: '#6566f1',
  // servers
  ollama: '#111111',
  lmstudio: '#4338ca',
  vllm: WHITE,
  llamacpp: '#1b1f20',
  sglang: WHITE,
  localai: '#005b69',
} satisfies Record<string, string>;

export type LogoId = keyof typeof TILES;
export const LOGO_IDS = Object.keys(TILES) as LogoId[];

export function logo(id: LogoId): Logo | undefined {
  const src = FILES[`./logos/${id}.svg`] ?? FILES[`./logos/${id}.png`];
  return src ? { src, tile: TILES[id] } : undefined;
}

/** How each family is written in model, repository, provider and server names. */
const NAMES: [LogoId, RegExp][] = [
  ['qwen', /\bqw(en|q)/],
  ['meta', /\b(meta\b|(code)?llama(?!\.?cpp|[-_ ]server|file))/],
  ['microsoft', /\b(phi[-_ ]?\d|microsoft)/],
  ['liquid', /\b(lfm|liquid)/],
  ['gemma', /\bgemma/],
  ['gemini', /\bgemini/],
  ['mistral', /\b(mis|mix|minis|magis|devs|codes)tral/],
  ['deepseek', /\bdeepseek/],
  ['openai', /\b(openai|gpt[-_ ]?(oss|\d)|chatgpt)/],
  ['nvidia', /\b(nvidia|nemotron)/],
  ['ibm', /\b(ibm|granite)/],
  ['huggingface', /\b(smol(lm|vlm)|hugging ?face)/],
  ['zhipu', /\b(chat)?glm|\bzai\b/],
  ['claude', /\bclaude/],
  ['anthropic', /\banthropic/],
  ['cohere', /\b(cohere|command[-_ ]?[ar]\b|aya\b)/],
  ['internlm', /\bintern(lm|vl)/],
  ['kimi', /\b(kimi|moonshot)/],
  ['minimax', /\bminimax/],
  ['xai', /\b(grok|xai\b)/],
  ['groq', /\bgroq/],
  ['openrouter', /\bopenrouter/],
  ['ollama', /\bollama/],
  ['lmstudio', /\blm[-_ ]?studio/],
  ['vllm', /\bvllm/],
  ['llamacpp', /\bllama([-. ]?cpp|[- ]server)/],
  ['sglang', /\bsglang/],
  ['localai', /\blocal ?ai\b/],
];

/**
 * The family a name belongs to: "bartowski/Qwen2.5-7B" → qwen. A name with several
 * ("DeepSeek-R1-Distill-Qwen") belongs to the first one written.
 */
export function brandOf(name: string): LogoId | undefined {
  const text = name.toLowerCase().replaceAll('_', '-');
  let best: { id: LogoId; at: number } | undefined;
  for (const [id, pattern] of NAMES) {
    const at = text.search(pattern);
    if (at >= 0 && (!best || at < best.at)) best = { id, at };
  }
  return best?.id;
}

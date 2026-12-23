/**
 * Run the bench:
 *   npm run bench -- [--level L1,L2] [--task id,id] [--headed]                  reference solutions
 *   npm run bench -- --agent llm --model qwen3-4b-instruct-2507           built-in runtime
 *   npm run bench -- --agent llm --model path/to/model.gguf
 *   npm run bench -- --agent llm --provider ollama --model qwen2.5:7b      local server
 *   npm run bench -- --agent llm --model <gguf> --dexter                  with the Dexter mouse model
 *   npm run bench -- --agent llm --model <gguf> --cookies leave           banners left to the model
 *   npm run bench -- --agent llm --model <gguf> --repeat 5                 success rate over 5 runs
 *   npm run bench -- --agent llm --model <gguf> --plan                     plan first, then step by step
 *   npm run bench -- --agent llm --model <gguf> --live-plan                plan written while it runs
 * Tasks that need a mouse model (L3 widgets) run only with --dexter, or with the scripted agent.
 * Results are printed and saved to bench/results/ (git-ignored).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { Hands } from '@autobrowse/agent';
import { PROVIDER_PRESETS, OpenAICompatibleProvider } from '@autobrowse/inference';
import { createLlmAgent } from './agents/llm';
import { scriptedAgent } from './agents/scripted';
import { launchChrome } from './chrome';
import { runTasks, summarize } from './runner';
import { TASKS } from './tasks';
import type { BenchAgent } from './types';

const { values } = parseArgs({
  options: {
    agent: { type: 'string', default: 'scripted' },
    provider: { type: 'string', default: 'built-in' },
    model: { type: 'string' },
    level: { type: 'string' },
    task: { type: 'string' },
    headed: { type: 'boolean', default: false },
    dexter: { type: 'boolean', default: false },
    cookies: { type: 'string', default: 'refuse' },
    repeat: { type: 'string', default: '1' },
    plan: { type: 'boolean', default: false },
    'live-plan': { type: 'boolean', default: false },
    temperature: { type: 'string' },
  },
});

/** Start the Dexter server from the development data folder (see apps/desktop paths). */
async function startDexter(): Promise<{ hands: Hands; stop: () => Promise<void> }> {
  const { DexterHands, DexterServerProcess } = await import('@autobrowse/inference/dexter');
  const data = resolve(dirname(fileURLToPath(import.meta.url)), '../../.dev-data');
  const server = new DexterServerProcess({
    serverDir: join(data, 'runtimes', 'dexter'),
    modelDir: join(data, 'models', 'Dexter-1-0.8B'),
    workDir: join(data, 'runtimes', 'dexter-work'),
  });
  console.log('Starting the Dexter server…');
  const hands = new DexterHands(await server.start());
  await hands.connect();
  return {
    hands,
    stop: async () => {
      hands.close();
      await server.stop();
    },
  };
}

const repeat = Math.max(1, Math.min(50, Number(values.repeat) || 1));
// At temperature 0 every run of a task is the same sample: repeated runs sample a little, so the
// success rate means something. An explicit --temperature wins.
const temperature =
  values.temperature !== undefined ? Number(values.temperature) : repeat > 1 ? 0.4 : 0;
const dexter = values.dexter ? await startDexter() : null;

async function createAgent(): Promise<BenchAgent> {
  if (values.agent === 'scripted') return scriptedAgent;
  const cookieBanners = values.cookies === 'leave' ? 'leave' : 'refuse';
  const agentOptions = {
    cookieBanners,
    plan: values.plan,
    live: values['live-plan'],
    ...(temperature ? { temperature } : {}),
  } as const;
  if (values.agent !== 'llm') throw new Error(`Unknown agent "${values.agent}" (scripted or llm)`);
  if (!values.model) throw new Error('--agent llm needs --model');
  if (values.provider === 'built-in') {
    const { LlamaCppProvider } = await import('@autobrowse/inference/llama-cpp');
    const { resolveModelPath } = await import('./models');
    const modelPath = resolveModelPath(values.model);
    const provider = new LlamaCppProvider({ modelPath });
    console.log(`Loading ${modelPath}…`);
    await provider.load();
    console.log(`Model loaded on ${(await provider.backend()) || 'CPU'}`);
    return createLlmAgent(provider, dexter?.hands, agentOptions);
  }
  const preset = PROVIDER_PRESETS.find((p) => p.id === values.provider);
  if (!preset) {
    throw new Error(
      `Unknown provider "${values.provider}". Use built-in or ${PROVIDER_PRESETS.map((p) => p.id).join(', ')}`,
    );
  }
  return createLlmAgent(
    new OpenAICompatibleProvider({ ...preset, model: values.model }),
    dexter?.hands,
    agentOptions,
  );
}

let agent: BenchAgent;
try {
  agent = await createAgent();
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}

const withHands = values.agent === 'scripted' || dexter !== null;
const tasks = TASKS.filter(
  (t) =>
    (!values.level || values.level.split(',').includes(t.level)) &&
    (!values.task || values.task.split(',').includes(t.id)) &&
    (withHands || !t.needsHands),
);
if (tasks.length === 0) {
  console.error('No task matches these filters.');
  process.exit(2);
}

const browser = await launchChrome({ headless: !values.headed, localOnly: true });
if (!browser) {
  console.error('Chrome was not found. Install Google Chrome to run the bench.');
  process.exit(2);
}

console.log(
  `Running ${tasks.length} task(s) with the ${agent.name} agent` +
    (repeat > 1 ? `, ${repeat} times at temperature ${temperature}` : '') +
    '\n',
);
const results = [];
for (let round = 1; round <= repeat; round++) {
  if (repeat > 1) console.log(`── run ${round}/${repeat}`);
  results.push(
    ...(await runTasks(browser, tasks, agent, {
      onResult: (r) =>
        console.log(
          `${r.success ? '✓' : '✗'} ${r.level} ${r.taskId.padEnd(34)} ${String(r.steps).padStart(2)} steps ` +
            `${(r.durationMs / 1000).toFixed(1).padStart(5)}s${r.reason ? `  ${r.reason}` : ''}`,
        ),
    })),
  );
}
await browser.close();
await dexter?.stop();

console.log('');
if (repeat > 1) {
  for (const task of tasks) {
    const runs = results.filter((r) => r.taskId === task.id);
    const passed = runs.filter((r) => r.success).length;
    console.log(`${task.level} ${task.id.padEnd(34)} ${passed}/${runs.length}`);
  }
  console.log('');
}
for (const { level, passed, total } of summarize(results)) {
  console.log(`${level}: ${passed}/${total} (${Math.round((passed / total) * 100)} %)`);
}

const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../results');
mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${agent.name}.json`);
writeFileSync(
  file,
  JSON.stringify({ agent: agent.name, model: agent.model, repeat, temperature, results }, null, 2),
);
console.log(`\nSaved ${file}`);
process.exit(results.every((r) => r.success) ? 0 : 1);

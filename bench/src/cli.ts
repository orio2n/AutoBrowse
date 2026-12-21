/**
 * Run the bench: npm run bench -- [--agent scripted] [--level L1] [--task id] [--headed]
 * Results are printed and saved to bench/results/ (git-ignored).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scriptedAgent } from './agents/scripted';
import { launchChrome } from './chrome';
import { runTasks, summarize } from './runner';
import { TASKS } from './tasks';
import type { BenchAgent } from './types';

const AGENTS: Record<string, BenchAgent> = { scripted: scriptedAgent };

const { values } = parseArgs({
  options: {
    agent: { type: 'string', default: 'scripted' },
    level: { type: 'string' },
    task: { type: 'string' },
    headed: { type: 'boolean', default: false },
  },
});

const agent = AGENTS[values.agent ?? 'scripted'];
if (!agent) {
  console.error(`Unknown agent "${values.agent}". Available: ${Object.keys(AGENTS).join(', ')}`);
  process.exit(2);
}

const tasks = TASKS.filter(
  (t) => (!values.level || t.level === values.level) && (!values.task || t.id === values.task),
);
if (tasks.length === 0) {
  console.error('No task matches these filters.');
  process.exit(2);
}

const browser = await launchChrome({ headless: !values.headed });
if (!browser) {
  console.error('Chrome was not found. Install Google Chrome to run the bench.');
  process.exit(2);
}

console.log(`Running ${tasks.length} task(s) with the ${agent.name} agent\n`);
const results = await runTasks(browser, tasks, agent, {
  onResult: (r) =>
    console.log(
      `${r.success ? '✓' : '✗'} ${r.level} ${r.taskId.padEnd(34)} ${String(r.steps).padStart(2)} steps ` +
        `${(r.durationMs / 1000).toFixed(1).padStart(5)}s${r.reason ? `  ${r.reason}` : ''}`,
    ),
});
await browser.close();

console.log('');
for (const { level, passed, total } of summarize(results)) {
  console.log(`${level}: ${passed}/${total} (${Math.round((passed / total) * 100)} %)`);
}

const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../results');
mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${agent.name}.json`);
writeFileSync(file, JSON.stringify({ agent: agent.name, model: agent.model, results }, null, 2));
console.log(`\nSaved ${file}`);
process.exit(results.every((r) => r.success) ? 0 : 1);

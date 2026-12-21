/**
 * Spike B (ADR-004): how big are page snapshots on real sites? Opens each URL in a headless Chrome,
 * builds the snapshot without a size cap and reports its size.
 *
 * npm run measure-snapshots -w @autobrowse/bench [-- url1 url2 ...]
 * Read-only: it only loads the pages, it never clicks or types.
 */
import { CdpDriver } from '@autobrowse/browser';
import { errorMessage } from '@autobrowse/shared';
import { launchChrome, playwrightTransport } from './chrome';

const DEFAULT_URLS = [
  'https://en.wikipedia.org/wiki/Web_browser',
  'https://news.ycombinator.com/',
  'https://github.com/microsoft/playwright',
  'https://developer.mozilla.org/en-US/docs/Web/HTML',
  'https://www.bbc.com/news',
  'https://stackoverflow.com/questions',
  'https://www.python.org/',
  'https://www.gov.uk/',
  'https://www.lemonde.fr/',
  'https://www.ikea.com/us/en/',
];

const urls = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_URLS;
const browser = await launchChrome();
if (!browser) {
  console.error('Chrome was not found.');
  process.exit(2);
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const rows: { url: string; tokens: number; elements: number; lines: number }[] = [];
console.log('tokens  elements  lines  url');
for (const url of urls) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const driver = new CdpDriver(playwrightTransport(await context.newCDPSession(page)), {
    snapshot: { maxChars: Number.POSITIVE_INFINITY },
    loadTimeoutMs: 20_000,
  });
  try {
    await driver.navigate(url);
    const snapshot = await driver.snapshot();
    const row = {
      url,
      tokens: snapshot.tokens,
      elements: snapshot.elements.size,
      lines: snapshot.text.split('\n').length,
    };
    rows.push(row);
    console.log(
      `${String(row.tokens).padStart(6)}  ${String(row.elements).padStart(8)}  ${String(row.lines).padStart(5)}  ${url}`,
    );
  } catch (error) {
    console.log(`  error  ${url}  ${errorMessage(error)}`);
  } finally {
    await context.close();
  }
}
await browser.close();

if (rows.length > 0) {
  const over = rows.filter((r) => r.tokens > 3000).length;
  console.log(
    `\nmedian ${median(rows.map((r) => r.tokens))} tokens, ${median(rows.map((r) => r.elements))} elements; ` +
      `${over}/${rows.length} pages over 3k tokens`,
  );
}

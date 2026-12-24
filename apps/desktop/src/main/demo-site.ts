import { createServer } from 'node:http';
import { errorMessage } from '@autobrowse/shared';
import { DEMO_PORT } from '../shared/demo';
import page from './demo-page.html?raw';

/** The page works by itself: it loads nothing, and its form is sent nowhere. */
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  // An update of the app shows its new page at once.
  'cache-control': 'no-store',
};

/**
 * Serve the demo page to this PC only, over HTTP like any site: automations go through the same
 * code and the same gates there as on the web. Returns how to stop.
 */
export function serveDemoSite(): () => void {
  const server = createServer((req, res) => {
    if (req.url?.split('?')[0] === '/') res.writeHead(200, HEADERS).end(page);
    else res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  });
  server.on('error', (error) => {
    // Another AutoBrowse, such as a development build, already serves the same page.
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.warn(`[demo] port ${DEMO_PORT} is already in use`);
    } else console.warn(`[demo] ${errorMessage(error)}`);
  });
  server.listen(DEMO_PORT, '127.0.0.1');
  return () => {
    server.close();
    server.closeAllConnections();
  };
}

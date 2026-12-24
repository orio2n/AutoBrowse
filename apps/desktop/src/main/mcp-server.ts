import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  createMcpHandler,
  localhostAllowedHostnames,
  validateHostHeader,
  type McpHttpHandler,
  type McpServer,
} from '@modelcontextprotocol/server';
import { errorMessage } from '@autobrowse/shared';
import type { McpSetup, McpView } from '../shared/ipc';
import type { EncryptedStore } from './vault';

/** Fixed, because the other app keeps the address in its settings. */
const DEFAULT_PORT = 47821;
const TOKEN = 'token';

/**
 * The MCP server (ADR-021): other apps of this PC, such as Claude Code, start runs and read their
 * results over HTTP. It listens on this PC only, while the user has it on, and answers only
 * requests that carry its key. What it offers is in `mcp-tools.ts`.
 */
export class McpService {
  private server: Server | null = null;
  private error: string | undefined;
  private lastCallAt: string | undefined;
  private readonly handler: McpHttpHandler;
  private readonly port = Number(process.env.AUTOBROWSE_MCP_PORT) || DEFAULT_PORT;
  private readonly listeners = new Set<(state: McpView) => void>();
  /** Starts and stops, one after the other. */
  private work: Promise<void> = Promise.resolve();

  constructor(
    private readonly tokens: Pick<EncryptedStore, 'get' | 'set'>,
    build: () => McpServer,
  ) {
    this.handler = createMcpHandler(build, {
      onerror: (error) => console.warn(`[mcp] ${error.message}`),
    });
  }

  state(): McpView {
    return {
      running: this.server !== null,
      url: `http://127.0.0.1:${this.port}/mcp`,
      ...(this.error ? { error: this.error } : {}),
      ...(this.lastCallAt ? { lastCallAt: this.lastCallAt } : {}),
    };
  }

  onChange(listener: (state: McpView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setEnabled(enabled: boolean): Promise<void> {
    this.work = this.work.then(async () => {
      if (enabled === (this.server !== null)) return;
      this.error = undefined;
      if (enabled) await this.start().catch((error) => (this.error = this.explain(error)));
      else await this.stop();
      this.changed();
    });
    return this.work;
  }

  /** What the user pastes in the other app. It holds the key. */
  setup(kind: McpSetup): string {
    const { url } = this.state();
    const authorization = `Bearer ${this.token()}`;
    if (kind === 'command') {
      return `claude mcp add --transport http --scope user autobrowse ${url} --header "Authorization: ${authorization}"`;
    }
    const server = { type: 'http', url, headers: { Authorization: authorization } };
    return `${JSON.stringify({ mcpServers: { autobrowse: server } }, null, 2)}\n`;
  }

  /** Each request is checked against the current key, so the old one stops working at once. */
  renewToken(): void {
    this.tokens.set(TOKEN, randomBytes(32).toString('hex'));
    this.lastCallAt = undefined;
    this.changed();
  }

  private token(): string {
    if (!this.tokens.get(TOKEN)) this.tokens.set(TOKEN, randomBytes(32).toString('hex'));
    return this.tokens.get(TOKEN)!;
  }

  private async start(): Promise<void> {
    // Fails here rather than on the first request when this system cannot keep the key.
    this.token();
    const server = createServer((req, res) => {
      this.serve(req, res).catch((error: unknown) => {
        console.warn(`[mcp] ${errorMessage(error)}`);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, '127.0.0.1', resolve);
    });
    this.server = server;
  }

  private async stop(): Promise<void> {
    const { server } = this;
    this.server = null;
    this.lastCallAt = undefined;
    await new Promise<void>((resolve) => {
      if (!server) return resolve();
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private explain(error: unknown): string {
    return (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Port ${this.port} is used by another program, maybe another AutoBrowse. Close it, or set AUTOBROWSE_MCP_PORT to another port.`
      : errorMessage(error);
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const refuse = (status: number, message: string) => {
      res.writeHead(status, {
        'content-type': 'text/plain',
        ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {}),
      });
      res.end(message);
    };
    // Web pages must not reach it, even through a name that points to this PC. Programs, unlike
    // pages, send no Origin.
    if (!validateHostHeader(req.headers.host, localhostAllowedHostnames()).ok) {
      return refuse(403, 'Refused: use 127.0.0.1 or localhost');
    }
    if (req.headers.origin) return refuse(403, 'Refused: not for web pages');
    const url = new URL(req.url ?? '/', this.state().url);
    if (url.pathname !== '/mcp') return refuse(404, 'Not found');
    if (!this.knows(req.headers.authorization)) {
      return refuse(401, 'Wrong or missing key: copy the setup again from AutoBrowse, Connectors');
    }
    this.lastCallAt = new Date().toISOString();
    this.changed();

    const aborted = new AbortController();
    res.once('close', () => aborted.abort());
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const response = await this.handler.fetch(
      new Request(url, {
        method: req.method ?? 'GET',
        headers,
        signal: aborted.signal,
        ...(hasBody ? { body: Readable.toWeb(req) as unknown as BodyInit, duplex: 'half' } : {}),
      } as RequestInit),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (!response.body) {
      res.end();
      return;
    }
    // The other app may leave before the end: nothing to report.
    await pipeline(Readable.fromWeb(response.body as unknown as NodeReadableStream), res).catch(
      () => undefined,
    );
  }

  private knows(authorization: string | undefined): boolean {
    const given = Buffer.from(authorization ?? '');
    const expected = Buffer.from(`Bearer ${this.token()}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private changed(): void {
    for (const listener of this.listeners) listener(this.state());
  }
}

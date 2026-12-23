import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider } from './openai-compatible';
import { normalizeServerUrl } from './presets';

/** A fake OpenAI-compatible server whose behaviour each test can change. */
let server: Server;
let baseUrl = '';
let received: Record<string, unknown>[] = [];
let acceptedFormats = new Set(['json_schema', 'json_object', 'none']);
/** Parameters the fake server refuses, like some cloud providers do. */
let refused = new Set<string>();

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'qwen-7b' }, { id: 'gemma-4b' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      received.push(body);
      const reject = (message: string) => {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message } }));
      };
      if (refused.has('temperature') && 'temperature' in body) {
        reject("Unsupported value: 'temperature' does not support 0 with this model.");
        return;
      }
      if (refused.has('max_tokens') && 'max_tokens' in body) {
        reject("Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.");
        return;
      }
      const schemaFormat = body.response_format as { json_schema?: { strict?: boolean } };
      if (
        refused.has('loose-schema') &&
        schemaFormat?.json_schema &&
        !schemaFormat.json_schema.strict
      ) {
        reject('response_format: only json_schema with strict: true is supported');
        return;
      }
      const format = (body.response_format as { type?: string } | undefined)?.type ?? 'none';
      if (!acceptedFormats.has(format)) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({ error: { message: `response_format ${format} is not supported` } }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 3 },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  received = [];
  acceptedFormats = new Set(['json_schema', 'json_object', 'none']);
  refused = new Set();
});

const schema = { name: 'decision', schema: { type: 'object' } };

describe('OpenAICompatibleProvider', () => {
  it('sends a deterministic chat request and reads content and usage', async () => {
    const provider = new OpenAICompatibleProvider({ baseUrl, model: 'qwen-7b', label: 'Test' });
    const response = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(response.content).toBe('{"ok":true}');
    expect(response.usage).toEqual({ promptTokens: 12, completionTokens: 3 });
    expect(received[0]).toMatchObject({ model: 'qwen-7b', temperature: 0, stream: false });
    expect(received[0]).not.toHaveProperty('response_format');
  });

  it('asks for json_schema output when a schema is given', async () => {
    const provider = new OpenAICompatibleProvider({ baseUrl, model: 'm' });
    await provider.chat({ messages: [{ role: 'user', content: 'hi' }], jsonSchema: schema });
    expect(received[0]?.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'decision', schema: { type: 'object' } },
    });
  });

  it('falls back to weaker structured modes and remembers what worked', async () => {
    acceptedFormats = new Set(['none']);
    const provider = new OpenAICompatibleProvider({ baseUrl, model: 'm' });
    await provider.chat({ messages: [{ role: 'user', content: 'a' }], jsonSchema: schema });
    expect(received.map((b) => (b.response_format as { type: string } | undefined)?.type)).toEqual([
      'json_schema',
      'json_object',
      undefined,
    ]);
    received = [];
    await provider.chat({ messages: [{ role: 'user', content: 'b' }], jsonSchema: schema });
    expect(received).toHaveLength(1);
    expect(received[0]).not.toHaveProperty('response_format');
  });
});

describe('normalizeServerUrl', () => {
  it('completes what people type or copy from a log', () => {
    for (const [typed, expected] of [
      ['localhost:8000', 'http://localhost:8000/v1'],
      ['http://localhost:8000/', 'http://localhost:8000/v1'],
      ['http://0.0.0.0:5000', 'http://localhost:5000/v1'],
      ['192.168.1.20:8080/v1/', 'http://192.168.1.20:8080/v1'],
      ['http://localhost:8000/v1/chat/completions', 'http://localhost:8000/v1'],
      ['https://host.example/api/openai', 'https://host.example/api/openai'],
    ]) {
      expect(normalizeServerUrl(typed!), typed).toBe(expected);
    }
  });
});

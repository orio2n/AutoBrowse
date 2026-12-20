import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider, ProviderError } from './openai-compatible';
import { detectLocalServers } from './presets';

/** A fake OpenAI-compatible server whose behaviour each test can change. */
let server: Server;
let baseUrl = '';
let received: Record<string, unknown>[] = [];
let acceptedFormats = new Set(['json_schema', 'json_object', 'none']);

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

  it('lists models', async () => {
    const provider = new OpenAICompatibleProvider({ baseUrl, model: '' });
    expect(await provider.listModels()).toEqual([{ id: 'qwen-7b' }, { id: 'gemma-4b' }]);
  });

  it('explains when the server is not running', async () => {
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'http://127.0.0.1:9/v1',
      model: 'm',
      label: 'Ollama',
      timeoutMs: 2000,
    });
    const error = await provider
      .chat({ messages: [{ role: 'user', content: 'hi' }] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as Error).message).toMatch(/Cannot reach Ollama .* Is it running\?/);
  });
});

describe('detectLocalServers', () => {
  it('returns only the servers that answer, with their models', async () => {
    const found = await detectLocalServers({
      presets: [
        { id: 'fake', label: 'Fake', baseUrl },
        { id: 'down', label: 'Down', baseUrl: 'http://127.0.0.1:9/v1' },
      ],
    });
    expect(found).toEqual([
      { id: 'fake', label: 'Fake', baseUrl, models: [{ id: 'qwen-7b' }, { id: 'gemma-4b' }] },
    ]);
  });
});

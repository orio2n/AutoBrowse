import { describe, expect, it } from 'vitest';
import { chatJson, parseJsonLoose, type Validation } from './json';
import type { ChatRequest, ChatResponse, LlmProvider } from './types';

describe('parseJsonLoose', () => {
  it('parses plain, fenced and surrounded JSON', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonLoose('Sure! {"a":{"b":"}"}} Hope it helps')).toEqual({ a: { b: '}' } });
  });

  it('explains what is wrong', () => {
    expect(() => parseJsonLoose('no json here')).toThrow(/no JSON object/);
    expect(() => parseJsonLoose('{"a": 1')).toThrow(/incomplete/);
  });
});

function scriptedProvider(answers: string[]): LlmProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    id: 'fake',
    label: 'Fake',
    model: 'fake',
    requests,
    async chat(request): Promise<ChatResponse> {
      requests.push(request);
      return { content: answers.shift() ?? '', durationMs: 1, model: 'fake' };
    },
    async listModels() {
      return [];
    },
  };
}

const isPoint = (value: unknown): Validation<{ x: number }> =>
  typeof value === 'object' && value !== null && typeof (value as { x: unknown }).x === 'number'
    ? { ok: true, value: value as { x: number } }
    : { ok: false, error: 'x must be a number' };

describe('chatJson', () => {
  it('returns the first valid answer', async () => {
    const provider = scriptedProvider(['{"x": 1}']);
    const result = await chatJson(
      provider,
      { messages: [{ role: 'user', content: 'go' }] },
      isPoint,
    );
    expect(result.value).toEqual({ x: 1 });
    expect(provider.requests).toHaveLength(1);
  });

  it('asks once for a repair, quoting the validation error', async () => {
    const provider = scriptedProvider(['{"x": "one"}', '{"x": 1}']);
    const result = await chatJson(
      provider,
      { messages: [{ role: 'user', content: 'go' }] },
      isPoint,
    );
    expect(result.value).toEqual({ x: 1 });
    expect(result.responses).toHaveLength(2);
    expect(provider.requests[1]?.messages.at(-1)?.content).toContain('x must be a number');
  });

  it('gives up after the repair attempt', async () => {
    const provider = scriptedProvider(['nope', 'still nope']);
    await expect(
      chatJson(provider, { messages: [{ role: 'user', content: 'go' }] }, isPoint),
    ).rejects.toThrow(/did not produce valid JSON/);
  });
});

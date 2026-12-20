import { errorMessage } from '@autobrowse/shared';
import type { ChatRequest, ChatResponse, LlmProvider } from './types';

/**
 * Find the first JSON object in a model's answer. Small models wrap JSON in code fences or add a
 * sentence around it even when asked not to, so be forgiving about everything but the JSON itself.
 */
export function parseJsonLoose(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    // Fall through to brace matching.
  }
  const start = candidate.indexOf('{');
  if (start === -1) throw new Error('The answer contains no JSON object');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
    }
  }
  throw new Error('The JSON object in the answer is incomplete');
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export interface JsonChatResult<T> {
  value: T;
  responses: ChatResponse[];
}

/**
 * Ask for JSON, validate it, and on failure give the model one chance to repair its answer with
 * the validation error. Two attempts is the sweet spot for small models: a third rarely helps.
 */
export async function chatJson<T>(
  provider: LlmProvider,
  request: ChatRequest,
  validate: (value: unknown) => Validation<T>,
): Promise<JsonChatResult<T>> {
  const responses: ChatResponse[] = [];
  let messages = request.messages;
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await provider.chat({ ...request, messages });
    responses.push(response);
    let checked: Validation<T>;
    try {
      checked = validate(parseJsonLoose(response.content));
    } catch (error) {
      checked = { ok: false, error: errorMessage(error) };
    }
    if (checked.ok) return { value: checked.value, responses };
    lastError = checked.error;
    messages = [
      ...request.messages,
      { role: 'assistant', content: response.content },
      {
        role: 'user',
        content: `Your answer was not valid: ${checked.error}\nReply again with only the corrected JSON object.`,
      },
    ];
  }
  throw new Error(`The model did not produce valid JSON: ${lastError}`);
}

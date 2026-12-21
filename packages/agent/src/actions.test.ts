import { describe, expect, it } from 'vitest';
import { action, decision, decisionJsonSchema, describeAction, isBrowserAction } from './actions';

describe('action schema', () => {
  it('accepts every action type with its arguments', () => {
    const samples = [
      { type: 'navigate', url: 'https://example.com' },
      { type: 'click', ref: 3 },
      { type: 'type', ref: 7, text: 'hello', submit: true },
      { type: 'select', ref: 2, value: 'France' },
      { type: 'press', key: 'Enter' },
      { type: 'scroll', direction: 'down' },
      { type: 'wait', text: 'Results', seconds: 5 },
      { type: 'extract', instruction: 'the price' },
      { type: 'ask_user', question: 'Which account?' },
      { type: 'done', result: 'ok' },
      { type: 'fail', reason: 'blocked' },
    ];
    for (const sample of samples) expect(action.safeParse(sample).success, sample.type).toBe(true);
  });

  it('rejects unknown types, missing refs and keys outside the list', () => {
    expect(action.safeParse({ type: 'hover', ref: 1 }).success).toBe(false);
    expect(action.safeParse({ type: 'click' }).success).toBe(false);
    expect(action.safeParse({ type: 'click', ref: -1 }).success).toBe(false);
    expect(action.safeParse({ type: 'press', key: 'F5' }).success).toBe(false);
  });

  it('parses a full decision', () => {
    const parsed = decision.parse({
      progress: 'Nothing yet.',
      thought: 'Search box is [7].',
      action: { type: 'click', ref: 7 },
    });
    expect(parsed.action).toEqual({ type: 'click', ref: 7 });
  });

  it('exports a JSON schema that lists every action type', () => {
    const json = JSON.stringify(decisionJsonSchema());
    for (const type of ['navigate', 'click', 'type', 'ask_user', 'done', 'fail']) {
      expect(json).toContain(`"${type}"`);
    }
  });

  it('separates browser actions from control actions', () => {
    expect(isBrowserAction({ type: 'click', ref: 1 })).toBe(true);
    expect(isBrowserAction({ type: 'done', result: 'x' })).toBe(false);
  });

  it('describes actions in plain words', () => {
    expect(describeAction({ type: 'type', ref: 7, text: 'cats', submit: true })).toBe(
      'Type "cats" into [7] and press Enter',
    );
  });
});

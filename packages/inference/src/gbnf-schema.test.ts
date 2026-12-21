import { describe, expect, it } from 'vitest';
import { toGbnfJsonSchema } from './gbnf-schema';

describe('toGbnfJsonSchema', () => {
  it('keeps the supported subset and rewrites the rest', () => {
    const input = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        thought: { type: 'string', maxLength: 300, description: 'why' },
        action: {
          anyOf: [
            {
              type: 'object',
              properties: {
                type: { type: 'string', const: 'click' },
                ref: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
              },
              required: ['type', 'ref'],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ['thought', 'action'],
    };
    expect(toGbnfJsonSchema(input)).toEqual({
      type: 'object',
      properties: {
        thought: { type: 'string', maxLength: 300, description: 'why' },
        action: {
          oneOf: [
            {
              type: 'object',
              properties: { type: { const: 'click' }, ref: { type: 'integer' } },
              required: ['type', 'ref'],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ['thought', 'action'],
    });
  });

  it('does not treat a property named like a keyword as a keyword', () => {
    const input = { type: 'object', properties: { minimum: { type: 'number' } } };
    expect(toGbnfJsonSchema(input)).toEqual(input);
  });
});

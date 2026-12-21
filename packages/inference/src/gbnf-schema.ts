/**
 * node-llama-cpp turns a JSON schema into a GBNF grammar, so the model can only produce valid
 * output (ADR-005). It supports a subset of JSON Schema: this keeps that subset and rewrites the
 * rest (`anyOf` becomes `oneOf`, a typed `const` becomes a bare `const`, numeric bounds are dropped
 * and left to validation).
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const KEEP = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'prefixItems',
  'minItems',
  'maxItems',
  'oneOf',
  'const',
  'enum',
  'description',
  'minLength',
  'maxLength',
  '$defs',
  '$ref',
]);

export function toGbnfJsonSchema(schema: unknown): Record<string, unknown> {
  return convert(schema as Json) as Record<string, unknown>;
}

function convert(node: Json): Json {
  if (Array.isArray(node)) return node.map(convert);
  if (node === null || typeof node !== 'object') return node;

  if ('const' in node) {
    const out: Record<string, Json> = { const: node.const as Json };
    if (typeof node.description === 'string') out.description = node.description;
    return out;
  }

  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'anyOf') {
      out.oneOf = convert(value);
    } else if (key === 'properties' || key === '$defs') {
      out[key] = Object.fromEntries(
        Object.entries(value as Record<string, Json>).map(([k, v]) => [k, convert(v)]),
      );
    } else if (KEEP.has(key)) {
      out[key] = convert(value);
    }
  }
  return out;
}

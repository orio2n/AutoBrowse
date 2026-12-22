import { isUrlAllowed } from './gates';

/**
 * Secrets (M5 secrets vault): passwords and other values the user stores once and names in a goal
 * as `{{secret:name}}`. The model only ever sees the placeholder. The value is filled in when a
 * `type` action runs, only on the secret's site, and any page text that shows it is masked
 * before it reaches a prompt, the step log or the session history.
 */

export interface AgentSecret {
  /** Letters, digits, dot, dash, underscore: what goes between `{{secret:` and `}}`. */
  name: string;
  /** The site it may be typed on (subdomains included). Empty: ask the user each time. */
  site?: string;
  value: string;
}

const PLACEHOLDER = /\{\{\s*secret:([A-Za-z0-9][\w.-]*)\s*\}\}/g;

/** Values shorter than this are not masked in page text: they would match everywhere. */
const MIN_MASKED_LENGTH = 4;

export function isValidSecretName(name: string): boolean {
  return /^[A-Za-z0-9][\w.-]{0,39}$/.test(name);
}

export function placeholder(name: string): string {
  return `{{secret:${name}}}`;
}

/** The secret names a text refers to, in order, without repeats. */
export function secretNames(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** Replace every stored secret value in `text` with its placeholder. */
export function maskSecrets(text: string, secrets: readonly AgentSecret[]): string {
  let masked = text;
  // Longest first, so a value that contains another is masked whole.
  for (const secret of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (secret.value.length < MIN_MASKED_LENGTH) continue;
    masked = masked.split(secret.value).join(placeholder(secret.name));
  }
  return masked;
}

/** `maskSecrets` on every string inside a value (events, results). */
export function maskDeep<T>(value: T, secrets: readonly AgentSecret[]): T {
  if (secrets.length === 0) return value;
  if (typeof value === 'string') return maskSecrets(value, secrets) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => maskDeep(v, secrets)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, maskDeep(v, secrets)]),
    ) as T;
  }
  return value;
}

export type SecretFill =
  | { ok: true; text: string; used: AgentSecret[]; unrestricted: AgentSecret[] }
  | { ok: false; message: string };

/**
 * Fill the placeholders of a text to type on `url`. Only `offered` secrets can be used: the ones
 * the goal names. Fails, with a message for the model, on an unknown name or the wrong site.
 * `unrestricted` lists the secrets without a site, which the user must allow first.
 */
export function fillSecrets(
  text: string,
  offered: readonly AgentSecret[],
  url: string,
): SecretFill {
  const names = secretNames(text);
  const used: AgentSecret[] = [];
  for (const name of names) {
    const secret = offered.find((s) => s.name === name);
    if (!secret) {
      const available = offered.map((s) => placeholder(s.name)).join(', ') || 'none';
      return {
        ok: false,
        message: `There is no secret named "${name}" for this goal. Secrets you can type: ${available}.`,
      };
    }
    if (secret.site && !isUrlAllowed(url, [secret.site])) {
      let host = url;
      try {
        host = new URL(url).hostname;
      } catch {
        // keep the raw address
      }
      return {
        ok: false,
        message: `Not typed: ${placeholder(name)} may only be typed on ${secret.site}, and this page is on ${host}.`,
      };
    }
    used.push(secret);
  }
  const filled = text.replace(PLACEHOLDER, (whole, name: string) => {
    return used.find((s) => s.name === name)?.value ?? whole;
  });
  return { ok: true, text: filled, used, unrestricted: used.filter((s) => !s.site) };
}

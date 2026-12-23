import type { Action } from './actions';
import { acceptsCookies } from './cookies';

/**
 * Safety gates, heuristic v1 (M1 safety baseline). A gate pauses the run and asks the user before
 * the action executes. When in doubt, gate: a needless confirmation costs a click, a wrong
 * purchase or a sent message costs trust.
 */

export type GateKind =
  | 'submit'
  | 'download'
  | 'irreversible'
  | 'off-allowlist'
  | 'consent'
  | 'secret'
  | 'sign-in'
  | 'upload'
  | 'read-file';

export interface Gate {
  kind: GateKind;
  reason: string;
}

export interface GateTarget {
  role: string;
  name: string;
}

export interface GateContext {
  /** The element a ref action points to, or the focused element for `press`. */
  target?: GateTarget;
  /** Domains the current plan may visit. Empty or missing means no restriction yet. */
  allowedDomains?: readonly string[];
}

/**
 * Labels that suggest an action cannot be undone. English and French for now; pages come in every
 * language, so this list grows with bench cases rather than guesses.
 */
const IRREVERSIBLE_LABEL =
  /\b(buy|purchase|order|pay|checkout|check out|place order|send|submit|delete|remove|erase|publish|post|confirm|transfer|subscribe|unsubscribe|sign up|register|book|donate|acheter|commander|payer|envoyer|valider|supprimer|effacer|publier|confirmer|virement|s'abonner|s'inscrire|réserver)\b/i;

const DOWNLOAD_LABEL = /\b(download|télécharger|export|exporter)\b|\.(pdf|zip|csv|xlsx?|docx?)\b/i;

/** Text fields where pressing Enter only searches, which is not worth a confirmation. */
const SEARCH_TARGET = /\b(search|recherche|rechercher|query|find|filter|filtrer)\b/i;

function isSearchField(target: GateTarget | undefined): boolean {
  if (!target) return false;
  return target.role === 'searchbox' || SEARCH_TARGET.test(target.name);
}

/** Whether `url` stays inside `allowedDomains` (a domain also allows its subdomains). */
export function isUrlAllowed(url: string, allowedDomains: readonly string[] | undefined): boolean {
  if (!allowedDomains || allowedDomains.length === 0) return true;
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'about:') return true;
    host = parsed.hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowedDomains.some((domain) => {
    const d = domain.toLowerCase().replace(/^\*?\./, '');
    return host === d || host.endsWith(`.${d}`);
  });
}

/** The gate an action must pass before it runs, or `null` when it may run directly. */
export function gateFor(action: Action, context: GateContext = {}): Gate | null {
  const { target, allowedDomains } = context;
  switch (action.type) {
    case 'navigate':
      return isUrlAllowed(action.url, allowedDomains)
        ? null
        : {
            kind: 'off-allowlist',
            reason: `${action.url} is outside the sites this plan may visit`,
          };
    case 'click':
      if (!target) return null;
      if (DOWNLOAD_LABEL.test(target.name))
        return { kind: 'download', reason: `"${target.name}" looks like a download` };
      if (IRREVERSIBLE_LABEL.test(target.name))
        return { kind: 'irreversible', reason: `"${target.name}" may not be reversible` };
      if (acceptsCookies(target.name))
        return {
          kind: 'consent',
          reason: `"${target.name}" accepts cookies or terms; AutoBrowse refuses optional cookies unless you allow it`,
        };
      return null;
    case 'type':
      if (!action.submit || isSearchField(target)) return null;
      return { kind: 'submit', reason: 'Typing and pressing Enter may submit a form' };
    case 'press':
      if (action.key !== 'Enter' || isSearchField(target)) return null;
      return { kind: 'submit', reason: 'Pressing Enter may submit a form' };
    default:
      return null;
  }
}

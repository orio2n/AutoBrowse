/**
 * Cookie consent on the agent side (M2 safety baseline). The browser refuses banners by itself
 * (`BrowserDriver.refuseCookies`); this module covers what the model does: a click that accepts
 * cookies asks the user first, and a goal that asks to accept cookies turns automatic refusal off.
 */

/** Labels that accept cookies (or terms) outright, in the six languages the agent detects. */
const ACCEPT_LABEL =
  /^(tout accepter|accepter( et fermer| et continuer| tout| tous les cookies| les cookies)?|j'accepte( tout| les cookies)?|accept( all)?( cookies)?( and close| and continue)?|allow all( cookies)?|allow cookies|i accept|i agree|agree( and close| and continue)?|autoriser (tous )?les cookies|tout autoriser|(alle )?(cookies )?akzeptieren|alle zulassen|ich stimme zu|aceptar( todo| todas)?( las cookies)?|acepto|accetta( tutto| tutti)?( i cookie)?|accetto|aceitar( tudo| todos)?( os cookies)?|aceito)$/;

function normalize(label: string): string {
  return label
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
    .toLowerCase();
}

/** Whether a button label accepts cookies or terms ("Accept all", "Autoriser tous les cookies"). */
export function acceptsCookies(label: string): boolean {
  return ACCEPT_LABEL.test(normalize(label));
}

/**
 * Whether the goal itself asks to accept or allow cookies. Then the user has said otherwise, and
 * banners are left to the model instead of being refused.
 */
export function goalAcceptsCookies(goal: string): boolean {
  const text = goal.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const match =
    /\b(accept\w*|allow\w*|agree|autoris\w*|akzeptier\w*|acepta\w*|accett\w*|aceit\w*)\b[^.!?]{0,30}\bcookies?\b/.exec(
      text,
    ) ?? /\bcookies?\b[^.!?]{0,20}\b(accept\w*|allow\w*|autoris\w*|akzeptier\w*)\b/.exec(text);
  if (!match) return false;
  // "N'accepte pas les cookies", "without accepting cookies": the user wants them refused.
  const before = text.slice(Math.max(0, match.index - 25), match.index + match[0].length);
  return !NEGATION.test(before);
}

const NEGATION =
  /(\bn'|\b(ne|pas|don't|dont|do not|never|jamais|sans|without|nicht|kein\w*|no|non|sin|senza|sem|refuse\w*|reject\w*|decline\w*)\b)/;

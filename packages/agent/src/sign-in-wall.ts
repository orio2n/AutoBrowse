import type { UserAnswer } from './asking';

/**
 * Sign-in pages in the way of a goal (ADR-020). Getting past one is the job of the browser, with a
 * saved account, or of the user. It is never the model's: it has nothing to type there.
 */

export const NO_SIGN_IN = 'No. Go on without signing in';

export const signInQuestion = (host: string) => `Sign in to ${host}?`;

/** The user already chose not to sign in to this site, in this step or an earlier one. */
export function declinedSignIn(told: readonly UserAnswer[], host: string): boolean {
  const question = signInQuestion(host);
  return told.some((t) => t.question === question);
}

/** Goals that bring what to type: the model may fill in the form itself. */
export function goalHoldsPassword(goal: string): boolean {
  return /\b(password|passcode|mot de passe|contraseña|passwort|kennwort|senha)\b/i.test(goal);
}

const RETURN_PARAMETER =
  /^(redirect(_?(url|uri|to))?|return(_?(url|to))?|next|continue|dest(ination)?|back(_?url)?|goto|target)$/i;

/** Where a sign-in page says it leads back to, when that is a page of the same site. */
export function returnAddress(url: string): string | undefined {
  try {
    const page = new URL(url);
    for (const [name, value] of page.searchParams) {
      if (!RETURN_PARAMETER.test(name) || !value) continue;
      const target = new URL(value, page.origin);
      if (target.host === page.host && target.protocol === page.protocol) return target.href;
    }
  } catch {
    // Not an address: nothing to go back to.
  }
  return undefined;
}

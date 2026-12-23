import type { SignInStatus } from '@autobrowse/browser';
import { isUrlAllowed } from './gates';
import type { AgentSecret } from './secrets';

/**
 * Saved accounts (ADR-014): a site, a login and a password the user stored once. When a run meets
 * the site's sign-in form, the browser fills it in by itself. The model is told that this happens
 * and how it went, never the login nor the password.
 */

export interface AgentAccount {
  id: string;
  /** "Instagram": how the user calls it. */
  label: string;
  /** The only site the login and password may be typed on (subdomains included). */
  site: string;
  username: string;
  password: string;
  /** The sign-in page, for a site whose home page does not show the form. */
  loginUrl?: string;
  /** Ask the user before each sign-in. */
  askFirst?: boolean;
}

export type AccountSignInStatus = SignInStatus | 'refused';

/** Goals that must not be undone by an automatic sign-in: signing out, creating an account. */
const AVOIDS_SIGN_IN =
  /\b(log(ging)?[ -]?out|sign(ing)?[ -]?out|sign(ing)?[ -]?up|create (an?|a new|my) (new )?account|register|without (signing|logging) in|déconnecte\w*|déconnexion|(crée|créer|créez|ouvre|ouvrir) (un|mon) (nouveau )?compte|inscri\w+|sans (me |te |se |vous )?connecter|cerrar sesión|crear una cuenta|abmelden|registrieren|esci dall'account|crea un account|sair da conta|criar uma conta)(?![\p{L}])/iu;

export function goalAvoidsSignIn(goal: string): boolean {
  return AVOIDS_SIGN_IN.test(goal.replace(/[\u2018\u2019]/g, "'"));
}

/** Passwords travel over https only, or stay on this machine. */
function isSafeAddress(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === 'https:' ||
      (protocol === 'http:' &&
        (hostname === 'localhost' ||
          hostname.endsWith('.localhost') ||
          hostname === '[::1]' ||
          /^127\./.test(hostname)))
    );
  } catch {
    return false;
  }
}

/**
 * The accounts one run may sign in with, and what happened to each. One object lives for the whole
 * run, so a plan's steps share it: a refused password is never tried again.
 */
export class RunAccounts {
  private readonly results = new Map<string, AccountSignInStatus>();

  constructor(
    private readonly accounts: readonly AgentAccount[],
    private readonly onResult: (id: string, status: AccountSignInStatus) => void = () => undefined,
  ) {}

  /** The passwords, to mask them like any stored secret in what the model and the log see. */
  get secrets(): AgentSecret[] {
    return this.accounts.map((account, i) => {
      const twin = this.accounts.slice(0, i).filter((a) => a.site === account.site).length;
      return {
        name: `account-${account.site}${twin ? `-${twin + 1}` : ''}`,
        site: account.site,
        value: account.password,
      };
    });
  }

  /** The account for a page. With several on one site, the one the goal names, else the first. */
  find(url: string, goal: string): AgentAccount | undefined {
    if (!isSafeAddress(url) || goalAvoidsSignIn(goal)) return undefined;
    const matches = this.accounts.filter((account) => isUrlAllowed(url, [account.site]));
    const text = goal.toLowerCase();
    // "Instagram" says nothing about which Instagram account: only a telling label counts.
    const named = matches.find((a) =>
      [a.username.toLowerCase(), a.label.toLowerCase()].some(
        (name) => !a.site.includes(name) && text.includes(name),
      ),
    );
    return named ?? matches[0];
  }

  status(id: string): AccountSignInStatus | undefined {
    return this.results.get(id);
  }

  record(id: string, status: AccountSignInStatus): void {
    this.results.set(id, status);
    this.onResult(id, status);
  }
}

/** What happened, for the step log and the model. Never holds the login. */
export function describeSignIn(account: AgentAccount, status: AccountSignInStatus): string {
  const saved = `the saved account "${account.label}"`;
  switch (status) {
    case 'signed-in':
      return `Signed in to ${account.site} with ${saved}`;
    case 'needs-user':
      return `Signed in to ${account.site} with ${saved}, but the site asks for a code or a check`;
    case 'rejected':
      return `${account.site} did not accept ${saved}: check its login and password in Accounts`;
    case 'incomplete':
      return `Could not complete the sign-in form of ${account.site} with ${saved}`;
    case 'refused':
      return `The user refused to sign in to ${account.site} with ${saved}`;
  }
}

/** The line about the current site's account in each prompt. */
export function accountHint(
  account: AgentAccount,
  status: AccountSignInStatus | undefined,
): string {
  const never = 'Never type a login or a password yourself, and never ask for them.';
  switch (status) {
    case undefined:
      return `Account: the user saved an account for ${account.site}. The browser signs in by itself as soon as the sign-in form is open. If the goal needs you to be signed in and you are not, ${
        account.loginUrl ? `navigate to ${account.loginUrl}` : 'open the sign-in page'
      }. ${never}`;
    case 'signed-in':
      return `Account: the browser signed in to ${account.site} with the user's account. Go on with the goal.`;
    case 'needs-user':
      return `Account: ${account.site} asks for a code or a check after the sign-in. If the page still shows it, use ask_user to ask the user to complete it in the browser. ${never}`;
    case 'refused':
      return `Account: the user does not want to sign in to ${account.site}. Go on without it, or reply fail if the goal needs it.`;
    default:
      return `Account: the automatic sign-in to ${account.site} did not work. If the page still shows the sign-in form, use ask_user to ask the user to sign in in the browser. ${never}`;
  }
}

/**
 * Sign-in forms: AutoBrowse signs in with an account the user saved, without asking the model. The
 * model never sees the password, and a small model does not have to find its way through a login.
 *
 * The rules are deliberately narrow. A page counts as a sign-in form when it shows one password
 * field next to one login field, or a login field alone on a page that is clearly about signing in
 * (the first half of a two-page sign-in). Sign-up and change-password forms (a new password, two
 * password fields, a "Create account" button) and a lone "confirm your password" field do not.
 */

export interface SignInCredentials {
  /** The only site the credentials may be typed on, subdomains included. */
  site: string;
  username: string;
  password: string;
}

export type SignInStatus =
  /** The form is gone after it was sent. */
  | 'signed-in'
  /** The site now asks for a code, a CAPTCHA or another check only the user can answer. */
  | 'needs-user'
  /** The form is still there: most likely a wrong login or password. */
  | 'rejected'
  /** The form could not be filled in to the end. */
  | 'incomplete';

export interface SignInResult {
  status: SignInStatus;
}

/** What the page script found. `username`: a login field is part of the form. */
export interface SignInForm {
  step: 'username' | 'password';
  username: boolean;
}

/** Labels of buttons that sign in or go to the next half of a sign-in, in six languages. */
const SIGN_IN_LABEL =
  /^(log ?in|log ?on|sign ?in|login|submit|continue|next|connexion|se connecter|me connecter|connectez-vous|s'identifier|valider|continuer|suivant|iniciar sesión|entrar|acceder|ingresar|continuar|siguiente|anmelden|einloggen|weiter|accedi|entra|continua|avanti|iniciar sessão|fazer login|próximo|avançar|seguinte)$/;

/** Words that say a page is about signing in, in its address, title or headings. */
const SIGN_IN_PAGE =
  /\b(log[ -]?in|sign[ -]?in|connexion|se connecter|connectez-vous|identifiez-vous|s'identifier|iniciar sesión|anmelden|einloggen|anmeldung|accedi|iniciar sessão)\b/i;

/** Buttons that create an account or change a password: never filled in. */
const NOT_SIGN_IN_LABEL =
  /\b(sign ?up|register|create|join|inscription|s'inscrire|m'inscrire|créer|registrarse|crear|registrieren|erstellen|registrati|crea|cadastr\w*|criar|change|reset|update|delete|modifier|réinitialiser|supprimer)\b/i;

/** Pages and fields for a second factor or a robot check. */
const CHALLENGE =
  /two[-_ ]?factor|2fa|\bmfa\b|\botp\b|one[-_ ]?time|challenge|checkpoint|captcha|verification[-_ ]?code|security[-_ ]?code|code de (sécurité|vérification|confirmation)|(verify|confirm) (it'?s you|your identity)/i;

/** Whether a button label sends a sign-in form (for tests). */
export function isSignInLabel(label: string): boolean {
  return SIGN_IN_LABEL.test(normalize(label));
}

function normalize(label: string): string {
  return label
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
    .toLowerCase();
}

/** Where the page scripts keep the fields they found, between two calls. */
const STORE = `Symbol.for('autobrowse.signin')`;

/**
 * Runs in the page: finds the sign-in form, remembers its fields and returns a `SignInForm`, or
 * null. Kept as a string, like the other page scripts, so bundlers cannot rewrite it.
 */
export const FIND_SIGN_IN_SCRIPT = `(() => {
  const SIGN_IN_LABEL = new RegExp(${JSON.stringify(SIGN_IN_LABEL.source)}, 'u');
  const SIGN_IN_PAGE = new RegExp(${JSON.stringify(SIGN_IN_PAGE.source)}, 'i');
  const NOT_SIGN_IN = new RegExp(${JSON.stringify(NOT_SIGN_IN_LABEL.source)}, 'i');
  const CHALLENGE = new RegExp(${JSON.stringify(CHALLENGE.source)}, 'i');
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').replace(/[\\u2018\\u2019]/g, "'").trim();
  const normalize = (s) => clean(s).replace(/^[^\\p{L}]+|[^\\p{L}]+$/gu, '').toLowerCase();
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    return typeof el.checkVisibility !== 'function' ||
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const roots = [document];
  for (let i = 0; i < roots.length; i++) {
    for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const auto = (el) => (el.getAttribute('autocomplete') || '').toLowerCase();
  const nameOf = (el) => [el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' ');
  const inputs = all('input').filter((el) => !el.disabled && !el.readOnly && visible(el));
  const passwords = inputs.filter((el) => el.type === 'password' || /current-password|new-password/.test(auto(el)));
  const texts = inputs.filter((el) =>
    !passwords.includes(el) && ['text', 'email', 'tel'].includes(el.type) &&
    el.getAttribute('role') !== 'searchbox' && !/search|recherche|captcha|otp|one-time/i.test(nameOf(el) + ' ' + auto(el)));
  const loginLike = (el) => /username|email|webauthn/.test(auto(el)) || el.type === 'email' ||
    /user|login|e-?mail|identi|session|account|phone/i.test(nameOf(el));

  // The button that sends the form: the one labelled "Sign in", or the form's own submit button.
  const submitOf = (scope) => {
    const buttons = [...scope.querySelectorAll('button,input[type=submit],[role=button]')].filter(visible);
    const labels = (el) => [el.innerText, el.value, el.getAttribute('aria-label')].map(normalize).filter(Boolean);
    return buttons.find((el) => labels(el).some((l) => SIGN_IN_LABEL.test(l))) ||
      buttons.find((el) => el.type === 'submit' && el.form) || null;
  };
  // The smallest box that holds the field and a button, when the page uses no <form>.
  const scopeOf = (el) => {
    if (el.form) return el.form;
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (submitOf(node)) return node;
    }
    return el.getRootNode();
  };
  const keep = (found, form) => {
    if (found.submit) {
      const label = clean(found.submit.innerText || found.submit.value);
      if (!SIGN_IN_LABEL.test(normalize(label)) && NOT_SIGN_IN.test(label)) return null;
    }
    globalThis[${STORE}] = found;
    return form;
  };

  if (passwords.length > 1) return null;
  if (passwords.length === 1) {
    const password = passwords[0];
    let scope = scopeOf(password);
    let near = texts.filter((el) => scope.contains(el));
    if (near.length === 0 && !password.form) near = texts;
    const named = near.filter((el) => /username/.test(auto(el)));
    // A name, an email and a password: a form that creates an account.
    if (near.length > 1 && named.length !== 1) return null;
    const username = named[0] || near[0] || null;
    if (username && !scope.contains(username)) scope = document;
    if (/new-password/.test(auto(password))) {
      // Some sites (TikTok) mark their sign-in field this way: only a plain "Log in" button on a
      // page about signing in makes up for it.
      const label = normalize(submitOf(scope)?.innerText);
      const here = location.pathname.replace(/[_\\/]/g, ' ') + ' ' + document.title;
      if (!SIGN_IN_LABEL.test(label) || !SIGN_IN_PAGE.test(label) || !SIGN_IN_PAGE.test(here)) return null;
    }
    return keep({ username, password, submit: submitOf(scope) }, { step: 'password', username: Boolean(username) });
  }

  // No password yet: the first page of a two-page sign-in, on a page that is about signing in.
  const candidates = texts.filter(loginLike);
  if (candidates.length !== 1) return null;
  const username = candidates[0];
  const scope = scopeOf(username);
  if (texts.filter((el) => scope.contains(el)).length > 1) return null;
  const headings = all('h1,h2,[role=heading]').filter(visible).map((el) => clean(el.innerText)).join(' ');
  const about = clean(location.pathname.replace(/[_\\/]/g, ' ') + ' ' + document.title + ' ' + headings);
  if (CHALLENGE.test(location.pathname) || NOT_SIGN_IN.test(location.pathname)) return null;
  if (!SIGN_IN_PAGE.test(about) && !/username/.test(auto(username))) return null;
  return keep({ username, password: null, submit: submitOf(scope) }, { step: 'username', username: true });
})()`;

/**
 * Runs in the page right before typing: puts the cursor in a field that `FIND_SIGN_IN_SCRIPT` found
 * and selects its content. False when the page is no longer on the account's site, or when the
 * field did not take the focus, so a password never lands anywhere else.
 */
export function focusFieldScript(field: 'username' | 'password', site: string): string {
  return `(() => {
  const host = location.hostname.toLowerCase();
  const site = ${JSON.stringify(site.toLowerCase())};
  if (host !== site && !host.endsWith('.' + site)) return false;
  const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\\./.test(host);
  if (location.protocol !== 'https:' && !loopback) return false;
  const el = globalThis[${STORE}]?.${field};
  if (!el || !el.isConnected) return false;
  el.scrollIntoView({ block: 'center' });
  el.focus();
  el.select();
  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  return active === el;
})()`;
}

/** Runs in the page: presses the form's button. "wait" while it is disabled, "none" without one. */
export const SUBMIT_SIGN_IN_SCRIPT = `(() => {
  const el = globalThis[${STORE}]?.submit;
  if (!el || !el.isConnected) return 'none';
  if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') return 'wait';
  el.click();
  return 'sent';
})()`;

/** Runs in the page after a sign-in: whether the site now asks for something only the user has. */
export const SIGN_IN_CHALLENGE_SCRIPT = `(() => {
  const CHALLENGE = new RegExp(${JSON.stringify(CHALLENGE.source)}, 'i');
  const visible = (el) => { const b = el.getBoundingClientRect(); return b.width > 2 && b.height > 2; };
  if (CHALLENGE.test(location.pathname)) return true;
  const fields = [...document.querySelectorAll('input')].filter((el) => el.type !== 'hidden' && visible(el));
  if (fields.some((el) => el.autocomplete === 'one-time-code' ||
    CHALLENGE.test([el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' ')))) return true;
  return [...document.querySelectorAll('iframe')].some((el) => visible(el) && /captcha|challenge/i.test(el.src + ' ' + el.title));
})()`;

/**
 * Cookie banners (M2 safety baseline): AutoBrowse answers them with the most privacy-preserving
 * choice, without asking the model. A small model reading a long page often misses the banner, or
 * clicks "Accept all" because it is the biggest button.
 *
 * The rules are deliberately narrow: a button is pressed only when its label refuses (or limits
 * to necessary) cookies AND it sits inside something that looks like a consent prompt (a dialog, a
 * fixed bar, or an element named after cookies or consent) whose text talks about cookies or
 * consent. Anything else is left for the model, which sees the page as usual.
 */

/** What the browser clicked to refuse cookies. */
export interface CookieRefusal {
  /** The label of the button that was pressed. */
  label: string;
  /** How the button was found: a known consent platform, or its label. */
  how: 'known' | 'label';
}

/** Labels that refuse cookies, or keep only the necessary ones, in the six languages we detect. */
const REJECT_PATTERNS = [
  // English
  /^(reject|decline|deny|refuse)( all| optional| non-essential| additional| unnecessary)?( cookies)?$/,
  /^(reject|decline|deny|refuse) (all )?(optional |non-essential |additional |unnecessary )?cookies( and close)?$/,
  /^(only|use only|allow only|only allow|accept only|use) (the )?(strictly )?(necessary|essential|required)( cookies)?( only)?$/,
  /^(strictly )?(necessary|essential|required) (cookies )?only$/,
  /^(continue|proceed) without (accepting|agreeing|consent(ing)?)$/,
  /^i (do not|don't) (accept|agree)$/,
  // French
  /^(tout )?(refuser|rejeter|décliner)( tout| tous les cookies| les cookies( optionnels| facultatifs| non essentiels| non nécessaires)?| et fermer)?$/,
  /^je refuse$/,
  /^continuer sans accepter$/,
  /^(autoriser |accepter )?(uniquement|seulement) (les )?(cookies )?(strictement )?(nécessaires|essentiels|indispensables)$/,
  /^(autoriser |accepter )(uniquement|seulement) les cookies (strictement )?(nécessaires|essentiels|indispensables)$/,
  /^(cookies )?(strictement )?(nécessaires|essentiels) uniquement$/,
  // Spanish
  /^(rechazar|denegar)( todo| todas| todos)?( las cookies)?( opcionales)?$/,
  /^(aceptar )?solo (las )?(cookies )?(necesarias|esenciales)$/,
  /^continuar sin aceptar$/,
  // German
  /^(alle )?ablehnen$/,
  /^(alle |optionale |nicht notwendige )?cookies ablehnen$/,
  /^nur (technisch )?(notwendige|erforderliche|essenzielle|essentielle)( cookies)?( akzeptieren| zulassen| erlauben)?$/,
  /^(weiter|fortfahren) ohne (einwilligung|zustimmung|zu akzeptieren)$/,
  // Italian
  /^(rifiuta|rifiutare|nega)( tutto| tutti)?( i cookie)?$/,
  /^(accetta )?solo (i )?(cookie )?(necessari|essenziali|tecnici)$/,
  /^continua senza accettare$/,
  // Portuguese
  /^(rejeitar|recusar)( tudo| todos)?( os cookies)?( opcionais)?$/,
  /^(aceitar )?apenas (os )?(cookies )?(necessários|essenciais)$/,
  /^continuar sem aceitar$/,
];

/** Page text that shows a container is a consent prompt. */
const CONSENT_TEXT =
  /cookie|consent|consentement|consentimiento|consenso|consentimento|einwilligung|traceurs|rgpd|gdpr|dsgvo/i;

/** Ids and classes of consent prompts. */
const CONSENT_NAME = /cookie|consent|gdpr|rgpd|cmp|privacy|didomi|onetrust|cookiebot|usercentrics/i;

/**
 * Refuse buttons of widespread consent platforms. They are checked first because their labels vary
 * with every site's wording, and some are icons.
 */
const KNOWN_REJECT_SELECTORS = [
  '#onetrust-reject-all-handler',
  '.ot-pc-refuse-all-handler',
  '#didomi-notice-disagree-button',
  '.didomi-continue-without-agreeing',
  '#CybotCookiebotDialogBodyButtonDecline',
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll',
  '[data-testid="uc-deny-all-button"]',
  '#axeptio_btn_dismiss',
  '#tarteaucitronAllDenied2',
  '.cmplz-btn.cmplz-deny',
  '.cky-btn-reject',
  '.osano-cm-denyAll',
  '.iubenda-cs-reject-btn',
  '.orejime-Notice-declineButton',
  '.cm-btn-decline',
  '[data-tid="banner-decline"]',
  '#truste-consent-required',
];

/** Trim symbols and arrows around a label, lowercase it, and fold typographic apostrophes. */
export function normalizeLabel(label: string): string {
  return label
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
    .toLowerCase();
}

/** Whether a button label refuses cookies (or keeps only the necessary ones). */
export function isRejectLabel(label: string): boolean {
  const text = normalizeLabel(label);
  if (text.length === 0 || text.length > 60) return false;
  return REJECT_PATTERNS.some((pattern) => pattern.test(text));
}

/** Whether some text looks like a consent prompt. */
export function isConsentText(text: string): boolean {
  return CONSENT_TEXT.test(text);
}

const source = (patterns: RegExp[]) => patterns.map((p) => p.source).join('|');

/**
 * For page scripts: defines `inConsentPrompt(el)`, whether an element is part of a consent prompt.
 */
export const IN_CONSENT_PROMPT = `
  const CONSENT_TEXT = new RegExp(${JSON.stringify(CONSENT_TEXT.source)}, 'i');
  const CONSENT_NAME = new RegExp(${JSON.stringify(CONSENT_NAME.source)}, 'i');
  const parentOf = (el) => el.parentElement || (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  // A whole page or frame made for consent: consent.google.com, a platform's banner frame.
  const consentDocument =
    /^consent\\./.test(location.hostname) ||
    (window !== window.top && CONSENT_TEXT.test((document.body?.innerText || '').slice(0, 30000)));
  const inConsentPrompt = (el) => {
    if (consentDocument) return true;
    for (let node = parentOf(el), depth = 0; node && node !== document.body && depth < 25; node = parentOf(node), depth++) {
      const name = (node.id || '') + ' ' + (node.getAttribute('class') || '');
      const style = getComputedStyle(node);
      const container =
        node.matches('[role=dialog],[role=alertdialog],[aria-modal=true],dialog') ||
        style.position === 'fixed' || style.position === 'sticky' || CONSENT_NAME.test(name);
      if (container && CONSENT_TEXT.test((node.innerText || '').slice(0, 30000))) return true;
    }
    return false;
  };
`;

/**
 * Runs in the page: finds a refuse button of a consent prompt, clicks it and returns what it did,
 * or null. Kept as a string, like the other page scripts, so bundlers cannot rewrite it.
 */
export const REFUSE_COOKIES_SCRIPT = `(() => {
  const REJECT = new RegExp(${JSON.stringify(source(REJECT_PATTERNS))}, 'u');
${IN_CONSENT_PROMPT}  const KNOWN = ${JSON.stringify(KNOWN_REJECT_SELECTORS)};
  const normalize = (s) => s.replace(/\\s+/g, ' ').replace(/[\\u2018\\u2019]/g, "'")
    .replace(/^[^\\p{L}]+|[^\\p{L}]+$/gu, '').toLowerCase();
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  // The visible text first: some buttons say "Reject all" but carry a sentence as aria-label.
  const labelsOf = (el) =>
    [el.innerText, el.getAttribute('aria-label'), el.value, el.title].map(clean).filter(Boolean);
  const labelOf = (el) => labelsOf(el)[0] || '';
  const disabled = (el) => el.disabled === true || el.getAttribute('aria-disabled') === 'true';
  // Remembered so the driver can wait for the banner to close (some save the choice first).
  const clicked = (el, refusal) => {
    globalThis[Symbol.for('autobrowse.refused')] = el;
    el.click();
    return refusal;
  };
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    }
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0;
  };
  // A link that leads somewhere (a cookie policy page) is not a refuse button.
  const leavesPage = (el) => {
    if (el.tagName !== 'A' || el.getAttribute('role') === 'button') return false;
    const href = (el.getAttribute('href') || '').trim();
    return href !== '' && !href.startsWith('#') && !href.toLowerCase().startsWith('javascript:');
  };
  const roots = [document];
  for (let i = 0; i < roots.length; i++) {
    for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  for (const root of roots) {
    for (const selector of KNOWN) {
      const el = root.querySelector(selector);
      if (el && visible(el) && !disabled(el)) {
        return clicked(el, { label: labelOf(el) || selector, how: 'known' });
      }
    }
  }
  for (const root of roots) {
    for (const el of root.querySelectorAll('button,[role=button],a,input[type=button],input[type=submit]')) {
      const label = labelsOf(el).find((l) => l.length <= 80 && REJECT.test(normalize(l)));
      if (!label) continue;
      if (leavesPage(el) || disabled(el) || !visible(el) || !inConsentPrompt(el)) continue;
      return clicked(el, { label, how: 'label' });
    }
  }
  return null;
})()`;

/** Runs in the page after a refusal: true once the clicked button is gone or hidden. */
export const COOKIES_REFUSED_SCRIPT = `(() => {
  const el = globalThis[Symbol.for('autobrowse.refused')];
  if (!el || !el.isConnected) return true;
  const box = el.getBoundingClientRect();
  if (box.width < 2 || box.height < 2) return true;
  return typeof el.checkVisibility === 'function'
    ? !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : false;
})()`;

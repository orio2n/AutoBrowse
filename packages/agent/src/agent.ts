import {
  isPointerSurface,
  isSignInAddress,
  normalizeUrl,
  type BrowserDriver,
  type PageSnapshot,
  type PointerSurface,
  type SnapshotElement,
} from '@autobrowse/browser';
import { chatJson, type LlmProvider } from '@autobrowse/inference';
import { errorMessage } from '@autobrowse/shared';
import { accountHint, describeSignIn, goalAvoidsSignIn, type RunAccounts } from './accounts';
import {
  DONE_BY_USER,
  doneMeansFailed,
  NOT_A_CHECK,
  showsHumanCheck,
  SMALL_PAGE,
  type AskUser,
  type UserAnswer,
} from './asking';
import {
  decision as decisionSchema,
  decisionJsonSchema,
  describeAction,
  isBrowserAction,
  type Action,
  type Decision,
} from './actions';
import {
  chooseFiles,
  connectorsFor,
  describeFiles,
  findFolder,
  type Connector,
} from './connectors';
import { Choices, goesInCircles, placeOf } from './choices';
import { goalAcceptsCookies } from './cookies';
import { executeAction } from './execute';
import { correctAction, describeChange, nameOf, pageKey, relevantPassages } from './feedback';
import { gateFor, isUrlAllowed, type Gate } from './gates';
import { gestureSucceeded, newPageText, pressGuard, type Hands } from './hands';
import { detectLanguage } from './language';
import { goalForbids, goalUploads, goalWantsOneFile } from './limits';
import { renderExtraction, renderTurn, type HistoryEntry, type StepContext } from './prompts';
import { recordAction, recordTarget, type RecordedAction } from './recording';
import {
  declinedSignIn,
  goalHoldsPassword,
  NO_SIGN_IN,
  returnAddress,
  signInQuestion,
} from './sign-in-wall';
import { fillSecrets, maskDeep, maskSecrets, secretNames, type AgentSecret } from './secrets';

/**
 * The M1 agent loop: observe → decide → (gate) → act → repeat, one schema-constrained action per
 * turn (ADR-005), until the model says done or fail, the user stops, or the step budget runs out.
 */

/** `refused`: a site refused to serve its pages, so nothing more should be asked of it now. */
export type RunStatus = 'done' | 'failed' | 'stopped' | 'max-steps' | 'error' | 'refused';

export type AgentEvent =
  | { type: 'thinking'; step: number }
  | { type: 'decision'; step: number; thought: string; action: Action; description: string }
  | { type: 'gate'; step: number; gate: Gate; description: string }
  /** `recorded`: the action in a form that can be repeated without the model. */
  | { type: 'outcome'; step: number; ok: boolean; message: string; recorded?: RecordedAction }
  /** Something the browser did by itself before the step, such as refusing cookies. */
  | { type: 'notice'; step: number; message: string }
  | { type: 'finished'; status: RunStatus; message: string; steps: number; tokens: number };

export interface ConfirmRequest {
  gate: Gate;
  /** Missing when the browser acts by itself, such as signing in with a saved account. */
  action?: Action;
  description: string;
}

export interface RunGoalOptions {
  goal: string;
  driver: BrowserDriver;
  provider: LlmProvider;
  /** Ask the user to allow a gated action; resolve `false` to refuse it. */
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** Ask the user a question; resolve `null` if nobody answers. */
  askUser?: AskUser;
  /**
   * When the run is stuck, ask the user what to do instead of ending it (true by default). Plans
   * turn this off for their steps: they have their own way to ask.
   */
  askWhenStuck?: boolean;
  /** What the user said so far. Shared by the steps of a plan; this run adds to it. */
  told?: UserAnswer[];
  onEvent?: (event: AgentEvent) => void;
  signal?: AbortSignal;
  maxSteps?: number;
  allowedDomains?: string[];
  /** A mouse model for the `gesture` action. Offered to the planner only when set. */
  hands?: Hands;
  /** Where the hands act; defaults to the driver when it offers pixel-level access. */
  pointerSurface?: PointerSurface;
  /**
   * Cookie banners: "refuse" (the default) closes them with their most privacy-preserving button
   * before each step; "leave" lets the model deal with them. A goal that asks to accept cookies
   * counts as "leave".
   */
  cookieBanners?: 'refuse' | 'leave';
  /**
   * The user's stored secrets. The goal names the ones the agent may type, as `{{secret:name}}`;
   * all of them are masked in what the model, the events and the result can see.
   */
  secrets?: readonly AgentSecret[];
  /**
   * The user's saved accounts: the browser signs in by itself when a page of their site shows its
   * sign-in form. Their passwords are masked like secrets.
   */
  accounts?: RunAccounts;
  /** What the user lets the agent use besides web pages, such as folders. */
  connectors?: readonly Connector[];
  /** Where prompts go when the model is not on this PC: reading a file then asks first. */
  sentTo?: string;
  /**
   * Sampling temperature for decisions. 0 (the default) picks the most likely action; the bench
   * uses a little more to measure how often a task succeeds rather than one fixed sample.
   */
  temperature?: number;
  /** When running a plan: the step this run works on. `maxSteps` then counts its actions. */
  step?: StepContext;
  /** Number of the first action, so a plan's actions are numbered across its steps. */
  firstActionNumber?: number;
  /** Awaited before each action: a plan run waits here while the user has paused it. */
  checkpoint?: () => Promise<void>;
  /** Actions already done towards this goal or step (a retry continues from them). */
  history?: readonly HistoryEntry[];
  /** A note for the first turn, such as why a step must be tried again. */
  note?: string;
  /**
   * When the model gives up, ask it once to look further first (true by default). A live plan
   * turns this off: it looks for another step instead.
   */
  secondLook?: boolean;
  /**
   * Chooses each action instead of the model (a replay, a block of an automation). "wait" looks at
   * the page again shortly; null ends the run as failed, so that the model can take over.
   */
  decide?: (page: PageSnapshot, last: HistoryEntry | undefined) => Decided | Promise<Decided>;
  /** A page already looked at for banners and sign-in forms: they are not waited for again. */
  knownPage?: string;
}

/** What `decide` may answer. */
export type Decided = Action | 'wait' | null;

export interface RunResult {
  status: RunStatus;
  /** The model's answer or summary for `done`, otherwise why the run ended. */
  message: string;
  steps: number;
  tokens: number;
  history: HistoryEntry[];
}

/** Same action this many times in a row without progress: nudge, then stop. */
const REPEAT_NUDGE = 3;
const REPEAT_STOP = 5;
/** The same action on a page that shows the same thing runs this many times at most. */
const SAME_PAGE_TRIES = 2;
/** After this many refused repetitions, the run stops. */
const REFUSED_REPEATS_STOP = 3;
/** How often the user is asked to sign in to a site that still shows its sign-in page. */
const HAND_OVER_TRIES = 3;
/** How much of a page too long to show is read to extract something from it. */
const EXTRACT_CHARS = 9_000;

/** Folders the user let a run send to a site. Kept per run: its steps share its connectors. */
const approvedUploads = new WeakMap<readonly Connector[], Set<string>>();
/** Files one upload may send. */
const MAX_UPLOAD = 50;
const MAX_FILE_CHARS = 4_000;
/** When a site asks to wait longer than this, the run ends instead. */
const MAX_SITE_WAIT_MS = 2 * 60_000;

export async function runGoal(options: RunGoalOptions): Promise<RunResult> {
  const { goal, driver, provider, signal } = options;
  const maxSteps = options.maxSteps ?? 20;
  const { accounts } = options;
  const secrets = [...(options.secrets ?? []), ...(accounts?.secrets ?? [])];
  const named = secretNames(`${goal} ${options.step?.instruction ?? ''}`);
  const offered = secrets.filter((s) => named.includes(s.name));
  // Every event leaves masked: the step log and the session history never hold a secret value.
  const emit = (event: AgentEvent) => options.onEvent?.(maskDeep(event, secrets));
  const history: HistoryEntry[] = [...(options.history ?? [])];
  const surface = options.pointerSurface ?? (isPointerSurface(driver) ? driver : undefined);
  const hands = surface ? options.hands : undefined;
  const connectors = options.connectors ?? [];
  const folders = connectorsFor(
    `${goal} ${options.step?.instruction ?? ''} ${(options.told ?? []).map((t) => t.answer).join(' ')}`,
    connectors,
  );
  const choices = new Choices();
  // History before this point no longer counts to notice a run that goes round in circles.
  let circlesFrom = 0;
  let tokens = 0;
  // `step` numbers actions for the events; `offset` makes a plan's numbering continue.
  const offset = Math.max(0, (options.firstActionNumber ?? 1) - 1);
  let step = offset;
  let repeats = 0;
  let note: string | undefined = options.note;
  // How often each action ran on a page that showed the same thing.
  const tries = new Map<string, number>();
  let refusedRepeats = 0;
  let lookedTwice = !(options.secondLook ?? true);
  let askedToSend = false;
  // Files were given to a site; and the model was told once that this is still to do.
  let uploaded = false;
  let askedToUpload = false;
  // Where the user said that a page is not a human check after all.
  const notChecks = new Set<string>();
  // Refusals the user chose to go on from, and sites already waited for.
  const passed = new Set<string>();
  const waitedFor = new Set<string>();
  const told = options.told ?? [];
  // The page the run was heading for when a site asked to sign in.
  let heading: string | undefined;
  // Sites the user signed in to by hand.
  const byHand = new Set<string>();
  // The model has something to type in a sign-in form, or the goal is not to sign in.
  const signsInItself =
    offered.length > 0 || goalHoldsPassword(goal) || goalAvoidsSignIn(goal) || !driver.onSignInPage;
  let limit = maxSteps;
  const refuseCookies =
    (options.cookieBanners ?? 'refuse') === 'refuse' && !goalAcceptsCookies(goal)
      ? driver.refuseCookies?.bind(driver)
      : undefined;
  let lastPageUrl = options.knownPage;

  /** Something the browser does by itself before the step: shown to the user and the model. */
  const announce = (description: string, ok: boolean, message: string, forModel = message) => {
    emit({ type: 'notice', step, message });
    history.push(maskDeep({ description, ok, message: forModel }, secrets));
  };

  /** Sign in with the saved account of this site when it asks for it. True when that worked. */
  const signInIfAsked = async (url: string, waitMs: number): Promise<boolean> => {
    const account = accounts?.find(url, goal);
    if (!accounts || !account || accounts.status(account.id) || !driver.signIn) return false;
    const login = account.username;
    if (!(await driver.hasSignInForm?.({ waitMs, login }).catch(() => false))) {
      // Many sites first ask how to sign in: go through those pages to the form.
      if (!(await driver.openSignInForm?.({ login }).catch(() => false))) return false;
    }
    if (account.askFirst) {
      const gate: Gate = {
        kind: 'sign-in',
        reason: `You chose to be asked before AutoBrowse uses this account on ${hostOf(url)}`,
      };
      const description = `Sign in to ${account.site} with the account "${account.label}"`;
      emit({ type: 'gate', step, gate, description });
      const allowed = await options.confirm({ gate, description });
      if (signal?.aborted) return false;
      if (!allowed) {
        accounts.record(account.id, 'refused');
        announce('Sign-in (handled by the browser)', false, describeSignIn(account, 'refused'));
        return false;
      }
    }
    const { site, username, password } = account;
    const result = await driver
      .signIn({ site, username, password })
      .catch(() => ({ status: 'incomplete' as const }));
    if (!result) return false;
    accounts.record(account.id, result.status);
    announce(
      'Sign-in (handled by the browser)',
      result.status === 'signed-in' || result.status === 'needs-user',
      describeSignIn(account, result.status),
    );
    return result.status === 'signed-in';
  };

  /** After a sign-in, go on to the page it was in the way of. */
  const resumeHeading = async (): Promise<void> => {
    const target = heading;
    heading = undefined;
    if (!target || !isUrlAllowed(target, options.allowedDomains)) return;
    const here = await driver.currentUrl().catch(() => '');
    if (placeOf(here) === placeOf(target)) return;
    await driver.navigate(target).then(
      () => announce('Back to the page of the goal', true, `Signed in: opened ${target}`),
      () => undefined,
    );
  };

  /**
   * A page that is only about signing in: the browser does it with the saved account, else the
   * user does. The model is not asked: it has nothing to type there, and only finds ways round in
   * circles.
   */
  const passSignInPage = async (): Promise<void> => {
    const onWall = () => driver.onSignInPage?.().catch(() => false) ?? Promise.resolve(false);
    const url = await driver.currentUrl().catch(() => '');
    if (signsInItself || !/^https?:/i.test(url) || !(await onWall())) return;
    const host = hostOf(url);
    if (declinedSignIn(told, host)) return;
    heading ??= returnAddress(url);

    const account = accounts?.find(url, goal);
    const status = account && accounts?.status(account.id);
    if (status !== 'refused' && options.askUser) {
      // Leave the user in front of a login and a password rather than a QR code.
      await driver.openSignInForm?.(account ? { login: account.username } : {}).catch(() => false);
      let why =
        account && status && status !== 'signed-in' ? `${describeSignIn(account, status)}. ` : '';
      for (let i = 0; i < HAND_OVER_TRIES; i++) {
        const answer = await options.askUser(
          `${why}${host} asks you to sign in. Please sign in in the browser, then come back here.`,
          { options: [DONE_BY_USER], handoff: true, decline: 'Go on without signing in' },
        );
        if (signal?.aborted) return;
        if (answer === null) break;
        if (!(await onWall())) {
          byHand.add(host);
          announce('Sign-in (done by the user)', true, `You signed in to ${host}`);
          await resumeHeading();
          return;
        }
        if (answer !== DONE_BY_USER) {
          // Something else to do, in the user's words: the model reads it.
          told.push(maskDeep({ question: signInQuestion(host), answer }, secrets));
          return;
        }
        why = 'The page still shows the sign-in. ';
      }
    }
    told.push({ question: signInQuestion(host), answer: NO_SIGN_IN });
    announce('Sign-in', false, `Not signed in to ${host}`);
  };

  const finish = (status: RunStatus, result: string): RunResult => {
    const message = maskSecrets(result, secrets);
    emit({ type: 'finished', status, message, steps: step - offset, tokens });
    return { status, message, steps: step - offset, tokens, history };
  };
  const record = (raw: HistoryEntry, recorded?: RecordedAction | null) => {
    const entry = maskDeep(raw, secrets);
    const previous = history.at(-1);
    // Count the same action in a row, whatever it returned: retrying it is rarely progress.
    repeats = previous && previous.description === entry.description ? repeats + 1 : 1;
    history.push(entry);
    emit({
      type: 'outcome',
      step,
      ok: entry.ok,
      message: entry.message,
      ...(recorded ? { recorded } : {}),
    });
  };

  /** What an action changed: another page, something on the page, or nothing. */
  const effectOf = async (
    before: string,
    pageBefore: string,
  ): Promise<{ kind: 'page' | 'change' | 'none'; text: string }> => {
    const after = await driver.snapshot().catch(() => undefined);
    if (!after) return { kind: 'change', text: 'the page is changing' };
    if (after.url !== before) {
      const status = await driver.pageStatus?.().catch(() => undefined);
      const missing = status === 404 || status === 410 ? ` (error ${status}: no such page)` : '';
      return {
        kind: 'page',
        text: `the page is now "${after.title || 'untitled'}" ${after.url}${missing}`,
      };
    }
    const change = describeChange(pageBefore, maskSecrets(after.text, secrets));
    return change
      ? { kind: 'change', text: change }
      : { kind: 'none', text: 'nothing visible changed on the page' };
  };

  /**
   * Small models guess addresses. When one leads nowhere, go back to where the run was, so the
   * next turn sees a page with links instead of an error. An address the user gave is left open.
   */
  const leaveMissingPage = async (
    url: string,
    before: string,
    outcome: { ok: boolean; message: string },
  ): Promise<string | undefined> => {
    const status = outcome.ok ? await driver.pageStatus?.().catch(() => undefined) : undefined;
    if (outcome.ok && status !== 404 && status !== 410) return undefined;
    const problem = outcome.ok ? `there is no page at ${url} (error ${status})` : outcome.message;
    if (goal.includes(url) || !/^https?:/i.test(before)) return `Not done: ${problem}.`;
    const back = await driver.navigate(before).then(
      () => true,
      () => false,
    );
    // Name the links there are: told only not to guess, small models guess again.
    const links = back
      ? [...((await driver.snapshot().catch(() => undefined))?.elements.values() ?? [])]
          .filter((e) => e.role === 'link' && e.name)
          .slice(0, 8)
          .map((e) => nameOf(e))
      : [];
    return `Not done: ${problem}.${back ? ` You are back on ${before}.` : ''} Do not guess addresses. ${
      links.length > 0
        ? `Click one of the links of this page: ${links.join(', ')}`
        : 'Use the links or the search box of a page'
    }.`;
  };

  /** List or read a folder of the user, or give its files to the page. */
  const useFolder = async (
    action: Extract<Action, { type: 'list_files' | 'read_file' | 'upload' }>,
    target: SnapshotElement | undefined,
    page: PageSnapshot,
    pageText: string,
    description: string,
  ): Promise<void> => {
    const refuse = (message: string) => record({ description, ok: false, message });
    // A replay names its folder itself: it may use any the user still has.
    const folder = findFolder(action.folder, options.decide ? connectors : folders);
    if (!folder) {
      refuse(`There is no folder named "${action.folder}" that you can use`);
      return;
    }
    try {
      if (action.type === 'read_file') {
        if (options.sentTo) {
          const gate: Gate = {
            kind: 'read-file',
            reason: `The text of this file will be sent to ${options.sentTo}`,
          };
          emit({ type: 'gate', step, gate, description });
          if (!(await options.confirm({ gate, action, description }))) {
            refuse('The user refused this action. Do not try it again.');
            return;
          }
        }
        const text = await folder.read(action.file);
        const cut = text.length > MAX_FILE_CHARS ? ' (only its beginning is shown)' : '';
        const message = `The file says${cut}: ${text.slice(0, MAX_FILE_CHARS)}`;
        record({ description, ok: true, message }, { type: 'model', description });
        return;
      }
      const files = await folder.list();
      if (action.type === 'list_files') {
        record({ description, ok: true, message: describeFiles(files, action.contains) });
        return;
      }

      if (!driver.upload) {
        refuse('This browser cannot upload files');
        return;
      }
      if (action.ref !== undefined && !target) {
        refuse(`There is no element [${action.ref}] on this page`);
        return;
      }
      const { chosen, missing } = chooseFiles(action.files, files);
      // "One gif", and the model answers "*.gif".
      if (!options.decide && goalWantsOneFile(goal)) chosen.splice(1);
      if (missing.length > 0) {
        refuse(
          `Not done: no file ${missing.map((m) => `"${m}"`).join(', ')}. ${describeFiles(files)}`,
        );
        return;
      }
      if (chosen.length > MAX_UPLOAD) {
        refuse(`Not done: ${chosen.length} files, ${MAX_UPLOAD} at most in one upload`);
        return;
      }
      const host = hostOf(page.url);
      const approvals = approvedUploads.get(connectors) ?? new Set<string>();
      approvedUploads.set(connectors, approvals);
      const approval = `${folder.name} → ${host}`;
      if (!approvals.has(approval)) {
        const names = chosen.slice(0, 8).map((f) => f.name);
        const more =
          chosen.length > names.length ? ` and ${chosen.length - names.length} more` : '';
        const what = `Send ${chosen.length} file${chosen.length === 1 ? '' : 's'} to ${host}: ${names.join(', ')}${more}`;
        const gate: Gate = {
          kind: 'upload',
          reason: `These files of the folder "${folder.name}" leave this PC. If you allow it, this run can send more files of this folder to ${host} without asking again`,
        };
        emit({ type: 'gate', step, gate, description: what });
        const allowed = await options.confirm({ gate, action, description: what });
        if (signal?.aborted) return;
        if (!allowed) {
          refuse('The user refused this action. Do not try it again.');
          return;
        }
        approvals.add(approval);
      }
      const before = await driver.currentUrl().catch(() => '');
      // Resolved only now: the paths stay between the app and the browser.
      const paths = await Promise.all(chosen.map((f) => folder.path(f.name)));
      await driver.upload(paths, action.ref);
      uploaded = true;
      const effect = await effectOf(before, pageText);
      const where = recordTarget(target, page.elements);
      record(
        {
          description,
          ok: true,
          message: `Gave ${chosen.length === 1 ? `"${chosen[0]!.name}"` : `${chosen.length} files`} to the page → ${effect.text}`,
          effect: effect.kind,
        },
        {
          type: 'upload',
          folder: folder.name,
          files: options.decide || !goalWantsOneFile(goal) ? action.files : [chosen[0]!.name],
          ...(where ? { target: where } : {}),
          // Some sites show nothing at once: a replay must not take that for a failure.
          ...(effect.kind === 'page' ? { effect: 'page' as const } : {}),
        },
      );
    } catch (error) {
      const problem = errorMessage(error);
      // Say which files there are: small models repeat the same pattern otherwise.
      const names = /one file at a time/.test(problem)
        ? ` ${describeFiles(await folder.list().catch(() => []))}. Name one of them in files.`
        : '';
      refuse(`${problem}${names}`);
    }
  };

  /** Tell the user why the run is stuck and wait for what to do. False: nobody answered. */
  const askStuck = async (reason: string): Promise<boolean> => {
    if (!options.askUser || options.askWhenStuck === false || options.decide) return false;
    const question = `I am stuck: ${reason.replace(/[.\s]+$/, '')}. What should I do?`;
    const answer = await options.askUser(question, {
      options: [DONE_BY_USER],
      decline: 'Stop here',
    });
    if (answer === null || signal?.aborted) return false;
    told.push(maskDeep({ question: `Stuck: ${reason}`, answer }, secrets));
    // A fresh start from here, with as many actions again.
    refusedRepeats = 0;
    repeats = 0;
    tries.clear();
    choices.clear();
    circlesFrom = history.length + 1;
    limit = step - offset + maxSteps;
    record({ description: 'Ask what to do', ok: true, message: `The user answered: ${answer}` });
    return true;
  };

  /**
   * A site that refuses is not insisted on. If it asks for a short wait, wait that long and load
   * the page once more; otherwise, or if it refuses again, return why the run has to end.
   */
  const heedRefusal = async (page: PageSnapshot): Promise<string | null> => {
    const look = () => driver.refusal?.().catch(() => null) ?? Promise.resolve(null);
    let refusal = await look();
    if (!refusal || passed.has(refusal.id)) return null;
    const host = hostOf(page.url);
    const wait = refusal.retryAfterMs;
    if (
      refusal.status !== 403 &&
      refusal.reloadable &&
      wait !== undefined &&
      wait <= MAX_SITE_WAIT_MS &&
      !waitedFor.has(host)
    ) {
      waitedFor.add(host);
      announce('Pause asked by the site', true, `${host} asks to wait ${duration(wait)}: waiting`);
      await pause(Math.max(1000, wait), signal);
      if (signal?.aborted) return null;
      await driver.navigate(page.url);
      refusal = await look();
      if (!refusal) return null;
    }
    if (refusal.status === 403) {
      // A full page with a 403 is one this visitor may not open, not a site that refuses them.
      if (page.elements.size >= SMALL_PAGE) return null;
      const reason = `${host} refused to show this page (error 403)`;
      if (!(await askStuck(reason))) return reason;
      passed.add(refusal.id);
      return null;
    }
    const later = refusal.retryAfterMs
      ? ` It asks to come back in ${duration(refusal.retryAfterMs)}.`
      : ' Try again later.';
    return refusal.status === 429
      ? `${host} received too many requests and refuses more for now (error 429).${later}`
      : `${host} is not available for now (error 503).${later}`;
  };

  try {
    for (;;) {
      if (step - offset >= limit) {
        if (!(await askStuck(`I used ${limit} actions without finishing`))) break;
      }
      if (signal?.aborted) return finish('stopped', 'Stopped by the user');
      if (options.checkpoint) {
        await options.checkpoint();
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
      }
      step += 1;
      emit({ type: 'thinking', step });

      const pageUrl = refuseCookies || accounts ? await driver.currentUrl().catch(() => '') : '';
      // Scripts often add banners and forms after the page: give a new page a moment to show them.
      const waitMs = pageUrl !== lastPageUrl ? 800 : 0;
      lastPageUrl = pageUrl;
      // Only web pages have cookie banners (not a blank tab or the app's own pages).
      if (refuseCookies && /^https?:/i.test(pageUrl)) {
        const refusal = await refuseCookies({ waitMs }).catch(() => null);
        if (refusal) {
          const message = `Refused optional cookies: clicked "${refusal.label}"`;
          announce(
            'Cookie banner (handled by the browser)',
            true,
            message,
            `${message}; the banner is closed`,
          );
        }
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
      }
      if (accounts) {
        const justSignedIn = await signInIfAsked(pageUrl, waitMs);
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        if (justSignedIn) await resumeHeading();
      }
      await passSignInPage();
      // Whatever was in the way is dealt with: from here on, the run goes where it wants.
      heading = undefined;
      if (signal?.aborted) return finish('stopped', 'Stopped by the user');

      let seen = await driver.snapshot();
      // Proving that a person is there is for that person: hand the page over, and wait.
      while (!notChecks.has(hostOf(seen.url)) && showsHumanCheck(seen)) {
        const answer =
          (await options.askUser?.(
            `${hostOf(seen.url)} wants to check that you are human. Please do it in the browser, then come back here.`,
            { options: [DONE_BY_USER, NOT_A_CHECK], handoff: true, decline: 'Stop here' },
          )) ?? null;
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        if (answer === null) {
          return finish(
            'failed',
            'The site wants to check that you are human: only you can do that',
          );
        }
        if (answer === NOT_A_CHECK) notChecks.add(hostOf(seen.url));
        else announce('Human check', true, 'You completed the check of the site');
        // Some sites leave the status of the check on the page that follows it.
        const answered = await driver.refusal?.().catch(() => null);
        if (answered) passed.add(answered.id);
        seen = await driver.snapshot();
      }
      const waits = waitedFor.size;
      const refused = await heedRefusal(seen);
      if (signal?.aborted) return finish('stopped', 'Stopped by the user');
      if (refused) return finish('refused', refused);
      if (waitedFor.size > waits) seen = await driver.snapshot();
      let decided: Action | null | undefined;
      if (options.decide) {
        let next = await options.decide(seen, history.at(-1));
        while (next === 'wait') {
          await new Promise((resolve) => setTimeout(resolve, 400));
          if (signal?.aborted) return finish('stopped', 'Stopped by the user');
          seen = await driver.snapshot();
          next = await options.decide(seen, history.at(-1));
        }
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        decided = next;
        if (decided === null) return finish('failed', 'The page is not as it was');
      }
      // What the model reads: a page that shows a secret (a text field, an echo) shows its placeholder.
      const snapshot = {
        ...seen,
        text: maskSecrets(seen.text, secrets),
        title: maskSecrets(seen.title, secrets),
        url: maskSecrets(seen.url, secrets),
      };
      const account = accounts?.find(seen.url, goal);
      const place = placeOf(seen.url);
      if (
        repeats >= REPEAT_STOP ||
        refusedRepeats >= REFUSED_REPEATS_STOP ||
        (!options.decide && goesInCircles(history.slice(circlesFrom)))
      ) {
        const reason = 'The agent kept repeating the same action without progress';
        if (await askStuck(reason)) continue;
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        return finish('failed', reason);
      }
      if (repeats >= REPEAT_NUDGE) {
        note =
          'You repeated the same action several times without progress. Do something different, or reply done or fail.';
      }

      const fileFields =
        folders.length > 0 ? await driver.fileFields?.().catch(() => 0) : undefined;
      if (!options.askUser) choices.close('ask_user', '*', 'nobody can answer');
      const schema = {
        name: 'decision',
        schema: decisionJsonSchema({
          gesture: Boolean(hands),
          files: folders.length > 0,
          ...choices.schema(seen.elements, place, provider.exactSchema ?? false),
        }),
      };
      const askModel = () =>
        chatJson<Decision>(
          provider,
          {
            messages: renderTurn({
              goal,
              page: snapshot.text,
              location: `${snapshot.title || '(untitled)'} — ${snapshot.url}`,
              elementCount: snapshot.elements.size,
              truncated: (snapshot.omittedLines ?? 0) > 0,
              history,
              told,
              note,
              gesture: Boolean(hands),
              unavailable: choices.unavailable(place),
              folders: folders.map((f) => f.name),
              ...(fileFields ? { fileFields } : {}),
              ...(options.step ? { step: options.step } : {}),
              ...(accounts && account
                ? {
                    account: accountHint(
                      account,
                      byHand.has(hostOf(seen.url))
                        ? 'signed-in'
                        : declinedSignIn(told, hostOf(seen.url))
                          ? 'refused'
                          : accounts.status(account.id),
                    ),
                  }
                : {}),
              secrets: offered.map((secret) => ({
                name: secret.name,
                ...(secret.site ? { site: secret.site } : {}),
              })),
            }),
            jsonSchema: schema,
            maxTokens: 400,
            ...(options.temperature ? { temperature: options.temperature } : {}),
            ...(signal ? { signal } : {}),
          },
          (raw) => {
            const parsed = decisionSchema.safeParse(raw);
            return parsed.success
              ? { ok: true, value: parsed.data }
              : {
                  ok: false,
                  error: parsed.error.issues
                    .map((i) => `${i.path.join('.')}: ${i.message}`)
                    .join('; '),
                };
          },
        );
      const { value, responses } = decided
        ? { value: { progress: '', thought: '', action: decided }, responses: [] }
        : await askModel();
      note = undefined;
      for (const r of responses)
        tokens += (r.usage?.promptTokens ?? 0) + (r.usage?.completionTokens ?? 0);
      if (signal?.aborted) return finish('stopped', 'Stopped by the user');

      const { action, thought } = value;
      const ref = 'ref' in action ? action.ref : undefined;
      const target = ref === undefined ? undefined : driver.element(ref);
      const description = describeAction(action, target);
      emit({ type: 'decision', step, thought, action, description });

      // "Done: it cannot be done" is giving up, whatever the model calls it.
      const gaveUp =
        action.type === 'fail'
          ? action.reason
          : action.type === 'done' && !decided && doneMeansFailed(goal, action.result)
            ? action.result
            : undefined;
      if (gaveUp !== undefined) {
        const refused = /^The user refused|^No answer/.test(history.at(-1)?.message ?? '');
        if (!lookedTwice && !refused && step - offset < limit) {
          // Small models give up on the first page that does not show what they look for.
          lookedTwice = true;
          record({
            description,
            ok: false,
            message:
              'Look further before giving up: open the section that could contain it, use the search box of the site, scroll, or go back to the home page. If something is missing that only the user knows, use ask_user. Reply fail again only if none of these can work.',
          });
          continue;
        }
        if (!refused && (await askStuck(gaveUp))) continue;
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        return finish('failed', gaveUp);
      }

      // Servers that do not hold the model to the schema can still answer with a closed action.
      const closed = decided ? undefined : choices.whyClosed(action.type, place);
      if (closed) {
        refusedRepeats += 1;
        record({ description, ok: false, message: `Not done: ${closed}. Do something else.` });
        continue;
      }

      switch (action.type) {
        case 'done': {
          // Nothing can be finished from a sign-in page the user chose not to pass.
          const host = hostOf(seen.url);
          if (
            !decided &&
            !signsInItself &&
            declinedSignIn(told, host) &&
            (await driver.onSignInPage?.().catch(() => false))
          ) {
            return finish('failed', `${host} asks to sign in before going further`);
          }
          if (!decided && !options.step && folders.length > 0 && !uploaded && goalUploads(goal)) {
            if (askedToUpload) return finish('failed', 'No file was given to the site');
            askedToUpload = true;
            record({
              description,
              ok: false,
              message:
                'Not accepted: no file was given to the page yet. Open the page that takes files, then use upload.',
            });
            continue;
          }
          const button = decided || askedToSend ? undefined : unsentForm(goal, history, seen);
          if (!button) return finish('done', action.result);
          askedToSend = true;
          record({
            description,
            ok: false,
            message: `Not accepted yet: the fields were filled in, but "${button}" was not pressed, so nothing is saved or sent. Press it if the goal needs it; otherwise reply done again.`,
          });
          continue;
        }
        case 'ask_user': {
          const before = told.find((t) => sameQuestion(t.question, action.question));
          if (before) {
            refusedRepeats += 1;
            choices.close('ask_user', place, 'the user already answered: act on the answer');
            record({
              description,
              ok: false,
              message: `Not asked again: the user already answered "${before.answer}". Act on it.`,
            });
            continue;
          }
          // One question at a time: act on the answer before asking anything else.
          choices.close('ask_user', place, 'the user already answered: act on the answer');
          const answer =
            (await options.askUser?.(
              action.question,
              action.options?.length ? { options: action.options } : {},
            )) ?? null;
          if (answer !== null) {
            told.push(maskDeep({ question: action.question, answer }, secrets));
          } else {
            choices.close('ask_user', '*', 'the user does not answer');
          }
          record({
            description,
            ok: answer !== null,
            message:
              answer === null
                ? 'No answer from the user. Do not ask again: decide by yourself, or find another way.'
                : `The user answered: ${answer}`,
          });
          continue;
        }
        case 'extract': {
          // A page too long to show is searched whole, for the parts that match the request.
          const whole =
            (snapshot.omittedLines ?? 0) > 0
              ? await driver.pageText?.().catch(() => undefined)
              : undefined;
          const text = whole
            ? `Page: ${snapshot.title} — ${snapshot.url}\n${maskSecrets(
                relevantPassages(whole, `${action.instruction} ${goal}`, EXTRACT_CHARS),
                secrets,
              )}`
            : snapshot.text;
          const response = await provider.chat({
            messages: renderExtraction(action.instruction, text, detectLanguage(goal)),
            maxTokens: 300,
            ...(signal ? { signal } : {}),
          });
          tokens += (response.usage?.promptTokens ?? 0) + (response.usage?.completionTokens ?? 0);
          record({ description, ok: true, message: `Found: ${response.content.trim()}` });
          continue;
        }
      }

      if (action.type === 'gesture') {
        if (!hands || !surface) {
          record({
            description,
            ok: false,
            message: 'No mouse model is running: use click, type or select',
          });
          continue;
        }
        // An instruction that names something irreversible is approved up front, like a click.
        const gate = gateFor(
          { type: 'click', ref: 0 },
          { target: { role: 'button', name: action.instruction } },
        );
        let approved = false;
        if (gate) {
          emit({ type: 'gate', step, gate, description });
          approved = await options.confirm({ gate, action, description });
          if (signal?.aborted) return finish('stopped', 'Stopped by the user');
          if (!approved) {
            record({
              description,
              ok: false,
              message: 'The user refused this action. Do not try it again.',
            });
            continue;
          }
        }
        const before = await driver.currentUrl().catch(() => '');
        const result = await hands.perform(action.instruction, surface, {
          ...(signal ? { signal } : {}),
          checkPress: pressGuard(surface, {
            approved,
            ...(options.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
          }),
        });
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        const after = await driver.currentUrl().catch(() => '');
        let change: string;
        if (after && after !== before) {
          change = ` → the page is now ${after}`;
        } else {
          // Small models miss what a gesture changed: say which text appeared ("Delivered!").
          const appeared = await driver
            .snapshot()
            .then((next) => newPageText(snapshot.text, maskSecrets(next.text, secrets)))
            .catch(() => []);
          change =
            appeared.length > 0
              ? ` → same address; the page now shows: ${appeared.map((t) => `"${t}"`).join(', ')}`
              : ' → same address; the page text did not change';
        }
        const ok = gestureSucceeded(result);
        record(
          { description, ok, message: `${result.message}${change}` },
          ok ? { type: 'model', description } : null,
        );
        continue;
      }

      if (action.type === 'list_files' || action.type === 'read_file' || action.type === 'upload') {
        await useFolder(action, target, seen, snapshot.text, description);
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        continue;
      }

      if (!isBrowserAction(action)) continue;

      // Files of this PC and scripts are not web pages: neither the model nor a value may open one.
      if (
        action.type === 'navigate' &&
        /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(action.url.trim()) &&
        !/^(https?:|about:blank)/i.test(action.url.trim())
      ) {
        record({ description, ok: false, message: 'Not done: only web addresses can be opened' });
        continue;
      }
      if (ref !== undefined && !target) {
        record({ description, ok: false, message: `There is no element [${ref}] on this page` });
        continue;
      }
      // An action that keeps leading back to the same page is not run again and again.
      const attempt = `${description} on ${snapshot.url} ${pageKey(snapshot.text)}`;
      const tried = tries.get(attempt) ?? 0;
      if (tried >= SAME_PAGE_TRIES) {
        refusedRepeats += 1;
        record({
          description,
          ok: false,
          message: `Not done: this same action already ran ${tried} times on this same page. Choose a different action, or reply done if the goal is already achieved.`,
        });
        continue;
      }
      tries.set(attempt, tried + 1);

      const corrected = correctAction(action, target);
      if (corrected.kind !== 'run') {
        const recorded =
          corrected.kind === 'nothing' && target
            ? recordAction({ type: 'click', ref: target.ref }, target, seen.elements)
            : null;
        record(
          { description, ok: corrected.kind === 'nothing', message: corrected.message },
          recorded?.type === 'click' && target?.checked !== undefined
            ? { ...recorded, checked: target.checked, effect: 'none' }
            : null,
        );
        continue;
      }

      // Secrets: fill the placeholders on the secret's own site, after the user allows any secret
      // that has no site. The action and its description keep the placeholder.
      let toRun = corrected.action;
      if (toRun.type === 'type' && secretNames(toRun.text).length > 0) {
        const pageAddress = await driver.currentUrl().catch(() => '');
        const fill = fillSecrets(toRun.text, offered, pageAddress);
        if (!fill.ok) {
          record({ description, ok: false, message: fill.message });
          continue;
        }
        let refused = false;
        for (const secret of fill.unrestricted) {
          const secretGate: Gate = {
            kind: 'secret',
            reason: `The secret "${secret.name}" has no site set. Type it on ${hostOf(pageAddress)}?`,
          };
          emit({ type: 'gate', step, gate: secretGate, description });
          if (!(await options.confirm({ gate: secretGate, action, description }))) refused = true;
          if (signal?.aborted) return finish('stopped', 'Stopped by the user');
          if (refused) break;
        }
        if (refused) {
          record({
            description,
            ok: false,
            message: 'The user refused to type this secret here. Do not try it again.',
          });
          continue;
        }
        toRun = { ...toRun, text: fill.text };
      }

      if (corrected.action.type === 'click' && target && goalForbids(goal, target)) {
        choices.drop(target, place);
        record({
          description,
          ok: false,
          message: `Not done: the goal says not to do this. Leave ${nameOf(target)} alone; if the rest is done, reply done.`,
        });
        continue;
      }

      const gate = gateFor(corrected.action, {
        ...(target ? { target } : {}),
        ...(options.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
      });
      if (target) await driver.highlight(target.ref).catch(() => undefined);
      if (gate) {
        emit({ type: 'gate', step, gate, description });
        const allowed = await options.confirm({ gate, action, description });
        if (signal?.aborted) return finish('stopped', 'Stopped by the user');
        if (!allowed) {
          await driver.highlight(null).catch(() => undefined);
          record({
            description,
            ok: false,
            message: 'The user refused this action. Do not try it again.',
          });
          continue;
        }
      } else if (target) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }

      const before = await driver.currentUrl().catch(() => '');
      const outcome = await executeAction(driver, toRun, {
        refuseFilePicker: true,
      });
      await driver.highlight(null).catch(() => undefined);
      if (action.type === 'navigate') {
        const missing = await leaveMissingPage(action.url, before, outcome);
        const landed = await driver.currentUrl().catch(() => '');
        const sameplace = !missing && placeOf(landed) === place;
        // Opening the page it is on again is no progress: next time, it has to use the page.
        if (sameplace) {
          choices.close('navigate', place, `${action.url} leads back to this same page`);
        }
        if (!missing && outcome.ok) {
          const asked = normalizeUrl(action.url);
          heading = isSignInAddress(asked) ? returnAddress(asked) : asked;
        }
        const ok = outcome.ok && !missing && !sameplace;
        record(
          {
            description,
            ok,
            message:
              missing ??
              (sameplace
                ? 'This address leads back to this same page. Use what the page shows instead'
                : outcome.message),
          },
          ok ? { type: 'navigate', url: action.url, effect: 'page' } : null,
        );
        continue;
      }
      // Tell the model what changed: small models often miss that a click opened something.
      const effect =
        outcome.ok && action.type !== 'scroll' && action.type !== 'wait'
          ? await effectOf(before, snapshot.text)
          : undefined;
      if (action.type === 'scroll' && !outcome.ok) {
        choices.close('scroll', place, `the page does not scroll further ${action.direction}`);
      } else if (effect?.kind !== 'none' && outcome.ok) {
        choices.reopen('scroll', 'ask_user');
      }
      if (target && toRun.type === 'click') {
        choices.pressed(target, place, outcome.ok && effect?.kind !== 'none');
        if (folders.length > 0 && /asks for files of this PC/.test(outcome.message)) {
          choices.drop(target, place);
          outcome.message = `This is the button that takes files, and a click cannot choose them. Use upload with ref ${target.ref} and the folder "${folders[0]!.name}"`;
        }
      }
      const how =
        toRun.type === 'click' && action.type !== 'click' ? `Clicked ${nameOf(target!)}` : '';
      const kind = effect ? { effect: effect.kind } : {};
      const recorded: RecordedAction = recordAction(corrected.action, target, seen.elements) ?? {
        type: 'model',
        description,
      };
      record(
        {
          description,
          ok: outcome.ok,
          message: `${how || outcome.message}${effect ? ` → ${effect.text}` : ''}`,
          ...kind,
        },
        outcome.ok ? { ...recorded, ...kind } : null,
      );
    }
    return finish('max-steps', `Stopped after ${maxSteps} steps without finishing`);
  } catch (error) {
    if (signal?.aborted) return finish('stopped', 'Stopped by the user');
    return finish('error', errorMessage(error));
  }
}

const SEND_BUTTON =
  /^(save|submit|send|create|sign up|register|apply|confirm|update|continue|enregistrer|envoyer|valider|créer|s'inscrire|confirmer|appliquer|continuer)\b/i;
const KEEP_UNSENT =
  /\b(do not|don't|without|ne|sans)\b.{0,20}\b(submit|send|sav|creat|envoy|valid|enregistr|soumet|créer)/i;

/**
 * The button that would send a form whose fields were the last thing changed, if there is one:
 * small models fill in a form and say that they are done. Not when the goal says to leave it.
 */
function unsentForm(
  goal: string,
  history: readonly HistoryEntry[],
  page: PageSnapshot,
): string | undefined {
  const last = history.at(-1);
  if (!last?.ok || last.effect !== 'change' || !/^(Type|Choose) /.test(last.description)) {
    return undefined;
  }
  if (KEEP_UNSENT.test(goal)) return undefined;
  return [...page.elements.values()].find((e) => e.role === 'button' && SEND_BUTTON.test(e.name))
    ?.name;
}

/** The same question, give or take its punctuation and case. */
function sameQuestion(a: string, b: string): boolean {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(' ') ?? '';
  return plain(a) === plain(b);
}

/** Wait, or less if the user stops the run. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal?.addEventListener('abort', end);
  });
}

/** "45 s", "12 min" or "3 h". */
function duration(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 120) return `${seconds} s`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 120 ? `${minutes} min` : `${Math.ceil(minutes / 60)} h`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url || 'this page';
  }
}

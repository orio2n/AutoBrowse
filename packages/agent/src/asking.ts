import type { PageSnapshot } from '@autobrowse/browser';
import { asksForInformation } from './recording';

/**
 * When the agent turns to the user (ADR-017): to choose, when it is stuck, and for what only a
 * person may do. A question costs the user a moment; a wrong guess or an early "done" costs a run.
 */

export interface AskDetails {
  /** Answers offered as buttons. The user can always type another one. */
  options?: string[];
  /** Something for the user to do in the browser, rather than a question. */
  handoff?: boolean;
  /** What not answering does, for its button. */
  decline?: string;
}

export type AskUser = (question: string, details?: AskDetails) => Promise<string | null>;

/** What the user said during a run. It stays in the prompt until the end, like the goal. */
export interface UserAnswer {
  question: string;
  answer: string;
}

export const DONE_BY_USER = 'I did it in the browser, go on';
export const NOT_A_CHECK = 'This is not a check, go on';

const HUMAN_CHECK =
  /\b(i(['’]?m| am) (a )?human|(i['’]?m |i am )?not a robot|(verify|confirm|prove)( that)? you(['’]re| are) (a )?(human|not a robot)|press (and|&) hold|captcha|je (ne )?suis (pas un robot|humain)|vérifiez que vous êtes humain)\b/i;
/** A page with fewer controls than this, whose text speaks of a check, is that check. */
export const SMALL_PAGE = 25;

/**
 * Whether the page asks to prove that a person is there. Answering it for the user is a non-goal:
 * the agent stops and hands the page over.
 */
export function showsHumanCheck(page: PageSnapshot): boolean {
  const controls = [...page.elements.values()];
  if (controls.some((e) => e.role !== 'link' && HUMAN_CHECK.test(e.name))) return true;
  return controls.length < SMALL_PAGE && HUMAN_CHECK.test(page.text);
}

const CANNOT =
  /\b(can(no|['’])t|could(n['’]t| not)|unable to|impossible|not possible|no (option|way) to|(was|were|is|are) not (found|available|achieved|completed)|does(n['’]t| not) (provide|offer|allow|exist))\b|\b(ne peu(t|x) pas|n['’]a pas pu|impossible|introuvable|pas (possible|disponible))\b/i;

/** Small models say "done" when they mean "I could not". */
export function doneMeansFailed(goal: string, result: string): boolean {
  return !asksForInformation(goal) && CANNOT.test(result);
}

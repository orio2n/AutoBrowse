import type { PointerSurface } from '@autobrowse/browser';
import { gateFor, isUrlAllowed, type Gate } from './gates';

/**
 * "Hands": a mouse model (Dexter-1) the planner can hand one precise mouse task to, through the
 * `gesture` action. The agent only knows this interface; the Dexter client implements it.
 */

export interface PressCheck {
  allow: boolean;
  label?: string;
  reason?: string;
}

export interface HandsOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Called before every button press; a refusal ends the gesture before the press happens. */
  checkPress?: (press: { x: number; y: number; button: 'left' | 'right' }) => Promise<PressCheck>;
}

export interface HandsResult {
  how: 'released' | 'complete' | 'impossible' | 'timed-out' | 'stopped' | 'blocked' | 'failed';
  message: string;
  presses: {
    point: { x: number; y: number };
    button: 'left' | 'right';
    releasedAt?: { x: number; y: number };
    label?: string;
  }[];
  seconds: number;
}

export interface Hands {
  readonly name: string;
  perform(
    instruction: string,
    surface: PointerSurface,
    options: HandsOptions,
  ): Promise<HandsResult>;
}

/**
 * Lines of page text that appeared since `before`: small models often miss what a gesture
 * changed, so the outcome says it ("Delivered!"). Element numbers are ignored, they shift.
 */
export function newPageText(before: string, after: string, max = 3): string[] {
  const strip = (line: string) => line.trim().replace(/^\[\d+\]\s*/, '');
  const seen = new Set(before.split('\n').map(strip));
  const out: string[] = [];
  for (const line of after.split('\n').map(strip)) {
    const text = /"(.+)"/.exec(line)?.[1];
    if (!text || seen.has(line) || out.includes(text)) continue;
    out.push(text.length > 80 ? `${text.slice(0, 79)}…` : text);
    if (out.length >= max) break;
  }
  return out;
}

/** Whether a gesture counts as success for the run log. */
export function gestureSucceeded(result: HandsResult): boolean {
  if (result.how === 'released') return true;
  if (result.how === 'complete') return true;
  // Scrolling and hovering end on time rather than on a release.
  return result.how === 'timed-out' && result.presses.length === 0;
}

/**
 * The same safety gates as a click, applied to every press of the mouse model: it can never press
 * something irreversible, a download or an off-allowlist link unless the user approved the gesture.
 */
export function pressGuard(
  surface: PointerSurface,
  options: { approved: boolean; allowedDomains?: readonly string[] },
): (press: { x: number; y: number; button: 'left' | 'right' }) => Promise<PressCheck> {
  return async ({ x, y }) => {
    const target = await surface.describePoint(x, y).catch(() => null);
    if (!target) return { allow: true };
    const label = `${target.role}${target.name ? ` "${target.name}"` : ''}`;
    let gate: Gate | null = gateFor({ type: 'click', ref: 0 }, { target });
    if (!gate && target.href && !isUrlAllowed(target.href, options.allowedDomains)) {
      gate = {
        kind: 'off-allowlist',
        reason: `${target.href} is outside the sites this plan may visit`,
      };
    }
    if (!gate || options.approved) return { allow: true, label };
    return {
      allow: false,
      label,
      reason: `pressing ${label} needs the user's approval (${gate.reason}); use click on its [number] instead`,
    };
  };
}

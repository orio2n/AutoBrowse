import type { ActionsMessage, PlayNumbers, Rect, Row, ServerConfig } from './protocol';

/**
 * Turns the chunks of mouse states Dexter sends into mouse commands, one per control frame, and
 * decides when to ask for the next chunk. A port of the reference client's `StepPlayer`,
 * `MousePolicy` and `CursorExecutor` (`vla_client/session.py`, `screen.py`), kept free of I/O so it
 * can be tested frame by frame.
 */

/** A point in the page, in CSS pixels of the viewport. */
export interface Point {
  x: number;
  y: number;
}

export interface MouseCommand extends Point {
  left: boolean;
  right: boolean;
  /** Wheel lines, positive away from the user (scroll up), as on Windows. */
  scrollTicks: number;
  /** A button went down with this command. */
  pressed: 'left' | 'right' | null;
}

export type EndHow = 'released' | 'complete' | 'impossible';

interface Step {
  start: number;
  message: ActionsMessage;
}

const stepEnd = (step: Step) => step.start + step.message.rows.length;

const DOUBLE_PRESS = 2;

/** Two presses of one button inside one chunk: a double click, which must not be cut in half. */
export function pressesTwice(rows: readonly Row[], threshold = 0.5): boolean {
  for (const column of [2, 3] as const) {
    let presses = 0;
    let before = false;
    for (const row of rows) {
      const down = row[column] >= threshold;
      if (down && !before) presses += 1;
      before = down;
    }
    if (presses >= DOUBLE_PRESS) return true;
  }
  return false;
}

function nextRequest(step: Step): number {
  if (pressesTwice(step.message.rows)) return stepEnd(step);
  const offset = step.message.first_frame_id - step.message.read_frame_id;
  return step.start + Math.max(1, step.message.rows.length - offset);
}

/** Normalized [0, 1] coordinates in `rect` to a pixel inside it. */
export function normToPoint(x: number, y: number, rect: Rect): Point {
  const clamp = (v: number) => Math.min(Math.max(v, 0), 1);
  return {
    x: Math.min(Math.round(rect.x + clamp(x) * rect.w), rect.x + rect.w - 1),
    y: Math.min(Math.round(rect.y + clamp(y) * rect.h), rect.y + rect.h - 1),
  };
}

export function pointToNorm(point: Point, rect: Rect): [number, number] {
  const clamp = (v: number) => Math.min(Math.max(v, 0), 1);
  return [clamp((point.x - rect.x) / rect.w), clamp((point.y - rect.y) / rect.h)];
}

export interface PlayerOptions {
  /** End once the model reports the step complete or impossible (after that chunk plays). */
  endOnStatus?: boolean;
  /** End once a held button is released (after that chunk plays). */
  endOnRelease?: boolean;
}

export class StepPlayer {
  /** Every button press, with where the button went up again (a drag when it moved). */
  readonly presses: { point: Point; button: 'left' | 'right'; releasedAt?: Point }[] = [];
  readonly scrolls: { point: Point; ticks: number }[] = [];
  private readonly play: PlayNumbers;
  private readonly requestStride: number;
  private steps: Step[] = [];
  private lastRequestFrame: number | null = null;
  private awaitingStep = false;
  private requestAfter = 0;
  private lastObservedFrame = -1;
  private lastTickedFrame = -1;
  private leftDown = false;
  private rightDown = false;
  private scrollAccumulator = 0;
  private unreportedScroll = 0;
  private heldNorm: [number, number] | null = null;
  private ending: { how: EndHow; frame: number } | null = null;
  private commanded: Point | null = null;

  constructor(
    config: ServerConfig,
    private readonly rect: Rect,
    private readonly options: PlayerOptions = { endOnStatus: true, endOnRelease: true },
  ) {
    if (config.combine.name !== 'play_steps' || !config.image_schedule.image_on_every_capture) {
      throw new Error('This Dexter server runs a model AutoBrowse cannot play (not a step model)');
    }
    this.play = config.play;
    this.requestStride = config.image_schedule.request_stride;
  }

  get holding(): boolean {
    return this.leftDown || this.rightDown;
  }

  get acted(): boolean {
    return this.presses.length > 0 || this.scrolls.length > 0;
  }

  /** Queue a chunk right after the ones still playing. */
  takeStep(message: ActionsMessage, frame: number): void {
    const start = Math.max(frame, ...this.steps.map(stepEnd));
    const step = { start, message };
    this.steps = [...this.steps.filter((kept) => stepEnd(kept) > frame), step];
    this.awaitingStep = false;
    this.requestAfter = nextRequest(step);
    if (this.ending === null && this.options.endOnStatus && message.step_status !== 'none') {
      this.ending = { how: message.step_status, frame: stepEnd(step) };
    }
  }

  /** Commands for every frame since the last tick: missed frames only when they carry input. */
  tick(frame: number): MouseCommand[] {
    if (frame <= this.lastTickedFrame) return [];
    const commands: MouseCommand[] = [];
    for (let missed = this.lastTickedFrame + 1; missed < frame; missed += 1) {
      const row = this.rowAt(missed);
      if (row && this.hasInput(row)) commands.push(this.decide(row, missed));
    }
    this.lastTickedFrame = frame;
    const row = this.rowAt(frame);
    if (row) commands.push(this.decide(row, frame));
    return commands;
  }

  /** The state to report with the observation of `frame`, and whether to ask for a new chunk. */
  observe(
    frame: number,
    position: Point,
  ): { state: [number, number, number, number, number]; request: boolean } {
    if (frame <= this.lastObservedFrame) {
      throw new Error(`frame ${frame} is not after frame ${this.lastObservedFrame}`);
    }
    this.lastObservedFrame = frame;
    const request = this.requestDue(frame);
    if (request) {
      this.lastRequestFrame = frame;
      this.awaitingStep = true;
    }
    const [x, y] = pointToNorm(position, this.rect);
    const scroll = this.unreportedScroll;
    this.unreportedScroll = 0;
    return { state: [x, y, this.leftDown ? 1 : 0, this.rightDown ? 1 : 0, scroll], request };
  }

  /** How the gesture ended, once the chunk that ended it has played. */
  ended(frame: number): EndHow | null {
    return this.ending && frame + 1 >= this.ending.frame ? this.ending.how : null;
  }

  /** A command that lets go of any held button, for teardown. */
  releaseCommand(): MouseCommand | null {
    if (!this.holding || !this.commanded) return null;
    this.leftDown = false;
    this.rightDown = false;
    return { ...this.commanded, left: false, right: false, scrollTicks: 0, pressed: null };
  }

  private requestDue(frame: number): boolean {
    if (this.ending) return false;
    if (this.lastRequestFrame === null) return true;
    return (
      !this.awaitingStep &&
      frame >= this.requestAfter &&
      frame - this.lastRequestFrame >= this.requestStride
    );
  }

  private rowAt(frame: number): Row | undefined {
    const step = this.steps.find((s) => s.start <= frame && frame < stepEnd(s));
    return step ? step.message.rows[frame - step.start] : undefined;
  }

  private wanted(row: Row) {
    const scrolls = Math.abs(row[4]) >= this.play.scroll_threshold;
    return {
      left: row[2] > this.play.button_threshold,
      right: row[3] > this.play.button_threshold,
      scroll: scrolls ? row[4] : 0,
    };
  }

  private hasInput(row: Row): boolean {
    const wanted = this.wanted(row);
    return this.holding || wanted.left || wanted.right || wanted.scroll !== 0;
  }

  private decide(row: Row, frame: number): MouseCommand {
    const wanted = this.wanted(row);
    const released = (this.leftDown && !wanted.left) || (this.rightDown && !wanted.right);
    const pressed =
      wanted.left && !this.leftDown ? 'left' : wanted.right && !this.rightDown ? 'right' : null;
    this.leftDown = wanted.left;
    this.rightDown = wanted.right;
    this.scrollAccumulator += wanted.scroll * this.play.scroll_gain;
    const scrollTicks = Math.trunc(this.scrollAccumulator) || 0; // never -0
    this.scrollAccumulator -= scrollTicks;
    if (Math.abs(wanted.scroll) > Math.abs(this.unreportedScroll))
      this.unreportedScroll = wanted.scroll;

    // Cursor deadzone: small moves keep the held position, so the pointer does not tremble.
    const planned: [number, number] = [row[0], row[1]];
    const radius = this.play.cursor_deadzone;
    if (
      radius === 0 ||
      this.heldNorm === null ||
      (planned[0] - this.heldNorm[0]) ** 2 + (planned[1] - this.heldNorm[1]) ** 2 >= radius * radius
    ) {
      this.heldNorm = planned;
    }
    // A release happens where the button went down's last commanded point, as in the reference.
    const point =
      released && this.commanded ? this.commanded : normToPoint(...this.heldNorm, this.rect);
    this.commanded = point;

    if (released) {
      const open = [...this.presses].reverse().find((p) => !p.releasedAt);
      if (open) open.releasedAt = point;
    }
    if (pressed) this.presses.push({ point, button: pressed });
    if (scrollTicks !== 0) this.scrolls.push({ point, ticks: scrollTicks });
    if (released && this.ending === null && this.options.endOnRelease) {
      const step = this.steps.find((s) => s.start <= frame && frame < stepEnd(s));
      this.ending = { how: 'released', frame: step ? stepEnd(step) : frame + 1 };
    }
    return { ...point, left: wanted.left, right: wanted.right, scrollTicks, pressed };
  }
}

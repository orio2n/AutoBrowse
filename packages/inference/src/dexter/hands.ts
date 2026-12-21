import { randomUUID } from 'node:crypto';
import { DexterConnection, type DexterConnectionOptions } from './connection';
import { StepPlayer, type EndHow, type MouseCommand, type Point } from './player';
import { JPEG_QUALITY, jpegSize, type Rect } from './protocol';

/**
 * Dexter-1 as the agent's "hands": the planner writes one short mouse instruction, Dexter watches
 * the embedded browser frame by frame and moves its pointer until the gesture is done. Frames come
 * from the page itself and the pointer goes through CDP input events, so the user's own cursor and
 * screen are never touched.
 */

/** What Dexter needs from a page. `CdpDriver` implements it. */
export interface GestureSurface {
  /** Size of the visible page in CSS pixels. */
  viewportSize(): Promise<{ width: number; height: number }>;
  /** A JPEG of `rect` (CSS pixels) that is exactly `rect.w` × `rect.h` pixels. */
  captureJpeg(rect: Rect, quality: number): Promise<Uint8Array>;
  /** Move the page's pointer and set its buttons; `wheelLines` > 0 scrolls up. */
  pointer(state: {
    x: number;
    y: number;
    left: boolean;
    right: boolean;
    wheelLines?: number;
  }): Promise<void>;
  /** Draw (or with null, remove) a visible pointer: Dexter was trained on frames that show one. */
  showCursor(point: Point | null): Promise<void>;
}

export interface PressCheck {
  /** Let the press happen. */
  allow: boolean;
  /** What is under the pointer, e.g. `button "Delete account"`, for the run log. */
  label?: string;
  /** Why the press was refused, for the planner. */
  reason?: string;
}

export interface GestureOptions {
  signal?: AbortSignal;
  /** Longest a gesture may run. Default 20 s. */
  timeoutMs?: number;
  /** Called before every button press; a refusal ends the gesture before the press. */
  checkPress?: (press: Point & { button: 'left' | 'right' }) => Promise<PressCheck>;
  /** Progress for the run view: chunks received and the latest model time. */
  onProgress?: (progress: { chunks: number; inferenceMs: number }) => void;
}

export type GestureHow = EndHow | 'timed-out' | 'stopped' | 'blocked' | 'failed';

export interface GestureResult {
  how: GestureHow;
  seconds: number;
  presses: { point: Point; button: 'left' | 'right'; releasedAt?: Point; label?: string }[];
  scrolls: { point: Point; ticks: number }[];
  chunks: number;
  /** Median model time per chunk, in milliseconds. */
  inferenceMs: number;
  /** Plain-language summary for the planner and the run log. */
  message: string;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const ANSWER_TIMEOUT_MS = 10_000;
/** Pixels per wheel line, as Chromium scrolls about 100 px per notch of 3 lines. */
export const WHEEL_LINE_PX = 40;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class DexterHands {
  readonly name = 'Dexter-1 0.8B';
  private connection: DexterConnection | null = null;
  private connecting: Promise<DexterConnection> | null = null;
  private view: { key: string; capture: Rect } | null = null;
  private readonly warmed = new Set<string>();
  private cursor: Point | null = null;
  private busy = false;

  constructor(private readonly options: DexterConnectionOptions) {}

  /** Connect now (the first gesture otherwise pays for it). */
  async connect(): Promise<void> {
    await this.link();
  }

  close(): void {
    this.connection?.close();
    this.connection = null;
    this.view = null;
  }

  async perform(
    instruction: string,
    surface: GestureSurface,
    options: GestureOptions = {},
  ): Promise<GestureResult> {
    if (this.busy) throw new Error('Dexter is already performing a gesture');
    this.busy = true;
    try {
      return await this.play(instruction.trim(), surface, options);
    } finally {
      this.busy = false;
    }
  }

  private async link(): Promise<DexterConnection> {
    if (this.connection?.isOpen) return this.connection;
    this.connection = null;
    this.view = null;
    this.connecting ??= DexterConnection.open(this.options).finally(() => {
      this.connecting = null;
    });
    this.connection = await this.connecting;
    return this.connection;
  }

  private async capture(connection: DexterConnection, surface: GestureSurface): Promise<Rect> {
    const { width, height } = await surface.viewportSize();
    const display = { x: 0, y: 0, w: Math.floor(width), h: Math.floor(height) };
    const key = `${display.w}x${display.h}`;
    if (this.view?.key !== key) {
      this.view = { key, capture: await connection.setView(display, display) };
    }
    return this.view.capture;
  }

  private async frame(surface: GestureSurface, capture: Rect): Promise<Uint8Array> {
    const jpeg = await surface.captureJpeg(capture, JPEG_QUALITY);
    const size = jpegSize(jpeg);
    if (!size || size.width !== capture.w || size.height !== capture.h) {
      throw new Error(
        `The page capture is ${size ? `${size.width}x${size.height}` : 'not a JPEG'}, Dexter needs ${capture.w}x${capture.h}`,
      );
    }
    return jpeg;
  }

  private async play(
    instruction: string,
    surface: GestureSurface,
    options: GestureOptions,
  ): Promise<GestureResult> {
    if (!instruction) throw new Error('A gesture needs an instruction');
    const connection = await this.link();
    const capture = await this.capture(connection, surface);
    const sizeKey = `${capture.w}x${capture.h}`;
    this.cursor ??= {
      x: capture.x + Math.round(capture.w / 2),
      y: capture.y + Math.round(capture.h / 2),
    };
    await surface.showCursor(this.cursor);
    let latest = await this.frame(surface, capture);
    if (!this.warmed.has(sizeKey)) {
      await connection.warmUp(latest);
      this.warmed.add(sizeKey);
    }

    const player = new StepPlayer(connection.config, capture);
    const sessionId = randomUUID().replaceAll('-', '');
    const hz = connection.config.control_hz;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const labels = new Map<number, string>();
    const inference: number[] = [];
    let chunks = 0;
    let capturing = true;
    let captureError: Error | null = null;

    await connection.beginSession(sessionId);
    connection.instruct(sessionId, instruction, 0);
    const started = performance.now();
    let lastAnswer = started;
    const elapsed = () => (performance.now() - started) / 1000;

    // Frames are captured up to once per control frame; each observation carries the newest one.
    // The sleep also yields to timers and I/O, even when a capture resolves at once.
    const captureLoop = (async () => {
      while (capturing) {
        const began = performance.now();
        try {
          latest = await this.frame(surface, capture);
        } catch (error) {
          captureError = error instanceof Error ? error : new Error(String(error));
          return;
        }
        await sleep(Math.max(0, 1000 / hz - (performance.now() - began)));
      }
    })();

    const apply = async (command: MouseCommand) => {
      await surface.pointer({
        x: command.x,
        y: command.y,
        left: command.left,
        right: command.right,
        ...(command.scrollTicks ? { wheelLines: command.scrollTicks } : {}),
      });
      if (command.x !== this.cursor?.x || command.y !== this.cursor?.y) {
        this.cursor = { x: command.x, y: command.y };
        await surface.showCursor(this.cursor);
      }
    };

    let how: GestureHow | null = null;
    let failure = '';
    let lastFrame = -1;
    try {
      while (how === null) {
        if (options.signal?.aborted) {
          how = 'stopped';
          break;
        }
        if (captureError) throw captureError;
        if (connection.failure) throw connection.failure;
        const frame = Math.floor(elapsed() * hz);
        if (frame > lastFrame) {
          lastFrame = frame;
          for (const message of connection.takeActions()) {
            if (message.session_id !== sessionId) continue;
            player.takeStep(message, frame);
            chunks += 1;
            inference.push(message.inference_ms);
            lastAnswer = performance.now();
            options.onProgress?.({ chunks, inferenceMs: message.inference_ms });
          }
          for (const command of player.tick(frame)) {
            if (command.pressed && options.checkPress) {
              const check = await options.checkPress({
                x: command.x,
                y: command.y,
                button: command.pressed,
              });
              if (check.label) labels.set(player.presses.length - 1, check.label);
              if (!check.allow) {
                player.presses.pop();
                how = 'blocked';
                failure = check.reason ?? 'the press was refused';
                break;
              }
            }
            await apply(command);
          }
          if (how !== null) break;
          const sample = player.observe(frame, this.cursor);
          connection.observe({
            session_id: sessionId,
            frame: latest,
            state: sample.state,
            frame_id: frame,
            t: elapsed(),
            request: sample.request,
          });
          how = player.ended(frame);
          if (how !== null) break;
          if (performance.now() - lastAnswer >= ANSWER_TIMEOUT_MS) {
            how = 'failed';
            failure = `Dexter gave no answer for ${ANSWER_TIMEOUT_MS / 1000} s`;
            break;
          }
          if (elapsed() * 1000 >= timeoutMs) {
            how = 'timed-out';
            break;
          }
        }
        const next = (lastFrame + 1) / hz - elapsed();
        await sleep(Math.max(1, next * 1000));
      }
    } catch (error) {
      how = 'failed';
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      capturing = false;
      await captureLoop;
      const release = player.releaseCommand();
      if (release) await apply(release).catch(() => undefined);
      if (connection.isOpen) await connection.endSession(sessionId).catch(() => undefined);
    }

    const presses = player.presses.map((press, i) => ({
      ...press,
      ...(labels.has(i) ? { label: labels.get(i)! } : {}),
    }));
    const result = {
      how,
      seconds: Math.round(elapsed() * 10) / 10,
      presses,
      scrolls: player.scrolls,
      chunks,
      inferenceMs: median(inference),
    };
    return { ...result, message: describeGesture(result, failure) };
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)]!);
}

function describeGesture(result: Omit<GestureResult, 'message'>, failure: string): string {
  const presses = result.presses.map((p) => {
    const what = p.label ?? `at (${p.point.x}, ${p.point.y})`;
    const end = p.releasedAt;
    // A press that moved before letting go is a drag: say where it ended, the planner needs it.
    if (end && Math.hypot(end.x - p.point.x, end.y - p.point.y) > 8) {
      return `dragged ${p.label ?? `from (${p.point.x}, ${p.point.y})`} to (${end.x}, ${end.y})`;
    }
    return `${p.button === 'right' ? 'right-' : ''}clicked ${what}`;
  });
  const lines = result.scrolls.reduce((sum, s) => sum + s.ticks, 0);
  const did = [
    ...presses,
    ...(lines !== 0 ? [`scrolled ${lines > 0 ? 'up' : 'down'} ${Math.abs(lines)} lines`] : []),
  ];
  const actions =
    did.length > 0 ? `Dexter ${did.join(', then ')}` : 'Dexter only moved the pointer';
  switch (result.how) {
    case 'released':
    case 'complete':
      return `${actions} (${result.seconds} s).`;
    case 'impossible':
      return `Dexter found this gesture impossible on this page. ${actions}.`;
    case 'timed-out':
      return `Dexter ran out of time after ${result.seconds} s. ${actions}.`;
    case 'stopped':
      return `Stopped. ${actions}.`;
    case 'blocked':
      return `Dexter was stopped before a press: ${failure}. ${actions}.`;
    case 'failed':
      return `The gesture failed: ${failure}. ${actions}.`;
  }
}

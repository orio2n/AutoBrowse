import { describe, expect, it } from 'vitest';
import { normToPoint, pointToNorm, pressesTwice, StepPlayer } from './player';
import type { ActionsMessage, Row, ServerConfig } from './protocol';

const config: ServerConfig = {
  protocol_version: 106,
  control_hz: 30,
  image_schedule: {
    request_stride: 4,
    images_per_request: 1,
    image_stride: 1,
    image_on_every_capture: true,
  },
  play: { button_threshold: 0.5, cursor_deadzone: 0, scroll_threshold: 0.5, scroll_gain: 1 },
  combine: { name: 'play_steps', numbers: {} },
  allowed_features: [],
};
const rect = { x: 0, y: 0, w: 1000, h: 500 };

const chunk = (
  rows: Row[],
  readFrame: number,
  status: ActionsMessage['step_status'] = 'none',
): ActionsMessage => ({
  session_id: 's',
  rows,
  first_frame_id: readFrame + 2,
  read_frame_id: readFrame,
  inference_ms: 50,
  step_status: status,
});

const move = (x: number, y: number): Row => [x, y, 0, 0, 0];
const press = (x: number, y: number): Row => [x, y, 1, 0, 0];

describe('coordinates', () => {
  it('maps normalized coordinates into the capture rect and back', () => {
    const capture = { x: 10, y: 20, w: 200, h: 100 };
    expect(normToPoint(0.5, 0.5, capture)).toEqual({ x: 110, y: 70 });
    expect(normToPoint(1.2, -1, capture)).toEqual({ x: 209, y: 20 }); // clamped inside
    expect(pointToNorm({ x: 110, y: 70 }, capture)).toEqual([0.5, 0.5]);
  });
});

describe('StepPlayer', () => {
  it('asks for a chunk on the first frame, then waits for it before asking again', () => {
    const player = new StepPlayer(config, rect);
    expect(player.observe(0, { x: 500, y: 250 }).request).toBe(true);
    expect(player.observe(1, { x: 500, y: 250 }).request).toBe(false);
    player.takeStep(chunk([move(0.1, 0.1), move(0.2, 0.2), move(0.3, 0.3), move(0.4, 0.4)], 0), 3);
    // Chunk starts at frame 3; the next request is due at start + rows - offset = 3 + 4 - 2 = 5.
    expect(player.observe(4, { x: 0, y: 0 }).request).toBe(false);
    expect(player.observe(5, { x: 0, y: 0 }).request).toBe(true);
  });

  it('plays one row per frame and reports the pointer state back', () => {
    const player = new StepPlayer(config, rect);
    player.observe(0, { x: 0, y: 0 });
    player.takeStep(chunk([move(0.1, 0.2), move(0.5, 0.5)], 0), 1);
    expect(player.tick(1)).toEqual([
      { x: 100, y: 100, left: false, right: false, scrollTicks: 0, pressed: null },
    ]);
    expect(player.tick(2)[0]).toMatchObject({ x: 500, y: 250 });
    expect(player.tick(3)).toEqual([]); // nothing queued: the pointer stays put
    expect(player.observe(3, { x: 500, y: 250 }).state).toEqual([0.5, 0.5, 0, 0, 0]);
  });

  it('ends after the chunk in which a held button is released', () => {
    const player = new StepPlayer(config, rect);
    player.observe(0, { x: 0, y: 0 });
    player.takeStep(chunk([move(0.5, 0.5), press(0.5, 0.5), move(0.5, 0.5), move(0.6, 0.6)], 0), 1);
    const commands = [1, 2, 3, 4].flatMap((frame) => player.tick(frame));
    expect(commands[1]).toMatchObject({ left: true, pressed: 'left' });
    expect(commands[2]).toMatchObject({ left: false, x: 500, y: 250 }); // released where it pressed
    expect(player.presses).toEqual([
      { point: { x: 500, y: 250 }, button: 'left', releasedAt: { x: 500, y: 250 } },
    ]);
    expect(player.ended(3)).toBe(null);
    expect(player.ended(4)).toBe('released');
  });

  it('ends after a chunk the model marks complete or impossible', () => {
    const player = new StepPlayer(config, rect);
    player.observe(0, { x: 0, y: 0 });
    player.takeStep(chunk([move(0.1, 0.1), move(0.1, 0.1)], 0, 'impossible'), 1);
    expect(player.ended(1)).toBe(null);
    expect(player.ended(2)).toBe('impossible');
    expect(player.observe(2, { x: 0, y: 0 }).request).toBe(false); // no more requests once ending
  });

  it('keeps a double click whole and catches up missed frames that carry input', () => {
    const rows: Row[] = [press(0.5, 0.5), move(0.5, 0.5), press(0.5, 0.5), move(0.5, 0.5)];
    expect(pressesTwice(rows)).toBe(true);
    const player = new StepPlayer(config, rect);
    player.observe(0, { x: 0, y: 0 });
    player.takeStep(chunk(rows, 0), 1);
    const commands = player.tick(4); // frames 1-3 were missed
    expect(commands.filter((c) => c.pressed === 'left')).toHaveLength(2);
    expect(player.ended(4)).toBe('released');
  });

  it('turns scroll values into whole wheel lines and reports the largest unreported one', () => {
    const player = new StepPlayer(config, rect);
    player.observe(0, { x: 0, y: 0 });
    player.takeStep(
      chunk(
        [
          [0.5, 0.5, 0, 0, -0.7],
          [0.5, 0.5, 0, 0, -0.7],
          [0.5, 0.5, 0, 0, 0.2],
        ],
        0,
      ),
      1,
    );
    const ticks = [1, 2, 3].flatMap((f) => player.tick(f)).map((c) => c.scrollTicks);
    expect(ticks).toEqual([0, -1, 0]); // -0.7, then -1.4 → one line; 0.2 is under the threshold
    expect(player.observe(3, { x: 500, y: 250 }).state[4]).toBeCloseTo(-0.7);
  });

  it('refuses a server that does not run a step model', () => {
    expect(
      () => new StepPlayer({ ...config, combine: { name: 'replace', numbers: {} } }, rect),
    ).toThrow(/step model/);
  });

  it('remembers where a held button was let go, so drags can be told from clicks', () => {
    const player = new StepPlayer(config, rect);
    player.observe(0, { x: 0, y: 0 });
    player.takeStep(
      chunk([press(0.1, 0.1), press(0.3, 0.3), press(0.5, 0.5), move(0.5, 0.5)], 0),
      1,
    );
    [1, 2, 3, 4].forEach((frame) => player.tick(frame));
    expect(player.presses).toEqual([
      { point: { x: 100, y: 50 }, button: 'left', releasedAt: { x: 500, y: 250 } },
    ]);
  });
});

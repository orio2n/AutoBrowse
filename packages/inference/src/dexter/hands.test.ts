import { decode, encode } from '@msgpack/msgpack';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { DexterHands, type GestureSurface } from './hands';
import { jpegSize, type Rect } from './protocol';

/**
 * DexterHands against a fake Dexter server that speaks the real wire protocol (MessagePack over
 * WebSocket) and plays a scripted gesture: move to the middle, press, release.
 */

/** Smallest byte string `jpegSize` (and the fake server) reads as a JPEG of that size. */
function fakeJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
    0xff,
    0xd9,
  ]);
}

interface FakeServer {
  url: string;
  received: Record<string, unknown>[];
  close(): Promise<void>;
}

async function startFakeServer(
  options: { key?: string; status?: string; rows?: number[][][] } = {},
): Promise<FakeServer> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', path: '/ws' });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const received: Record<string, unknown>[] = [];
  const script = options.rows ?? [
    [
      [0.5, 0.5, 0, 0, 0],
      [0.5, 0.5, 1, 0, 0],
      [0.5, 0.5, 0, 0, 0],
      [0.5, 0.5, 0, 0, 0],
    ],
  ];
  wss.on('connection', (socket: WebSocket, request) => {
    if (options.key && request.headers.authorization !== `Bearer ${options.key}`) {
      socket.close(4401, 'wrong or missing key');
      return;
    }
    let capture: Rect = { x: 0, y: 0, w: 1, h: 1 };
    let chunk = 0;
    const send = (message: object) => socket.send(encode(message));
    socket.on('message', (data) => {
      const message = decode(data as Buffer) as Record<string, unknown>;
      received.push(message);
      switch (message.type) {
        case 'config':
          return send({
            type: 'server_config',
            protocol_version: 106,
            control_hz: 30,
            image_schedule: {
              request_stride: 4,
              images_per_request: 1,
              image_stride: 1,
              image_on_every_capture: true,
            },
            play: {
              button_threshold: 0.5,
              cursor_deadzone: 0,
              scroll_threshold: 0.5,
              scroll_gain: 1,
            },
            combine: { name: 'play_steps', numbers: {} },
            allowed_features: [],
            model: 'dexter-test',
          });
        case 'view': {
          const wanted = message.wanted as Rect;
          // Like the real server: a slightly smaller, centred crop whose grid it serves.
          capture = { x: 4, y: 2, w: wanted.w - 8, h: wanted.h - 4 };
          return send({ type: 'view_set', capture });
        }
        case 'warmup':
        case 'obs': {
          const size = jpegSize(message.frame as Uint8Array);
          if (size?.width !== capture.w || size.height !== capture.h) {
            socket.close(4400, `the frame is ${size?.width}x${size?.height}`);
            return;
          }
          if (message.type === 'warmup') return send({ type: 'warmup_done' });
          send({ type: 'obs_ack', session_id: message.session_id, frame_id: message.frame_id });
          if (message.request) {
            const rows = script[Math.min(chunk, script.length - 1)]!;
            chunk += 1;
            const frameId = message.frame_id as number;
            send({
              type: 'actions',
              session_id: message.session_id,
              rows,
              first_frame_id: frameId + 2,
              read_frame_id: frameId,
              inference_ms: 42,
              step_status: options.status ?? 'none',
            });
          }
          return;
        }
        case 'session_begin':
          return send({ type: 'session_ready', session_id: message.session_id });
        case 'session_end':
          return send({ type: 'session_ended', session_id: message.session_id });
      }
    });
  });
  return {
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/ws`,
    received,
    close: () => new Promise((resolve) => wss.close(() => resolve())),
  };
}

function fakeSurface() {
  const pointer: { x: number; y: number; left: boolean; right: boolean; wheelLines?: number }[] =
    [];
  const cursor: ({ x: number; y: number } | null)[] = [];
  const surface: GestureSurface = {
    viewportSize: async () => ({ width: 808, height: 604 }),
    captureJpeg: async (rect) => fakeJpeg(rect.w, rect.h),
    pointer: async (state) => {
      pointer.push(state);
    },
    showCursor: async (point) => {
      cursor.push(point);
    },
  };
  return { surface, pointer, cursor };
}

let server: FakeServer | undefined;
let hands: DexterHands | undefined;
afterEach(async () => {
  hands?.close();
  await server?.close();
  server = undefined;
});

describe('DexterHands', () => {
  it('plays a click gesture end to end over the wire protocol', async () => {
    server = await startFakeServer({ key: 'secret' });
    hands = new DexterHands({ url: server.url, key: 'secret' });
    const { surface, pointer, cursor } = fakeSurface();
    const result = await hands.perform('Click the blue button', surface, { timeoutMs: 5_000 });

    expect(result.how).toBe('released');
    // Capture is 800x600 at (4, 2): the middle is (404, 302).
    expect(result.presses).toEqual([
      { point: { x: 404, y: 302 }, button: 'left', releasedAt: { x: 404, y: 302 } },
    ]);
    expect(pointer.some((p) => p.left)).toBe(true);
    expect(pointer.at(-1)).toMatchObject({ left: false });
    expect(cursor.at(-1)).toEqual({ x: 404, y: 302 });
    expect(result.message).toMatch(/Dexter clicked at \(404, 302\)/);

    const types = server.received.map((m) => m.type);
    expect(types.slice(0, 5)).toEqual(['config', 'view', 'warmup', 'session_begin', 'instruction']);
    expect(types.at(-1)).toBe('session_end');
    const instruction = server.received.find((m) => m.type === 'instruction');
    expect(instruction).toMatchObject({ text: 'Click the blue button', frame_id: 0 });
    const frames = server.received.filter((m) => m.type === 'obs').map((m) => m.frame_id as number);
    expect(frames).toEqual([...frames].sort((a, b) => a - b));
    expect(new Set(frames).size).toBe(frames.length);
  });

  it('warms each capture size once per connection', async () => {
    server = await startFakeServer();
    hands = new DexterHands({ url: server.url });
    const { surface } = fakeSurface();
    await hands.perform('Click the button', surface, { timeoutMs: 5_000 });
    await hands.perform('Click the button again', surface, { timeoutMs: 5_000 });
    expect(server.received.filter((m) => m.type === 'warmup')).toHaveLength(1);
    expect(server.received.filter((m) => m.type === 'view')).toHaveLength(1);
  });

  it('stops before a press the safety check refuses', async () => {
    server = await startFakeServer();
    hands = new DexterHands({ url: server.url });
    const { surface, pointer } = fakeSurface();
    const result = await hands.perform('Click delete', surface, {
      timeoutMs: 5_000,
      checkPress: async () => ({
        allow: false,
        label: 'button "Delete"',
        reason: 'pressing button "Delete" needs approval',
      }),
    });
    expect(result.how).toBe('blocked');
    expect(result.presses).toEqual([]);
    expect(pointer.some((p) => p.left)).toBe(false);
    expect(result.message).toMatch(/needs approval/);
  });

  it('reports a gesture the model finds impossible', async () => {
    server = await startFakeServer({ status: 'impossible', rows: [[[0.2, 0.2, 0, 0, 0]]] });
    hands = new DexterHands({ url: server.url });
    const { surface } = fakeSurface();
    const result = await hands.perform('Click the purple unicorn', surface, { timeoutMs: 5_000 });
    expect(result.how).toBe('impossible');
    expect(result.message).toMatch(/impossible/);
  });

  it('times out on a gesture that never ends, and can be stopped', async () => {
    server = await startFakeServer({
      rows: [
        [
          [0.3, 0.3, 0, 0, 0],
          [0.3, 0.3, 0, 0, 0],
        ],
      ],
    });
    hands = new DexterHands({ url: server.url });
    const { surface } = fakeSurface();
    const timedOut = await hands.perform('Hover the menu', surface, { timeoutMs: 400 });
    expect(timedOut.how).toBe('timed-out');

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const stopped = await hands.perform('Hover the menu', surface, {
      signal: controller.signal,
      timeoutMs: 5_000,
    });
    expect(stopped.how).toBe('stopped');
  });

  it('explains a refused key', async () => {
    server = await startFakeServer({ key: 'secret' });
    hands = new DexterHands({ url: server.url, key: 'wrong' });
    const { surface } = fakeSurface();
    await expect(hands.perform('Click', surface)).rejects.toThrow(/refused the key/);
  });
});

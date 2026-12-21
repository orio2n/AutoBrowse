import { decode, encode } from '@msgpack/msgpack';

/**
 * Wire protocol of the Dexter-1 server (Steelman Labs, github.com/Steelman-Labs/dexter, Apache-2.0),
 * version 106: binary WebSocket frames on `/ws`, each a MessagePack map with a `type` field.
 * Mirrors `vla_protocol/messages.py`; field names and checks follow it exactly because the server
 * closes the connection on the first message it cannot read.
 */

export const PROTOCOL_VERSION = 106;
export const JPEG_QUALITY = 50;
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Close codes the server uses, with what they mean for the user. */
export const CLOSE_CODES: Record<number, string> = {
  1008: 'another client is already connected to the Dexter server',
  1011: 'the Dexter model call failed',
  1012: 'the Dexter server is restarting',
  4400: 'the Dexter server refused a message',
  4401: 'the Dexter server refused the key',
  4404: 'the Dexter server speaks on /ws only',
  4410: 'the Dexter server stopped',
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type StepStatus = 'none' | 'complete' | 'impossible';

/** One mouse state: x, y normalized in the capture rect, then left, right, scroll. */
export type Row = [number, number, number, number, number];

export interface PlayNumbers {
  button_threshold: number;
  cursor_deadzone: number;
  scroll_threshold: number;
  scroll_gain: number;
}

export interface ServerConfig {
  protocol_version: number;
  control_hz: number;
  image_schedule: {
    request_stride: number;
    images_per_request: number;
    image_stride: number;
    image_on_every_capture: boolean;
  };
  play: PlayNumbers;
  combine: { name: string; numbers: Record<string, number> };
  allowed_features: string[];
  model?: string;
}

export interface ActionsMessage {
  session_id: string;
  rows: Row[];
  first_frame_id: number;
  read_frame_id: number;
  inference_ms: number;
  step_status: StepStatus;
}

export type ClientMessage =
  | {
      type: 'config';
      protocol_version: number;
      package_version: string;
      platform: 'macos' | 'linux' | 'windows';
      features: string[];
    }
  | { type: 'view'; display: Rect; wanted: Rect }
  | { type: 'warmup'; frame: Uint8Array }
  | { type: 'session_begin' | 'session_end'; session_id: string }
  | { type: 'instruction'; session_id: string; text: string; frame_id: number }
  | {
      type: 'obs';
      session_id: string;
      frame: Uint8Array;
      state: [number, number, number, number, number];
      frame_id: number;
      t: number;
      request: boolean;
    }
  | { type: 'keepalive' };

export type ServerMessage =
  | ({ type: 'server_config' } & ServerConfig)
  | { type: 'view_set'; capture: Rect }
  | { type: 'view_refused'; reason: string }
  | { type: 'warmup_done' }
  | { type: 'session_ready' | 'session_ended'; session_id: string }
  | { type: 'obs_ack'; session_id: string; frame_id: number }
  | ({ type: 'actions' } & ActionsMessage)
  | { type: 'keepalive' };

export function encodeMessage(message: ClientMessage): Uint8Array {
  return encode(message);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function readRect(value: unknown, field: string): Rect {
  if (!isRecord(value)) throw new Error(`${field} is not a rect`);
  const rect = { x: value.x, y: value.y, w: value.w, h: value.h };
  for (const [key, n] of Object.entries(rect)) {
    if (!Number.isInteger(n)) throw new Error(`${field}.${key} is not an integer`);
  }
  if ((rect.w as number) < 1 || (rect.h as number) < 1) throw new Error(`${field} is empty`);
  return rect as Rect;
}

function readRows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('actions carry no rows');
  return value.map((row) => {
    if (!Array.isArray(row) || row.length !== 5 || !row.every(isFiniteNumber)) {
      throw new Error('an action row must hold 5 numbers');
    }
    return row as Row;
  });
}

/** Decode and check one server message. Throws on anything the client could misread. */
export function decodeMessage(data: Uint8Array): ServerMessage {
  const raw = decode(data);
  if (!isRecord(raw) || typeof raw.type !== 'string') throw new Error('a message must be a map');
  switch (raw.type) {
    case 'server_config': {
      if (raw.protocol_version !== PROTOCOL_VERSION) {
        throw new Error(
          `the server speaks protocol ${String(raw.protocol_version)}, AutoBrowse speaks ${PROTOCOL_VERSION}`,
        );
      }
      if (!Number.isInteger(raw.control_hz) || (raw.control_hz as number) < 1) {
        throw new Error('server_config.control_hz is not a positive integer');
      }
      if (!isRecord(raw.image_schedule) || !isRecord(raw.play) || !isRecord(raw.combine)) {
        throw new Error('server_config is incomplete');
      }
      return raw as ServerMessage;
    }
    case 'view_set':
      return { type: 'view_set', capture: readRect(raw.capture, 'capture') };
    case 'view_refused':
      return { type: 'view_refused', reason: String(raw.reason ?? '') };
    case 'warmup_done':
    case 'keepalive':
      return { type: raw.type };
    case 'session_ready':
    case 'session_ended':
      return { type: raw.type, session_id: String(raw.session_id) };
    case 'obs_ack':
      return {
        type: 'obs_ack',
        session_id: String(raw.session_id),
        frame_id: Number(raw.frame_id),
      };
    case 'actions': {
      const firstFrameId = raw.first_frame_id;
      const readFrameId = raw.read_frame_id;
      if (!Number.isInteger(firstFrameId) || !Number.isInteger(readFrameId)) {
        throw new Error('actions need integer frame ids');
      }
      if ((firstFrameId as number) <= (readFrameId as number)) {
        throw new Error('actions start before the frame they were read from');
      }
      const status = raw.step_status ?? 'none';
      if (status !== 'none' && status !== 'complete' && status !== 'impossible') {
        throw new Error(`unknown step_status ${String(status)}`);
      }
      return {
        type: 'actions',
        session_id: String(raw.session_id),
        rows: readRows(raw.rows),
        first_frame_id: firstFrameId as number,
        read_frame_id: readFrameId as number,
        inference_ms: isFiniteNumber(raw.inference_ms) ? raw.inference_ms : 0,
        step_status: status,
      };
    }
    default:
      throw new Error(`unknown message type ${raw.type}`);
  }
}

/** Width and height of a baseline or progressive JPEG, read from its SOF marker. */
export function jpegSize(jpeg: Uint8Array): { width: number; height: number } | null {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) return null;
    const marker = jpeg[i + 1]!;
    const length = (jpeg[i + 2]! << 8) | jpeg[i + 3]!;
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) {
      return {
        height: (jpeg[i + 5]! << 8) | jpeg[i + 6]!,
        width: (jpeg[i + 7]! << 8) | jpeg[i + 8]!,
      };
    }
    i += 2 + length;
  }
  return null;
}

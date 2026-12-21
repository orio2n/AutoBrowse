import WebSocket from 'ws';
import {
  CLOSE_CODES,
  PROTOCOL_VERSION,
  decodeMessage,
  encodeMessage,
  type ActionsMessage,
  type ClientMessage,
  type Rect,
  type ServerConfig,
  type ServerMessage,
} from './protocol';

export interface DexterConnectionOptions {
  /** e.g. ws://127.0.0.1:8765/ws */
  url: string;
  /** The server's DEXTER_SERVER_KEY, when it runs with one. */
  key?: string;
  connectTimeoutMs?: number;
}

const CONNECT_MS = 10_000;
const REPLY_MS = 60_000;
const WARMUP_MS = 300_000;
/** Above this much unsent data, observations without a request are skipped. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

type ReplyType = ServerMessage['type'];

interface Waiter {
  types: readonly ReplyType[];
  resolve: (message: ServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function platformName(): 'macos' | 'linux' | 'windows' {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

/** One WebSocket link to a Dexter server, past its handshake. The server serves one client at a time. */
export class DexterConnection {
  private readonly actions: ActionsMessage[] = [];
  private waiters: Waiter[] = [];
  private closeError: Error | null = null;

  private constructor(
    private readonly socket: WebSocket,
    readonly config: ServerConfig,
  ) {
    socket.on('message', (data, isBinary) => {
      if (!isBinary) return this.fail(new Error('the Dexter server sent a text frame'));
      let message: ServerMessage;
      try {
        message = decodeMessage(toBytes(data));
      } catch (error) {
        return this.fail(error instanceof Error ? error : new Error(String(error)));
      }
      this.route(message);
    });
    socket.on('close', (code, reason) => this.fail(closeError(code, reason.toString())));
    socket.on('error', (error) => this.fail(error));
  }

  static async open(options: DexterConnectionOptions): Promise<DexterConnection> {
    const socket = new WebSocket(options.url, {
      perMessageDeflate: false,
      maxPayload: 16 * 1024 * 1024,
      handshakeTimeout: options.connectTimeoutMs ?? CONNECT_MS,
      ...(options.key ? { headers: { Authorization: `Bearer ${options.key}` } } : {}),
    });
    const config = await new Promise<ServerConfig>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.terminate();
        reject(new Error(`The Dexter server at ${options.url} did not answer`));
      }, options.connectTimeoutMs ?? CONNECT_MS);
      const done = (error: Error | null, value?: ServerConfig) => {
        clearTimeout(timer);
        socket.removeAllListeners();
        if (error) reject(error);
        else resolve(value!);
      };
      socket.once('open', () => {
        const hello: ClientMessage = {
          type: 'config',
          protocol_version: PROTOCOL_VERSION,
          package_version: 'autobrowse',
          platform: platformName(),
          features: [],
        };
        socket.send(encodeMessage(hello));
      });
      socket.once('message', (data) => {
        try {
          const message = decodeMessage(toBytes(data));
          if (message.type !== 'server_config')
            throw new Error(`expected server_config, got ${message.type}`);
          const { type: _type, ...config } = message;
          done(null, config);
        } catch (error) {
          socket.close();
          done(error instanceof Error ? error : new Error(String(error)));
        }
      });
      socket.once('close', (code, reason) => done(closeError(code, reason.toString())));
      socket.once('error', (error) =>
        done(new Error(`Could not reach the Dexter server at ${options.url}: ${error.message}`)),
      );
    });
    return new DexterConnection(socket, config);
  }

  get isOpen(): boolean {
    return this.closeError === null && this.socket.readyState === WebSocket.OPEN;
  }

  /** Ask for a capture rect around `wanted`; resolves with the rect frames must be cut to. */
  async setView(display: Rect, wanted: Rect): Promise<Rect> {
    this.send({ type: 'view', display, wanted });
    const reply = await this.expect(['view_set', 'view_refused'], REPLY_MS);
    if (reply.type === 'view_refused')
      throw new Error(`Dexter cannot see this view: ${reply.reason}`);
    return (reply as Extract<ServerMessage, { type: 'view_set' }>).capture;
  }

  /** One probe pass per capture size; the first one compiles kernels and can take minutes. */
  async warmUp(jpeg: Uint8Array): Promise<void> {
    this.send({ type: 'warmup', frame: jpeg });
    await this.expect(['warmup_done'], WARMUP_MS);
  }

  async beginSession(sessionId: string): Promise<void> {
    this.send({ type: 'session_begin', session_id: sessionId });
    await this.expect(['session_ready'], REPLY_MS);
  }

  async endSession(sessionId: string): Promise<void> {
    this.send({ type: 'session_end', session_id: sessionId });
    await this.expect(['session_ended'], REPLY_MS);
  }

  instruct(sessionId: string, text: string, frameId: number): void {
    this.send({ type: 'instruction', session_id: sessionId, text, frame_id: frameId });
  }

  /** Send one observation. Returns false when it was skipped because the link is congested. */
  observe(observation: Omit<Extract<ClientMessage, { type: 'obs' }>, 'type'>): boolean {
    if (!observation.request && this.socket.bufferedAmount > MAX_BUFFERED_BYTES) return false;
    this.send({ type: 'obs', ...observation });
    return true;
  }

  keepalive(): void {
    this.send({ type: 'keepalive' });
  }

  /** Chunks received since the last call, oldest first. */
  takeActions(): ActionsMessage[] {
    return this.actions.splice(0, this.actions.length);
  }

  /** Why the link closed, or null while it is open. */
  get failure(): Error | null {
    return this.closeError;
  }

  close(): void {
    this.fail(new Error('The Dexter connection was closed'));
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close(1000);
  }

  private send(message: ClientMessage): void {
    if (this.closeError) throw this.closeError;
    this.socket.send(encodeMessage(message));
  }

  private route(message: ServerMessage): void {
    if (message.type === 'actions') {
      this.actions.push(message);
      return;
    }
    if (message.type === 'obs_ack' || message.type === 'keepalive') return;
    const index = this.waiters.findIndex((w) => w.types.includes(message.type));
    if (index === -1) return;
    const [waiter] = this.waiters.splice(index, 1);
    clearTimeout(waiter!.timer);
    waiter!.resolve(message);
  }

  private expect(types: readonly ReplyType[], timeoutMs: number): Promise<ServerMessage> {
    if (this.closeError) return Promise.reject(this.closeError);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        types,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error(`The Dexter server did not reply (${types.join(' or ')})`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  private fail(error: Error): void {
    if (this.closeError) return;
    this.closeError = error;
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.waiters = [];
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close(1000);
  }
}

function toBytes(data: WebSocket.RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function closeError(code: number, reason: string): Error {
  const known = CLOSE_CODES[code];
  const detail = reason ? `: ${reason}` : '';
  return new Error(
    known
      ? `${known[0]!.toUpperCase()}${known.slice(1)}${detail}`
      : `The Dexter connection closed (${code})${detail}`,
  );
}

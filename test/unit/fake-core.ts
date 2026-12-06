// An in-memory stand-in for herdr-core's wire behavior: plain `hello`, then
// framed mode. Tests script its replies; it records every frame the client sends.

import { FrameDecoder, FrameKind, encodeFrame, type Frame } from '../../src/frames.js';
import { LineDecoder, utf8 } from '../../src/lines.js';
import type { Transport } from '../../src/transport.js';

export interface Request {
  id?: number;
  method: string;
  params: Record<string, unknown>;
}

type Handler = (req: Request, core: FakeCore) => unknown | Promise<unknown>;

export class RpcFailure {
  constructor(
    readonly code: number,
    readonly message: string,
    readonly data?: unknown,
  ) {}
}

export class FakeCore {
  readonly requests: Request[] = [];
  /** Non-control frames the client sent (channel != 0) plus cancel notifications. */
  readonly frames: Frame[] = [];
  readonly handlers = new Map<string, Handler>();
  helloResult: Record<string, unknown> = {
    generation: 1,
    version: '0.1.23',
    core: { id: 'fake', name: 'fake' },
    framed: true,
    methods: [],
    features: ['automatic_input', 'size_control'],
  };
  helloError: { code: number; message: string; data?: unknown } | undefined;
  /** Bytes to append right after the hello reply line, in the same write. */
  afterHello: Uint8Array | undefined;
  /** Split every write to the client into chunks of this many bytes (0: don't). */
  chunk = 0;

  private onData: ((b: Uint8Array) => void) | undefined;
  private onClose: ((e?: Error) => void) | undefined;
  private framed = false;
  private readonly lines = new LineDecoder();
  private readonly decoder = new FrameDecoder();
  closedByClient = false;

  readonly transport: Transport = {
    write: (bytes) => queueMicrotask(() => this.fromClient(bytes)),
    close: () => {
      this.closedByClient = true;
      queueMicrotask(() => this.onClose?.());
    },
    listen: (onData, onClose) => {
      this.onData = onData;
      this.onClose = onClose;
    },
  };

  on(method: string, handler: Handler): this {
    this.handlers.set(method, handler);
    return this;
  }

  /** Send raw bytes to the client, honoring `chunk`. */
  send(bytes: Uint8Array): void {
    if (this.chunk > 0) {
      for (let at = 0; at < bytes.length; at += this.chunk) this.onData?.(bytes.slice(at, at + this.chunk));
    } else {
      this.onData?.(bytes);
    }
  }

  sendFrame(channel: number, kind: number, payload: Uint8Array = new Uint8Array(0)): void {
    this.send(encodeFrame(channel, kind, payload));
  }

  /** The core hangs up. */
  hangUp(error?: Error): void {
    this.onClose?.(error);
  }

  framesOn(channel: number, kind?: number): Frame[] {
    return this.frames.filter((f) => f.channel === channel && (kind === undefined || f.kind === kind));
  }

  private fromClient(bytes: Uint8Array): void {
    if (!this.framed) {
      for (const line of this.lines.push(bytes)) {
        const req = JSON.parse(line) as Request;
        this.requests.push(req);
        if (req.method !== 'hello') throw new Error(`fake core: ${req.method} before hello`);
        const reply = this.helloError
          ? { jsonrpc: '2.0', id: req.id, error: this.helloError }
          : { jsonrpc: '2.0', id: req.id, result: this.helloResult };
        this.framed = !this.helloError && req.params.framed === true;
        const line2 = utf8(JSON.stringify(reply) + '\n');
        if (this.afterHello) {
          const both = new Uint8Array(line2.length + this.afterHello.length);
          both.set(line2);
          both.set(this.afterHello, line2.length);
          this.send(both);
        } else {
          this.send(line2);
        }
      }
      return;
    }
    for (const frame of this.decoder.push(bytes)) {
      if (frame.channel !== 0) {
        this.frames.push(frame);
        // Like the core: a client CLOSE is answered with an empty CLOSE.
        if (frame.kind === FrameKind.CLOSE) this.sendFrame(frame.channel, FrameKind.CLOSE);
        continue;
      }
      const req = JSON.parse(new TextDecoder().decode(frame.payload)) as Request;
      this.requests.push(req);
      if (req.id === undefined) continue; // notification ($/cancelRequest)
      const handler = this.handlers.get(req.method);
      void Promise.resolve()
        .then(() => (handler ? handler(req, this) : new RpcFailure(-32601, 'method not found')))
        .then((result) => {
          const reply =
            result instanceof RpcFailure
              ? { jsonrpc: '2.0', id: req.id, error: { code: result.code, message: result.message, data: result.data } }
              : result === NEVER
                ? undefined
                : { jsonrpc: '2.0', id: req.id, result };
          if (reply) this.sendFrame(0, FrameKind.DATA, utf8(JSON.stringify(reply)));
        });
    }
  }
}

/** A handler result meaning "never reply". */
export const NEVER = Symbol('never');

export const flush = () => new Promise<void>((r) => setTimeout(r, 0));

export function terminal(address: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    address,
    labels: {},
    argv: ['sh'],
    cwd: '/tmp',
    state: 'live',
    created_ms: 1,
    screen: '',
    cols: 80,
    rows: 24,
    ...extra,
  };
}

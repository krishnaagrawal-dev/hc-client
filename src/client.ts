import { Emitter } from './emitter.js';
import { HcConnectionError, HcError, HcProtocolError } from './errors.js';
import { FrameDecoder, FrameKind, encodeFrame, type Frame } from './frames.js';
import type { HelloResult, MethodName, Params, Result } from './generated/api.js';
import { LineDecoder, utf8 } from './lines.js';
import type { Transport } from './transport.js';
import { TerminalStream, type AttachOptions, type AttachParams } from './attach.js';
import { EventSubscription, type SubscribeParams } from './events.js';

/** The protocol generation this client speaks. */
export const PROTOCOL_GENERATION = 1;

export interface ClientOptions {
  /** Give up on the `hello` handshake after this long. Default 10 s. */
  helloTimeoutMs?: number;
}

export interface CallOptions {
  /** Cancels the call: hc gets `$/cancelRequest` and the promise rejects. */
  signal?: AbortSignal;
  /** Reject (and cancel) after this long. Default: no limit (`terminal.wait` can take minutes). */
  timeoutMs?: number;
}

/** When every param of a method is optional (or it takes none), the params object can be left out. */
type CallArgs<M extends MethodName> =
  {} extends Params<M>
    ? [params?: Params<M>, options?: CallOptions]
    : [params: Params<M>, options?: CallOptions];

/** What the connection does with frames on a stream channel. @internal */
export interface ChannelHandler {
  frame(frame: Frame): void;
  connectionClosed(error: Error | undefined): void;
}

interface PendingCall {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

type ClientEvents = {
  /** A JSON-RPC notification on channel 0 (rare; events use their own channel). */
  notification: [method: string, params: unknown];
  close: [error: Error | undefined];
};

/**
 * One framed connection to herdr-core.
 *
 * ```ts
 * const hc = await HcClient.open(transport);
 * const { terminals } = await hc.call('terminal.list');
 * ```
 */
export class HcClient extends Emitter<ClientEvents> {
  /** What the core said in the handshake: version, methods, features. */
  readonly hello: HelloResult;
  /** Resolves when the connection ends (with the error, if it failed). */
  readonly closed: Promise<Error | undefined>;

  private readonly transport: Transport;
  private readonly decoder = new FrameDecoder();
  private readonly pending = new Map<number, PendingCall>();
  private readonly channels = new Map<number, ChannelHandler>();
  /** Frames for a channel whose reply has not been handled yet. */
  private readonly early = new Map<number, Frame[]>();
  private nextId = 1;
  private isClosed = false;
  private closeError: Error | undefined;
  private resolveClosed!: (error: Error | undefined) => void;

  private constructor(transport: Transport, hello: HelloResult) {
    super();
    this.transport = transport;
    this.hello = hello;
    this.closed = new Promise((resolve) => (this.resolveClosed = resolve));
  }

  /**
   * Handshakes on a fresh transport (plain mode `hello` with `framed: true`)
   * and returns a framed client.
   */
  static open(transport: Transport, options: ClientOptions = {}): Promise<HcClient> {
    const timeoutMs = options.helloTimeoutMs ?? 10_000;
    return new Promise<HcClient>((resolve, reject) => {
      const lines = new LineDecoder();
      let client: HcClient | undefined;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        transport.close();
        reject(error);
      };
      const timer = setTimeout(() => fail(new HcConnectionError(`no hello reply from hc within ${timeoutMs} ms`)), timeoutMs);

      transport.listen(
        (bytes) => {
          if (client) {
            client.receive(bytes);
            return;
          }
          if (settled) return;
          const taken = lines.takeLine(bytes);
          if (!taken) return;
          let reply: { id?: unknown; result?: HelloResult; error?: { code: number; message: string; data?: unknown } };
          try {
            reply = JSON.parse(taken.line);
          } catch {
            fail(new HcProtocolError(`hello reply is not JSON: ${taken.line.slice(0, 200)}`));
            return;
          }
          if (reply.error) {
            fail(new HcError('hello', reply.error));
            return;
          }
          if (!reply.result || reply.result.framed !== true) {
            fail(new HcProtocolError('hc did not switch to framed mode'));
            return;
          }
          settled = true;
          clearTimeout(timer);
          client = new HcClient(transport, reply.result);
          // Whatever followed the reply line is already framed.
          if (taken.rest.length > 0) client.receive(taken.rest);
          resolve(client);
        },
        (error) => {
          if (client) client.shutdown(error);
          else fail(new HcConnectionError('hc closed the connection during hello', { cause: error }));
        },
      );

      const hello = { jsonrpc: '2.0', id: 0, method: 'hello', params: { generation: PROTOCOL_GENERATION, framed: true } };
      try {
        transport.write(utf8(JSON.stringify(hello) + '\n'));
      } catch (error) {
        fail(new HcConnectionError('cannot write to hc', { cause: error }));
      }
    });
  }

  /** The core's version, e.g. `0.1.23`. */
  get version(): string {
    return this.hello.version;
  }

  /** Whether the core advertised a feature in `hello` (e.g. `size_control`). */
  hasFeature(feature: string): boolean {
    return this.hello.features.includes(feature);
  }

  /**
   * Calls a method. Params and result are typed from herdr-core's OpenRPC schema.
   *
   * ```ts
   * const t = await hc.call('terminal.run', { argv: ['npm', 'test'], name: 'tests' });
   * const screen = await hc.call('terminal.read', { terminal: t.address, lines: 50 });
   * ```
   */
  call<M extends MethodName>(method: M, ...args: CallArgs<M>): Promise<Result<M>> {
    const [params, options] = args as [Params<M> | undefined, CallOptions | undefined];
    return this.request(method, params ?? {}, options) as Promise<Result<M>>;
  }

  /**
   * Opens a raw stream to a live terminal: first paint, then live output.
   * Send keys with `write`, resize with `resize`, and `close` to detach.
   */
  async attach(params: AttachParams, options: AttachOptions = {}): Promise<TerminalStream> {
    const result = await this.call('terminal.attach', params, options);
    return new TerminalStream(this, result, params, options);
  }

  /**
   * Subscribes to terminal (and document) changes: a snapshot, then every
   * change in order. See `TerminalWatcher` for a ready-made live map.
   */
  async subscribe(params: SubscribeParams = {}, options: CallOptions = {}): Promise<EventSubscription> {
    const result = await this.call('events.subscribe', params, options);
    if (result.channel === undefined || result.channel === null) {
      throw new HcProtocolError('events.subscribe on a framed connection returned no channel');
    }
    return new EventSubscription(this, result, result.channel);
  }

  /** Closes the connection. Streams and subscriptions on it end too. */
  close(): void {
    if (this.isClosed) return;
    this.transport.close();
    this.shutdown(undefined);
  }

  get isOpen(): boolean {
    return !this.isClosed;
  }

  /** @internal Sends one frame. */
  sendFrame(channel: number, kind: number, payload?: Uint8Array): void {
    if (this.isClosed) throw new HcConnectionError('the connection to hc is closed', { cause: this.closeError });
    this.transport.write(encodeFrame(channel, kind, payload));
  }

  /** @internal Routes a channel's frames to `handler`, replaying any that came early. */
  claimChannel(channel: number, handler: ChannelHandler): void {
    if (this.isClosed) {
      handler.connectionClosed(this.closeError ?? new HcConnectionError('the connection to hc is closed'));
      return;
    }
    this.channels.set(channel, handler);
    const early = this.early.get(channel);
    if (early) {
      this.early.delete(channel);
      for (const frame of early) handler.frame(frame);
    }
  }

  /** @internal */
  releaseChannel(channel: number): void {
    this.channels.delete(channel);
    this.early.delete(channel);
  }

  private request(method: string, params: unknown, options: CallOptions = {}): Promise<unknown> {
    if (this.isClosed) {
      return Promise.reject(new HcConnectionError('the connection to hc is closed', { cause: this.closeError }));
    }
    const { signal, timeoutMs } = options;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancel = (reason: unknown) => {
        if (!this.pending.has(id)) return;
        this.pending.get(id)!.cleanup();
        this.pending.delete(id);
        try {
          this.sendFrame(0, FrameKind.DATA, utf8(JSON.stringify({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id } })));
        } catch {
          // Closed: nothing to cancel.
        }
        reject(reason);
      };
      const onAbort = () => cancel(signal!.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => cancel(new HcConnectionError(`${method} timed out after ${timeoutMs} ms`)), timeoutMs);
      }
      this.pending.set(id, {
        method,
        resolve,
        reject,
        cleanup: () => {
          if (timer) clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        },
      });
      try {
        this.sendFrame(0, FrameKind.DATA, utf8(JSON.stringify({ jsonrpc: '2.0', id, method, params })));
      } catch (error) {
        this.pending.get(id)?.cleanup();
        this.pending.delete(id);
        reject(error instanceof Error ? error : new HcConnectionError(String(error)));
      }
    });
  }

  private receive(bytes: Uint8Array): void {
    let frames: Frame[];
    try {
      frames = this.decoder.push(bytes);
    } catch (error) {
      this.transport.close();
      this.shutdown(new HcProtocolError(`bad frame from hc: ${(error as Error).message}`));
      return;
    }
    for (const frame of frames) {
      if (frame.channel === 0) {
        if (frame.kind === FrameKind.DATA) this.control(frame.payload);
        continue;
      }
      const handler = this.channels.get(frame.channel);
      if (handler) {
        handler.frame(frame);
      } else {
        // The reply that names this channel is still on its way to the caller
        // (frames can follow it in the same read). Keep everything, CLOSE
        // included: a program that exits at once must still end its stream.
        let list = this.early.get(frame.channel);
        if (!list) {
          list = [];
          this.early.set(frame.channel, list);
        }
        list.push(frame);
      }
    }
  }

  private control(payload: Uint8Array): void {
    let message: {
      id?: number | string | null;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code: number; message: string; data?: unknown };
    };
    try {
      message = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      return;
    }
    if (typeof message.method === 'string') {
      if (message.id === undefined || message.id === null) this.emit('notification', message.method, message.params);
      return;
    }
    if (typeof message.id !== 'number') return;
    const call = this.pending.get(message.id);
    if (!call) return;
    this.pending.delete(message.id);
    call.cleanup();
    if (message.error) call.reject(new HcError(call.method, message.error));
    else call.resolve(message.result);
  }

  private shutdown(error: Error | undefined): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.closeError = error;
    const reason = new HcConnectionError(error ? `the connection to hc failed: ${error.message}` : 'the connection to hc closed', {
      cause: error,
    });
    for (const call of this.pending.values()) {
      call.cleanup();
      call.reject(reason);
    }
    this.pending.clear();
    for (const handler of this.channels.values()) handler.connectionClosed(error);
    this.channels.clear();
    this.early.clear();
    this.emit('close', error);
    this.resolveClosed(error);
  }
}

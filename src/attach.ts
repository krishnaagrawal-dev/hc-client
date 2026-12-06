import type { CallOptions, ChannelHandler, HcClient } from './client.js';
import { AsyncQueue, Emitter } from './emitter.js';
import { HcConnectionError } from './errors.js';
import { FrameKind, MAX_PAYLOAD, readSize, size, u32le, type Frame } from './frames.js';
import type { AttachResult, Display, Params, Terminal } from './generated/api.js';
import { utf8 } from './lines.js';

export type AttachParams = Params<'terminal.attach'>;

export interface AttachOptions extends CallOptions {
  /**
   * Acknowledge output yourself with `stream.credit(bytes)` once it is on
   * screen (e.g. from xterm.js's write callback). By default the stream
   * credits each chunk as soon as it is handed to you.
   */
  manualCredit?: boolean;
}

/** Why a stream ended. From hc: `{reason: "exited", exit_code: 0, signal: null}` and similar. */
export interface CloseReason {
  /** `exited`, `killed`, `server_stop`, `lost`, `detached` (you closed it), `connection_closed`, … */
  reason: string;
  exit_code?: number | null;
  signal?: number | null;
  [key: string]: unknown;
}

/** One thing that happened on the stream, in stream order. */
export type StreamEvent =
  | { type: 'data'; bytes: Uint8Array }
  /** Core to observer: the terminal's grid changed; apply before the following data. */
  | { type: 'resize'; cols: number; rows: number }
  /** Ordered size control: the actual grid and whether this viewer leads. */
  | { type: 'size_control'; cols: number; rows: number; leads: boolean };

type StreamEvents = {
  data: [bytes: Uint8Array];
  resize: [cols: number, rows: number];
  sizeControl: [cols: number, rows: number, leads: boolean];
  close: [reason: CloseReason];
};

/**
 * A live terminal stream from `hc.attach(...)`. Output arrives in order as
 * `data` events (or from `for await (const ev of stream)`); nothing is
 * dropped while you have no listener yet.
 */
export class TerminalStream extends Emitter<StreamEvents> implements AsyncIterable<StreamEvent> {
  readonly channel: number;
  /** The terminal as it was when you attached. */
  readonly terminal: Terminal;
  /** Whether the whole path accepts AUTOMATIC_INPUT (kind 6). */
  readonly automaticInput: boolean;
  /** Whether ordered SIZE_CONTROL was negotiated. */
  readonly sizeControl: boolean;
  /** Whether core-to-observer RESIZE was negotiated. */
  readonly resizeNotifications: boolean;
  readonly observe: boolean;
  /** Resolves with the reason once the stream has ended. */
  readonly closed: Promise<CloseReason>;

  private readonly client: HcClient;
  private readonly manualCredit: boolean;
  private readonly backlog: StreamEvent[] = [];
  private iterator: AsyncQueue<StreamEvent> | undefined;
  private ended: CloseReason | undefined;
  private closeEmitted = false;
  private resolveClosed!: (reason: CloseReason) => void;

  /** @internal Use `hc.attach(...)`. */
  constructor(client: HcClient, result: AttachResult, params: AttachParams, options: AttachOptions) {
    super();
    this.client = client;
    this.channel = result.channel;
    this.terminal = result.terminal;
    this.automaticInput = result.automatic_input === true && client.hasFeature('automatic_input');
    this.sizeControl = result.size_control === true;
    this.resizeNotifications = result.resize_notifications === true;
    this.observe = params.observe === true;
    this.manualCredit = options.manualCredit === true;
    this.closed = new Promise((resolve) => (this.resolveClosed = resolve));
    const handler: ChannelHandler = {
      frame: (frame) => this.frame(frame),
      connectionClosed: (error) =>
        this.end({ reason: 'connection_closed', ...(error ? { error: error.message } : {}) }),
    };
    client.claimChannel(this.channel, handler);
  }

  /** Whether the stream has ended. */
  get isClosed(): boolean {
    return this.ended !== undefined;
  }

  /** Type into the terminal: keys, text or raw bytes, as a terminal would send them. */
  write(data: string | Uint8Array): void {
    this.sendChunks(FrameKind.DATA, typeof data === 'string' ? utf8(data) : data);
  }

  /**
   * Send terminal-generated replies (answers to queries), not human typing.
   * Falls back to plain DATA when the path did not negotiate kind 6.
   */
  writeAutomatic(data: string | Uint8Array): void {
    const bytes = typeof data === 'string' ? utf8(data) : data;
    this.sendChunks(this.automaticInput ? FrameKind.AUTOMATIC_INPUT : FrameKind.DATA, bytes);
  }

  /** Tell the core this viewer's size in cells. */
  resize(cols: number, rows: number): void {
    this.send(FrameKind.RESIZE, size(cols, rows));
  }

  /** Tell the core whether this viewer has focus. */
  focus(focused: boolean): void {
    this.send(FrameKind.FOCUS, new Uint8Array([focused ? 1 : 0]));
  }

  /** Report display facts (colors, cell size, and optionally a preferred grid). */
  facts(display: Display & { size?: { cols: number; rows: number } }): void {
    this.send(FrameKind.FACTS, utf8(JSON.stringify(display)));
  }

  /** Acknowledge `bytes` of output (only needed with `manualCredit`). */
  credit(bytes: number): void {
    if (bytes > 0 && !this.ended) this.send(FrameKind.CREDIT, u32le(bytes));
  }

  /** Detach. The program keeps running. Resolves once the core confirms. */
  close(): Promise<CloseReason> {
    if (!this.ended) {
      try {
        this.client.sendFrame(this.channel, FrameKind.CLOSE);
      } catch {
        this.end({ reason: 'connection_closed' });
      }
    }
    return this.closed;
  }

  override on<E extends keyof StreamEvents>(event: E, listener: (...args: StreamEvents[E]) => void): () => void {
    const off = super.on(event, listener);
    if (event === 'data') this.flush();
    if (event === 'close' && this.closeEmitted) (listener as (r: CloseReason) => void)(this.ended!);
    return off;
  }

  /** Every output chunk and size change, in order, until the stream ends. */
  [Symbol.asyncIterator](): AsyncIterator<StreamEvent> {
    if (!this.iterator) {
      this.iterator = new AsyncQueue<StreamEvent>((ev) => this.consumed(ev));
      for (const ev of this.backlog.splice(0)) this.iterator.push(ev);
      if (this.ended) this.iterator.end();
    }
    return this.iterator;
  }

  private frame(frame: Frame): void {
    switch (frame.kind) {
      case FrameKind.DATA:
        this.deliver({ type: 'data', bytes: frame.payload });
        break;
      case FrameKind.RESIZE:
        if (frame.payload.length === 4) this.deliver({ type: 'resize', ...readSize(frame.payload) });
        break;
      case FrameKind.SIZE_CONTROL:
        if (frame.payload.length >= 5) {
          this.deliver({ type: 'size_control', ...readSize(frame.payload), leads: (frame.payload[4]! & 1) === 1 });
        }
        break;
      case FrameKind.CLOSE: {
        let reason: CloseReason = { reason: 'detached' };
        if (frame.payload.length > 0) {
          try {
            reason = JSON.parse(new TextDecoder().decode(frame.payload)) as CloseReason;
          } catch {
            reason = { reason: 'unknown' };
          }
        }
        this.end(reason);
        break;
      }
    }
  }

  private deliver(ev: StreamEvent): void {
    if (this.iterator) {
      this.iterator.push(ev);
    } else if (this.listenerCount('data') > 0 && this.backlog.length === 0) {
      this.dispatch(ev);
    } else {
      this.backlog.push(ev);
    }
  }

  private flush(): void {
    for (const ev of this.backlog.splice(0)) this.dispatch(ev);
    this.emitClose();
  }

  private emitClose(): void {
    if (!this.ended || this.closeEmitted) return;
    this.closeEmitted = true;
    this.emit('close', this.ended);
  }

  private dispatch(ev: StreamEvent): void {
    if (ev.type === 'data') this.emit('data', ev.bytes);
    else if (ev.type === 'resize') this.emit('resize', ev.cols, ev.rows);
    else this.emit('sizeControl', ev.cols, ev.rows, ev.leads);
    this.consumed(ev);
  }

  private consumed(ev: StreamEvent): void {
    if (ev.type === 'data' && !this.manualCredit) this.credit(ev.bytes.length);
  }

  private end(reason: CloseReason): void {
    if (this.ended) return;
    this.ended = reason;
    this.client.releaseChannel(this.channel);
    if (this.iterator) this.iterator.end();
    // With no data listener yet, close waits behind the backlog (see flush).
    if (this.backlog.length === 0 || this.iterator) this.emitClose();
    this.resolveClosed(reason);
  }

  private send(kind: number, payload: Uint8Array): void {
    if (this.ended) throw new HcConnectionError(`stream on channel ${this.channel} has ended (${this.ended.reason})`);
    this.client.sendFrame(this.channel, kind, payload);
  }

  private sendChunks(kind: number, bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at += MAX_PAYLOAD) {
      this.send(kind, bytes.subarray(at, at + MAX_PAYLOAD));
    }
  }
}

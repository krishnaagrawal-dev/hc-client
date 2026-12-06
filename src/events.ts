import type { CallOptions, ChannelHandler, HcClient } from './client.js';
import { AsyncQueue, Emitter } from './emitter.js';
import { FrameKind, u32le, type Frame } from './frames.js';
import type { Foreground, Params, Status, SubscribeResult, Terminal } from './generated/api.js';
import { LineDecoder } from './lines.js';

export type SubscribeParams = Params<'events.subscribe'>;

interface Base {
  /** Rises by one per event; restarts with each core process. */
  seq: number;
  /** `t7`, or `machine/t7` for a terminal on an added machine. */
  terminal: string;
}

type Ended = { reason: string; exit_code: number | null; signal: number | null };

/**
 * One fact change, as herdr-core's schema/README.md "Events" table defines it.
 * `applyEvent` applies it to a terminal map.
 */
export type HcEvent =
  | (Base & { type: 'created'; data: Terminal })
  | (Base & { type: 'restarted'; data: Terminal })
  | (Base & { type: 'lost'; data: Ended & { finished_ms: null } })
  | (Base & { type: 'keep'; data: { keep: boolean } })
  | (Base & { type: 'finished'; data: Ended & { finished_ms: number } })
  | (Base & { type: 'removed'; data: Record<string, never> })
  | (Base & {
      type: 'status';
      data: { status?: Status | null; records?: Record<string, Status>; reported?: boolean; status_ms?: number | null };
    })
  | (Base & { type: 'turn'; data: { turn: number; state: string } })
  | (Base & { type: 'title'; data: { title: string } })
  | (Base & { type: 'labels'; data: { labels: Record<string, string>; record?: Terminal } })
  | (Base & { type: 'size'; data: { cols: number; rows: number } })
  | (Base & { type: 'foreground'; data: Foreground | null })
  | { seq: number; type: 'doc'; machine?: string; data: { name: string; version: number } };

export type EventType = HcEvent['type'];

/** Everything a subscription delivers, in order. */
export type Notification =
  | { method: 'event'; params: HcEvent }
  | { method: 'heartbeat'; params: { seq: number } }
  /** You fell behind: replace your state with this snapshot and drop events whose seq is not above it. */
  | { method: 'missed'; params: { seq: number; terminals: Terminal[] } };

type SubscriptionEvents = {
  event: [event: HcEvent];
  heartbeat: [seq: number];
  missed: [seq: number, terminals: Terminal[]];
  close: [error: Error | undefined];
};

/**
 * A live subscription from `hc.subscribe(...)`. `snapshot` is the state when
 * it started; events follow in order. Listen with `on('event', ...)` or
 * `for await (const n of sub)`.
 */
export class EventSubscription extends Emitter<SubscriptionEvents> implements AsyncIterable<Notification> {
  readonly channel: number;
  readonly snapshot: SubscribeResult;
  /** The last sequence number seen. */
  seq: number;
  readonly closed: Promise<Error | undefined>;

  private readonly client: HcClient;
  private readonly lines = new LineDecoder();
  private readonly backlog: Notification[] = [];
  private iterator: AsyncQueue<Notification> | undefined;
  private ended = false;
  private resolveClosed!: (error: Error | undefined) => void;

  /** @internal Use `hc.subscribe(...)`. */
  constructor(client: HcClient, snapshot: SubscribeResult, channel: number) {
    super();
    this.client = client;
    this.snapshot = snapshot;
    this.seq = snapshot.seq;
    this.channel = channel;
    this.closed = new Promise((resolve) => (this.resolveClosed = resolve));
    const handler: ChannelHandler = {
      frame: (frame) => this.frame(frame),
      connectionClosed: (error) => this.end(error),
    };
    client.claimChannel(channel, handler);
  }

  /** Unsubscribe. */
  close(): void {
    if (this.ended) return;
    try {
      this.client.sendFrame(this.channel, FrameKind.CLOSE);
    } catch {
      // Already closed.
    }
    this.end(undefined);
  }

  override on<E extends keyof SubscriptionEvents>(event: E, listener: (...args: SubscriptionEvents[E]) => void): () => void {
    const off = super.on(event, listener);
    if (event === 'event' || event === 'missed') {
      for (const n of this.backlog.splice(0)) this.dispatch(n);
    }
    return off;
  }

  [Symbol.asyncIterator](): AsyncIterator<Notification> {
    if (!this.iterator) {
      this.iterator = new AsyncQueue<Notification>();
      for (const n of this.backlog.splice(0)) this.iterator.push(n);
      if (this.ended) this.iterator.end();
    }
    return this.iterator;
  }

  private frame(frame: Frame): void {
    if (frame.kind === FrameKind.CLOSE) {
      this.end(undefined);
      return;
    }
    if (frame.kind !== FrameKind.DATA) return;
    for (const line of this.lines.push(frame.payload)) {
      if (!line.trim()) continue;
      let n: Notification;
      try {
        n = JSON.parse(line) as Notification;
      } catch {
        continue;
      }
      this.deliver(n);
    }
    // Event channels flow by credit too: acknowledge what we've read.
    if (!this.ended && frame.payload.length > 0) {
      try {
        this.client.sendFrame(this.channel, FrameKind.CREDIT, u32le(frame.payload.length));
      } catch {
        // Closing.
      }
    }
  }

  private deliver(n: Notification): void {
    if (n.method === 'event' || n.method === 'heartbeat' || n.method === 'missed') this.seq = n.params.seq;
    if (this.iterator) this.iterator.push(n);
    else if (this.listenerCount('event') > 0 || this.listenerCount('missed') > 0) this.dispatch(n);
    else if (n.method !== 'heartbeat') this.backlog.push(n);
  }

  private dispatch(n: Notification): void {
    if (n.method === 'event') this.emit('event', n.params);
    else if (n.method === 'heartbeat') this.emit('heartbeat', n.params.seq);
    else if (n.method === 'missed') this.emit('missed', n.params.seq, n.params.terminals);
  }

  private end(error: Error | undefined): void {
    if (this.ended) return;
    this.ended = true;
    this.client.releaseChannel(this.channel);
    this.iterator?.end();
    this.emit('close', error);
    this.resolveClosed(error);
  }
}

/**
 * Applies one event to a map of terminals keyed by address, following the
 * herdr-core events table. Returns the terminal's new record (undefined when
 * removed or unknown). Pure apart from mutating `terminals`.
 */
export function applyEvent(terminals: Map<string, Terminal>, event: HcEvent): Terminal | undefined {
  if (event.type === 'doc') return undefined;
  const address = event.terminal;
  const current = terminals.get(address);
  const put = (t: Terminal) => {
    terminals.set(address, t);
    return t;
  };
  switch (event.type) {
    case 'created':
    case 'restarted':
      return put(event.data);
    case 'removed':
      terminals.delete(address);
      return undefined;
    case 'labels':
      if (event.data.record) return put({ ...event.data.record, labels: event.data.labels });
      return current ? put({ ...current, labels: event.data.labels }) : undefined;
  }
  if (!current) return undefined;
  switch (event.type) {
    case 'lost': {
      const { foreground: _drop, pid: _pid, ...rest } = current;
      return put({ ...rest, ...event.data, pid: null });
    }
    case 'finished': {
      const { foreground: _drop, ...rest } = current;
      return put({ ...rest, ...event.data, state: 'finished' });
    }
    case 'keep':
      return put({ ...current, keep: event.data.keep });
    case 'status': {
      // Replace the fields present; keep the last known timestamp when a peer omits it.
      const next: Terminal = { ...current };
      if ('status' in event.data) next.status = event.data.status ?? null;
      if ('records' in event.data) next.records = event.data.records ?? {};
      if ('reported' in event.data) next.reported = event.data.reported ?? false;
      if (event.data.status_ms !== undefined) next.status_ms = event.data.status_ms;
      return put(next);
    }
    case 'turn':
      return put({ ...current, turn: event.data.turn });
    case 'title':
      return put({ ...current, title: event.data.title });
    case 'size':
      return put({ ...current, cols: event.data.cols, rows: event.data.rows });
    case 'foreground':
      return put({ ...current, foreground: event.data });
  }
}

type WatcherEvents = {
  /** Something changed. `terminal` is the new record, undefined when removed. */
  change: [address: string, terminal: Terminal | undefined, event: HcEvent | undefined];
  /** The whole map was replaced (start or `missed`). */
  reset: [terminals: ReadonlyMap<string, Terminal>];
  close: [error: Error | undefined];
};

/**
 * A live `Map` of terminals that stays current: snapshot, then events, then
 * fresh snapshots whenever the core says you missed something.
 *
 * ```ts
 * const watcher = await TerminalWatcher.start(hc);
 * watcher.on('change', (addr, t) => console.log(addr, t?.status?.state));
 * watcher.blocked(); // agents waiting on you
 * ```
 */
export class TerminalWatcher extends Emitter<WatcherEvents> {
  readonly terminals = new Map<string, Terminal>();
  private snapshotSeq: number;

  private constructor(readonly subscription: EventSubscription) {
    super();
    this.snapshotSeq = subscription.snapshot.seq;
    for (const t of subscription.snapshot.terminals) this.terminals.set(t.address, t);
    subscription.on('event', (event) => {
      if (event.seq <= this.snapshotSeq) return;
      if (event.type === 'doc') return;
      const t = applyEvent(this.terminals, event);
      this.emit('change', event.terminal, t, event);
    });
    subscription.on('missed', (seq, terminals) => {
      this.snapshotSeq = seq;
      this.terminals.clear();
      for (const t of terminals) this.terminals.set(t.address, t);
      this.emit('reset', this.terminals);
    });
    subscription.on('close', (error) => this.emit('close', error));
  }

  static async start(client: HcClient, params: SubscribeParams = {}, options?: CallOptions): Promise<TerminalWatcher> {
    return new TerminalWatcher(await client.subscribe(params, options));
  }

  /** Terminals whose program reports this state (`blocked`, `working`, `idle`, `done`, `error`). */
  inState(state: string): Terminal[] {
    return [...this.terminals.values()].filter((t) => t.state !== 'finished' && t.status?.state === state);
  }

  /** Agents waiting on a person. */
  blocked(): Terminal[] {
    return this.inState('blocked');
  }

  close(): void {
    this.subscription.close();
  }
}

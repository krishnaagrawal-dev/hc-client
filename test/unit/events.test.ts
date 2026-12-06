import { describe, expect, it } from 'vitest';
import { HcClient } from '../../src/client.js';
import { TerminalWatcher, applyEvent, type HcEvent } from '../../src/events.js';
import { FrameKind, readU32le } from '../../src/frames.js';
import type { Terminal } from '../../src/generated/api.js';
import { utf8 } from '../../src/lines.js';
import { FakeCore, flush, terminal } from './fake-core.js';

const t = (address: string, extra: Record<string, unknown> = {}) => terminal(address, extra) as unknown as Terminal;
const line = (method: string, params: unknown) => JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';

describe('applyEvent', () => {
  const base = () => new Map([['t1', t('t1', { pid: 42, foreground: { pid: 42, name: 'claude', argv: [], cwd: '/' } })]]);
  const ev = (e: Omit<HcEvent, 'seq' | 'terminal'> & { terminal?: string }) => ({ seq: 1, terminal: 't1', ...e }) as HcEvent;

  it('created and restarted put the whole record', () => {
    const m = new Map<string, Terminal>();
    applyEvent(m, ev({ type: 'created', terminal: 't2', data: t('t2') }));
    expect(m.get('t2')?.address).toBe('t2');
    applyEvent(m, ev({ type: 'restarted', terminal: 't2', data: t('t2', { pid: 7 }) }));
    expect(m.get('t2')?.pid).toBe(7);
  });

  it('finished sets state and exit facts and drops foreground', () => {
    const m = base();
    const out = applyEvent(m, ev({ type: 'finished', data: { reason: 'exited', exit_code: 0, signal: null, finished_ms: 99 } }));
    expect(out).toMatchObject({ state: 'finished', reason: 'exited', exit_code: 0, finished_ms: 99 });
    expect(out?.foreground).toBeUndefined();
  });

  it('lost keeps the terminal live, clears pid and foreground', () => {
    const m = base();
    const out = applyEvent(m, ev({ type: 'lost', data: { reason: 'signaled', exit_code: null, signal: 9, finished_ms: null } }));
    expect(out).toMatchObject({ state: 'live', reason: 'signaled', pid: null });
    expect(out?.foreground).toBeUndefined();
  });

  it('status replaces the fields present and keeps a missing timestamp', () => {
    const m = base();
    applyEvent(m, ev({ type: 'status', data: { status: { state: 'working' }, records: {}, reported: true, status_ms: 5 } }));
    const out = applyEvent(m, ev({ type: 'status', data: { status: { state: 'blocked', kind: 'permission' } } }));
    expect(out?.status).toEqual({ state: 'blocked', kind: 'permission' });
    expect(out?.status_ms).toBe(5);
    expect(out?.reported).toBe(true);
  });

  it('labels with a record adds a terminal that newly matches', () => {
    const m = new Map<string, Terminal>();
    applyEvent(m, ev({ type: 'labels', terminal: 't3', data: { labels: { team: 'a' }, record: t('t3') } }));
    expect(m.get('t3')?.labels).toEqual({ team: 'a' });
  });

  it('title, turn, size, keep, foreground and removed', () => {
    const m = base();
    applyEvent(m, ev({ type: 'title', data: { title: 'fixing bug' } }));
    applyEvent(m, ev({ type: 'turn', data: { turn: 3, state: 'done' } }));
    applyEvent(m, ev({ type: 'size', data: { cols: 100, rows: 30 } }));
    applyEvent(m, ev({ type: 'keep', data: { keep: true } }));
    applyEvent(m, ev({ type: 'foreground', data: null }));
    expect(m.get('t1')).toMatchObject({ title: 'fixing bug', turn: 3, cols: 100, rows: 30, keep: true, foreground: null });
    applyEvent(m, ev({ type: 'removed', data: {} }));
    expect(m.has('t1')).toBe(false);
  });

  it('ignores events for unknown terminals and doc events', () => {
    const m = new Map<string, Terminal>();
    expect(applyEvent(m, ev({ type: 'title', terminal: 'tx', data: { title: 'x' } }))).toBeUndefined();
    expect(applyEvent(m, { seq: 1, type: 'doc', data: { name: 'n', version: 1 } })).toBeUndefined();
    expect(m.size).toBe(0);
  });
});

async function subscribed() {
  const core = new FakeCore();
  core.on('events.subscribe', () => ({ seq: 10, terminals: [t('t1')], channel: 3 }));
  const hc = await HcClient.open(core.transport);
  return { core, hc };
}

describe('EventSubscription', () => {
  it('reads JSON lines split across frames and credits what it read', async () => {
    const { core, hc } = await subscribed();
    const sub = await hc.subscribe();
    const seen: HcEvent[] = [];
    sub.on('event', (e) => seen.push(e));
    const bytes = utf8(
      line('event', { seq: 11, type: 'title', terminal: 't1', data: { title: 'é✓' } }) + line('heartbeat', { seq: 11 }),
    );
    core.sendFrame(3, FrameKind.DATA, bytes.slice(0, 30));
    core.sendFrame(3, FrameKind.DATA, bytes.slice(30));
    await flush();
    expect(seen).toEqual([{ seq: 11, type: 'title', terminal: 't1', data: { title: 'é✓' } }]);
    expect(sub.seq).toBe(11);
    const credited = core.framesOn(3, FrameKind.CREDIT).reduce((n, f) => n + readU32le(f.payload), 0);
    expect(credited).toBe(bytes.length);
  });

  it('close() unsubscribes with CLOSE on its channel', async () => {
    const { core, hc } = await subscribed();
    const sub = await hc.subscribe();
    sub.close();
    await expect(sub.closed).resolves.toBeUndefined();
    await flush();
    expect(core.framesOn(3, FrameKind.CLOSE)).toHaveLength(1);
  });
});

describe('TerminalWatcher', () => {
  it('starts from the snapshot, applies newer events, and resets on missed', async () => {
    const { core, hc } = await subscribed();
    const watcher = await TerminalWatcher.start(hc);
    const changes: string[] = [];
    watcher.on('change', (addr, term) => changes.push(`${addr}:${term?.status?.state ?? '-'}`));
    let resets = 0;
    watcher.on('reset', () => resets++);
    core.sendFrame(
      3,
      FrameKind.DATA,
      utf8(
        // seq 10 is already in the snapshot: ignored.
        line('event', { seq: 10, type: 'status', terminal: 't1', data: { status: { state: 'stale' } } }) +
          line('event', { seq: 11, type: 'status', terminal: 't1', data: { status: { state: 'blocked' } } }) +
          line('event', { seq: 12, type: 'created', terminal: 't2', data: t('t2', { status: { state: 'working' } }) }),
      ),
    );
    await flush();
    expect(changes).toEqual(['t1:blocked', 't2:working']);
    expect(watcher.blocked().map((x) => x.address)).toEqual(['t1']);
    expect(watcher.inState('working').map((x) => x.address)).toEqual(['t2']);

    core.sendFrame(3, FrameKind.DATA, utf8(line('missed', { seq: 50, terminals: [t('t9')] })));
    core.sendFrame(3, FrameKind.DATA, utf8(line('event', { seq: 49, type: 'removed', terminal: 't9', data: {} })));
    await flush();
    expect(resets).toBe(1);
    expect([...watcher.terminals.keys()]).toEqual(['t9']);
  });
});

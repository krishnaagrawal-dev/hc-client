import { describe, expect, it } from 'vitest';
import { HcClient } from '../../src/client.js';
import { FrameKind, INITIAL_CREDIT, readSize, readU32le, size } from '../../src/frames.js';
import { utf8 } from '../../src/lines.js';
import { FakeCore, flush, terminal } from './fake-core.js';

const text = (b: Uint8Array) => new TextDecoder().decode(b);

async function attached(options: { manualCredit?: boolean; result?: Record<string, unknown> } = {}) {
  const core = new FakeCore();
  core.on('terminal.attach', () => ({
    channel: 5,
    terminal: terminal('t1'),
    resize_notifications: false,
    automatic_input: true,
    size_control: true,
    ...options.result,
  }));
  const hc = await HcClient.open(core.transport);
  // The core starts the stream right after its reply, possibly in the same read.
  const stream = await hc.attach({ terminal: 't1', cols: 80, rows: 24 }, { manualCredit: options.manualCredit ?? false });
  return { core, hc, stream };
}

describe('TerminalStream', () => {
  it('keeps output that arrives before anyone listens, in order', async () => {
    const core = new FakeCore();
    core.on('terminal.attach', (_req, c) => {
      // Paint goes out "immediately after" the reply: frames race the promise.
      queueMicrotask(() => {
        c.sendFrame(5, FrameKind.SIZE_CONTROL, new Uint8Array([80, 0, 24, 0, 1]));
        c.sendFrame(5, FrameKind.DATA, utf8('$ '));
        c.sendFrame(5, FrameKind.DATA, utf8('ls\r\n'));
      });
      return { channel: 5, terminal: terminal('t1'), resize_notifications: false, automatic_input: false, size_control: true };
    });
    const hc = await HcClient.open(core.transport);
    const stream = await hc.attach({ terminal: 't1', cols: 80, rows: 24, size_control: true });
    await flush();
    const seen: string[] = [];
    stream.on('sizeControl', (c, r, leads) => seen.push(`size ${c}x${r} ${leads}`));
    stream.on('data', (b) => seen.push(text(b)));
    expect(seen).toEqual(['size 80x24 true', '$ ', 'ls\r\n']);
  });

  it('ends a stream whose program exited before attach() returned', async () => {
    const core = new FakeCore();
    core.on('terminal.attach', (_req, c) => {
      queueMicrotask(() => {
        c.sendFrame(5, FrameKind.DATA, utf8('bye'));
        c.sendFrame(5, FrameKind.CLOSE, utf8('{"reason":"exited","exit_code":0,"signal":null}'));
      });
      return { channel: 5, terminal: terminal('t1'), resize_notifications: false, automatic_input: false, size_control: false };
    });
    const hc = await HcClient.open(core.transport);
    const stream = await hc.attach({ terminal: 't1', cols: 80, rows: 24 });
    await flush();
    let out = '';
    stream.on('data', (b) => (out += text(b)));
    await expect(stream.closed).resolves.toMatchObject({ reason: 'exited' });
    expect(out).toBe('bye');
  });

  it('credits output automatically once delivered', async () => {
    const { core, stream } = await attached();
    stream.on('data', () => {});
    core.sendFrame(5, FrameKind.DATA, utf8('hello'));
    await flush();
    const credits = core.framesOn(5, FrameKind.CREDIT).map((f) => readU32le(f.payload));
    expect(credits).toEqual([5]);
  });

  it('leaves crediting to the caller with manualCredit', async () => {
    const { core, stream } = await attached({ manualCredit: true });
    stream.on('data', () => {});
    core.sendFrame(5, FrameKind.DATA, new Uint8Array(1000));
    await flush();
    expect(core.framesOn(5, FrameKind.CREDIT)).toHaveLength(0);
    stream.credit(1000);
    await flush();
    expect(core.framesOn(5, FrameKind.CREDIT).map((f) => readU32le(f.payload))).toEqual([1000]);
    expect(INITIAL_CREDIT).toBe(262144);
  });

  it('sends keys, resize, focus and facts as their frame kinds', async () => {
    const { core, stream } = await attached();
    stream.write('ls -la\r');
    stream.writeAutomatic('\x1b[?62c');
    stream.resize(120, 40);
    stream.focus(true);
    stream.facts({ fg: '#ffffff', bg: '#000000', size: { cols: 100, rows: 30 } });
    await flush();
    const sent = core.framesOn(5);
    expect(sent.map((f) => f.kind)).toEqual([
      FrameKind.DATA,
      FrameKind.AUTOMATIC_INPUT,
      FrameKind.RESIZE,
      FrameKind.FOCUS,
      FrameKind.FACTS,
    ]);
    expect(text(sent[0]!.payload)).toBe('ls -la\r');
    expect(readSize(sent[2]!.payload)).toEqual({ cols: 120, rows: 40 });
    expect([...sent[3]!.payload]).toEqual([1]);
    expect(JSON.parse(text(sent[4]!.payload))).toEqual({ fg: '#ffffff', bg: '#000000', size: { cols: 100, rows: 30 } });
  });

  it('falls back to DATA for automatic replies when kind 6 was not negotiated', async () => {
    const { core, stream } = await attached({ result: { automatic_input: false } });
    stream.writeAutomatic('\x1b[0n');
    await flush();
    expect(core.framesOn(5).map((f) => f.kind)).toEqual([FrameKind.DATA]);
  });

  it('ends with the core reason when the program exits', async () => {
    const { core, hc, stream } = await attached();
    const reasons: unknown[] = [];
    stream.on('data', () => {});
    stream.on('close', (r) => reasons.push(r));
    core.sendFrame(5, FrameKind.CLOSE, utf8('{"reason":"exited","exit_code":0,"signal":null}'));
    await expect(stream.closed).resolves.toEqual({ reason: 'exited', exit_code: 0, signal: null });
    expect(reasons).toHaveLength(1);
    expect(stream.isClosed).toBe(true);
    expect(() => stream.write('x')).toThrow(/has ended/);
    // The connection itself stays up.
    expect(hc.isOpen).toBe(true);
  });

  it('detaches with close() and the core confirms with an empty CLOSE', async () => {
    const { core, stream } = await attached();
    await expect(stream.close()).resolves.toEqual({ reason: 'detached' });
    expect(core.framesOn(5, FrameKind.CLOSE)).toHaveLength(1);
  });

  it('fires close once even if output was still queued when it ended', async () => {
    const { core, stream } = await attached();
    core.sendFrame(5, FrameKind.DATA, utf8('last screen'));
    core.sendFrame(5, FrameKind.CLOSE, utf8('{"reason":"killed","exit_code":null,"signal":9}'));
    await flush();
    const events: string[] = [];
    stream.on('close', (r) => events.push(`close ${r.reason}`));
    stream.on('data', (b) => events.push(text(b)));
    expect(events).toEqual(['last screen', 'close killed']);
  });

  it('is async-iterable in stream order', async () => {
    const { core, stream } = await attached();
    core.sendFrame(5, FrameKind.DATA, utf8('a'));
    core.sendFrame(5, FrameKind.RESIZE, size(100, 50));
    core.sendFrame(5, FrameKind.DATA, utf8('b'));
    core.sendFrame(5, FrameKind.CLOSE, utf8('{"reason":"exited","exit_code":1,"signal":null}'));
    const got: string[] = [];
    for await (const ev of stream) {
      got.push(ev.type === 'data' ? text(ev.bytes) : `${ev.type} ${ev.cols}x${ev.rows}`);
    }
    expect(got).toEqual(['a', 'resize 100x50', 'b']);
  });

  it('ends when the connection drops', async () => {
    const { core, stream } = await attached();
    core.hangUp();
    await expect(stream.closed).resolves.toMatchObject({ reason: 'connection_closed' });
  });
});

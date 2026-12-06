// Runs the client against a real herdr-core. Needs `hc` (see session.ts).

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HcError, METHOD_NAMES, SCHEMA_VERSION, TerminalWatcher, type HcClient } from '../../src/index.js';
import { connectCommand } from '../../src/node.js';
import { startSession, waitFor, type Session } from './session.js';

const ESC = '\x1b';
const status = (state: string) => `printf '${ESC}]7501;state=${state}${ESC}\\\\'`;

let session: Session;
let hc: HcClient;

beforeAll(async () => {
  session = await startSession();
  hc = await session.connect();
}, 60_000);

afterAll(async () => {
  hc?.close();
  await session?.stop();
}, 60_000);

describe('handshake and schema', () => {
  it('speaks generation 1 in framed mode', () => {
    expect(hc.hello.generation).toBe(1);
    expect(hc.hello.framed).toBe(true);
    expect(hc.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('knows every method this core offers (else: update schema/ and run npm run generate)', () => {
    const known = new Set<string>(METHOD_NAMES);
    const unknown = hc.hello.methods.filter((m) => !known.has(m));
    expect(unknown, `core ${hc.version} has methods newer than schema ${SCHEMA_VERSION}`).toEqual([]);
  });

  it('rpc.discover returns the core schema', async () => {
    const doc = await hc.call('rpc.discover');
    expect(doc.openrpc).toBeTruthy();
    expect(doc.methods.length).toBeGreaterThan(30);
    const vendored = JSON.parse(readFileSync(new URL('../../schema/hc.openrpc.json', import.meta.url), 'utf8'));
    expect(doc.info.title).toBe(vendored.info.title);
  });
});

describe('terminals', () => {
  it('runs a program, reads its screen, and lists it', async () => {
    const t = await hc.call('terminal.run', { line: 'echo hello-from-hc-client; sleep 30', name: 'greeter' });
    expect(t.address).toMatch(/^t\d+$/);
    const text = await waitFor(async () => {
      const r = await hc.call('terminal.read', { terminal: 'greeter' });
      return r.text.includes('hello-from-hc-client') && r.text;
    }, 10_000, 'greeting on screen');
    expect(text).toContain('hello-from-hc-client');
    const list = await hc.call('terminal.list');
    expect(list.terminals.map((x) => x.name)).toContain('greeter');
    await hc.call('terminal.kill', { terminal: 'greeter' });
  });

  it('reports errors with their stable kind', async () => {
    const err = await hc.call('terminal.get', { terminal: 'no-such-terminal' }).catch((e) => e);
    expect(err).toBeInstanceOf(HcError);
    expect(err.kind).toBe('not_found');
  });

  it('waits for a program to finish and returns its exit code', async () => {
    const t = await hc.call('terminal.run', { line: 'exit 3' });
    const done = await hc.call('terminal.wait', { terminal: t.address, timeout: 20 });
    expect(done.ended).toBe(true);
    expect(done.exit_code).toBe(3);
  });
});

describe('attach', () => {
  it('streams output, takes keys, resizes, and detaches without ending the program', async () => {
    const t = await hc.call('terminal.run', { argv: ['cat'], name: 'echoer' });
    const stream = await hc.attach({ terminal: t.address, cols: 80, rows: 24 });
    let out = '';
    stream.on('data', (b) => (out += new TextDecoder().decode(b)));
    stream.write('ping-123\r');
    await waitFor(() => out.includes('ping-123'), 10_000, 'echoed keys');
    stream.resize(100, 30);
    await waitFor(async () => (await hc.call('terminal.get', { terminal: t.address })).cols === 100, 10_000, 'resize');
    await expect(stream.close()).resolves.toEqual({ reason: 'detached' });
    const after = await hc.call('terminal.get', { terminal: t.address });
    expect(after.state).toBe('live');
    await hc.call('terminal.kill', { terminal: t.address });
  });

  it('ends the stream with the exit reason when the program exits', async () => {
    const t = await hc.call('terminal.run', { line: 'read x; exit 7', name: 'exiter' });
    const stream = await hc.attach({ terminal: t.address, cols: 80, rows: 24 });
    stream.on('data', () => {});
    stream.write('go\r');
    const reason = await stream.closed;
    expect(reason).toMatchObject({ reason: 'exited', exit_code: 7 });
  });
});

describe('events', () => {
  it('watches terminals appear, report status, and finish', async () => {
    const watcher = await TerminalWatcher.start(hc);
    const t = await hc.call('terminal.run', {
      line: `${status('working')}; sleep 0.3; ${status('blocked')}; read answer; ${status('done')}; exit 0`,
      name: 'agent',
    });
    await waitFor(() => watcher.terminals.get(t.address), 10_000, 'created event');
    await waitFor(() => watcher.blocked().some((x) => x.address === t.address), 10_000, 'blocked status');
    await hc.call('terminal.send', { terminal: t.address, text: 'yes', force: true });
    await waitFor(() => watcher.terminals.get(t.address)?.state === 'finished', 15_000, 'finished event');
    watcher.close();
  });
});

describe('transports', () => {
  it('connects through `hc connect` on stdin/stdout', async () => {
    const viaCommand = await connectCommand([session.hc, 'connect'], { env: session.env });
    const status = await viaCommand.call('server.status');
    expect(status).toBeTruthy();
    viaCommand.close();
  });
});

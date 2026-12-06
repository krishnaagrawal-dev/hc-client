import { describe, expect, it } from 'vitest';
import { HcClient } from '../../src/client.js';
import { HcConnectionError, HcError, HcProtocolError, isHcError } from '../../src/errors.js';
import { FrameKind, encodeFrame } from '../../src/frames.js';
import { utf8 } from '../../src/lines.js';
import { FakeCore, NEVER, RpcFailure, flush, terminal } from './fake-core.js';

async function open(core = new FakeCore()) {
  const hc = await HcClient.open(core.transport, { helloTimeoutMs: 500 });
  return { core, hc };
}

describe('hello', () => {
  it('asks for generation 1 in framed mode and exposes what the core said', async () => {
    const { core, hc } = await open();
    expect(core.requests[0]).toMatchObject({ method: 'hello', params: { generation: 1, framed: true } });
    expect(hc.version).toBe('0.1.23');
    expect(hc.hasFeature('size_control')).toBe(true);
    expect(hc.hasFeature('nope')).toBe(false);
  });

  it('handles framed bytes that arrive in the same chunk as the hello reply', async () => {
    const core = new FakeCore();
    core.afterHello = encodeFrame(0, FrameKind.DATA, utf8('{"jsonrpc":"2.0","method":"note","params":{"x":1}}'));
    const hc = await HcClient.open(core.transport);
    // The frame after the reply line was read as framed; the connection still works.
    core.on('server.status', () => ({ pid: 1 }));
    await expect(hc.call('server.status')).resolves.toEqual({ pid: 1 });
  });

  it('works when every write is split into 3-byte pieces', async () => {
    const core = new FakeCore();
    core.chunk = 3;
    core.on('terminal.list', () => ({ terminals: [terminal('t1')], hidden_finished: 0, machines: [] }));
    const { hc } = await open(core);
    const list = await hc.call('terminal.list', {});
    expect(list.terminals[0]?.address).toBe('t1');
  });

  it('turns a hello error into an HcError with its kind', async () => {
    const core = new FakeCore();
    core.helloError = { code: -32000, message: 'protocol generation 1 not supported', data: { kind: 'unsupported_generation' } };
    const err = await HcClient.open(core.transport).catch((e) => e);
    expect(err).toBeInstanceOf(HcError);
    expect(err.kind).toBe('unsupported_generation');
    expect(core.closedByClient).toBe(true);
  });

  it('fails when the core does not switch to framed mode', async () => {
    const core = new FakeCore();
    core.helloResult = { ...core.helloResult, framed: false };
    await expect(HcClient.open(core.transport)).rejects.toBeInstanceOf(HcProtocolError);
  });

  it('times out when the core never answers', async () => {
    const silent = {
      write() {},
      close() {},
      listen() {},
    };
    await expect(HcClient.open(silent, { helloTimeoutMs: 20 })).rejects.toThrow(/no hello reply/);
  });
});

describe('call', () => {
  it('sends JSON-RPC on channel 0 and resolves with the result', async () => {
    const { core, hc } = await open();
    core.on('terminal.read', (req) => ({ text: `screen of ${req.params.terminal}` }));
    await expect(hc.call('terminal.read', { terminal: 't3', lines: 10 })).resolves.toEqual({ text: 'screen of t3' });
    expect(core.requests.at(-1)).toMatchObject({ jsonrpc: '2.0', method: 'terminal.read', params: { terminal: 't3', lines: 10 } });
  });

  it('runs calls side by side and matches replies by id', async () => {
    const { core, hc } = await open();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    core.on('terminal.wait', async () => {
      await gate;
      return { slow: true };
    });
    core.on('server.status', () => ({ fast: true }));
    const slow = hc.call('terminal.wait', { terminal: 't1' } as never);
    await expect(hc.call('server.status')).resolves.toEqual({ fast: true });
    release();
    await expect(slow).resolves.toEqual({ slow: true });
  });

  it('rejects with HcError carrying kind and hint', async () => {
    const { core, hc } = await open();
    core.on('terminal.get', () => new RpcFailure(-32000, 'no terminal t9', { kind: 'not_found', hint: 'see hc ls' }));
    const err = await hc.call('terminal.get', { terminal: 't9' }).catch((e) => e);
    expect(isHcError(err, 'not_found')).toBe(true);
    expect(err.is('not_found')).toBe(true);
    expect(err.hint).toBe('see hc ls');
    expect(err.message).toBe('terminal.get: no terminal t9');
  });

  it('cancels with an AbortSignal and tells the core', async () => {
    const { core, hc } = await open();
    core.on('terminal.wait', () => NEVER);
    const ac = new AbortController();
    const pending = hc.call('terminal.wait', { terminal: 't1' } as never, { signal: ac.signal });
    await flush();
    ac.abort(new Error('stop waiting'));
    await expect(pending).rejects.toThrow('stop waiting');
    await flush();
    const cancel = core.requests.find((r) => r.method === '$/cancelRequest');
    const wait = core.requests.find((r) => r.method === 'terminal.wait');
    expect(cancel?.params).toEqual({ id: wait?.id });
  });

  it('times out and cancels', async () => {
    const { core, hc } = await open();
    core.on('terminal.wait', () => NEVER);
    await expect(hc.call('terminal.wait', { terminal: 't1' } as never, { timeoutMs: 10 })).rejects.toThrow(/timed out/);
    await flush();
    expect(core.requests.some((r) => r.method === '$/cancelRequest')).toBe(true);
  });

  it('rejects pending calls when the core hangs up, and refuses new ones', async () => {
    const { core, hc } = await open();
    core.on('terminal.wait', () => NEVER);
    const pending = hc.call('terminal.wait', { terminal: 't1' } as never);
    await flush();
    core.hangUp(new Error('EPIPE'));
    await expect(pending).rejects.toBeInstanceOf(HcConnectionError);
    await expect(hc.closed).resolves.toBeInstanceOf(Error);
    await expect(hc.call('server.status')).rejects.toBeInstanceOf(HcConnectionError);
    expect(hc.isOpen).toBe(false);
  });

  it('close() ends the connection cleanly', async () => {
    const { core, hc } = await open();
    hc.close();
    await expect(hc.closed).resolves.toBeUndefined();
    expect(core.closedByClient).toBe(true);
  });
});

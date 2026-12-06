import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultSocketPath } from '../../src/node.js';

const home = () => mkdtempSync(join(tmpdir(), 'hcc-home-'));

describe('defaultSocketPath', () => {
  it('prefers HC_SOCKET', () => {
    expect(defaultSocketPath({ env: { HOME: home(), HC_SOCKET: '/x/y.sock' } })).toBe('/x/y.sock');
  });

  it('uses the runtime dir when XDG_RUNTIME_DIR is set', () => {
    expect(defaultSocketPath({ env: { HOME: home(), XDG_RUNTIME_DIR: '/run/me' } })).toBe('/run/me/herdr-core/default.sock');
  });

  it('names the socket after HC_SESSION', () => {
    expect(defaultSocketPath({ env: { HOME: home(), XDG_RUNTIME_DIR: '/r', HC_SESSION: 'scratch' } })).toBe(
      '/r/herdr-core/scratch.sock',
    );
    expect(defaultSocketPath({ session: 'other', env: { HOME: home(), XDG_RUNTIME_DIR: '/r' } })).toBe('/r/herdr-core/other.sock');
  });

  it('reads socket from config.toml before the runtime dir', () => {
    const h = home();
    mkdirSync(join(h, '.config/herdr-core'), { recursive: true });
    writeFileSync(join(h, '.config/herdr-core/config.toml'), 'shell = ["zsh"]\nsocket = "/tmp/custom.sock" # mine\n[other]\nsocket = "no"\n');
    expect(defaultSocketPath({ env: { HOME: h, XDG_RUNTIME_DIR: '/r' } })).toBe('/tmp/custom.sock');
  });

  it('ignores socket keys inside a table', () => {
    const h = home();
    mkdirSync(join(h, '.config/herdr-core'), { recursive: true });
    writeFileSync(join(h, '.config/herdr-core/config.toml'), '[x]\nsocket = "/nope"\n');
    expect(defaultSocketPath({ env: { HOME: h, XDG_RUNTIME_DIR: '/r' } })).toBe('/r/herdr-core/default.sock');
  });

  it('falls back to the state dir without a runtime dir', () => {
    const h = home();
    const path = defaultSocketPath({ env: { HOME: h, XDG_STATE_HOME: join(h, 'state') } });
    // Where /run/user/<uid> exists (Linux with systemd) it wins, as in herdr-core.
    const run = `/run/user/${userInfo().uid}`;
    expect(path).toBe(existsSync(run) ? join(run, 'herdr-core/default.sock') : join(h, 'state/herdr-core/default/default.sock'));
  });
});

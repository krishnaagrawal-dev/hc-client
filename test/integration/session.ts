// An isolated herdr-core for tests: its own HC_SESSION, HOME and XDG dirs, so
// it never touches your real terminals. Mirrors herdr-core's own test harness
// (crates/herdr-core/tests/common/mod.rs).

import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, defaultSocketPath, type HcClient } from '../../src/node.js';

const INSTALL = 'curl -fsSL https://releases.herdr.dev/core/install.sh | sh';

/** The hc binary: $HC_BIN, else `hc` on PATH. Fails loudly when missing. */
export function hcBinary(): string {
  const bin = process.env.HC_BIN || 'hc';
  try {
    execFileSync(bin, ['--version'], { stdio: 'pipe' });
  } catch {
    throw new Error(`integration tests need herdr-core (hc) on PATH or in HC_BIN. Install it with:\n  ${INSTALL}`);
  }
  return bin;
}

export interface Session {
  hc: string;
  root: string;
  env: NodeJS.ProcessEnv;
  socket: string;
  connect(): Promise<HcClient>;
  run(args: string[]): Promise<string>;
  stop(): Promise<void>;
}

export async function startSession(): Promise<Session> {
  const hc = hcBinary();
  // Unix socket paths are short (macOS: 103 bytes) and holder sockets add ~30.
  const base = process.env.HC_TEST_TMPDIR || (tmpdir().length > 32 ? '/tmp' : tmpdir());
  const root = mkdtempSync(join(base, 'hcc-'));
  for (const dir of ['run', 'state', 'config']) mkdirSync(join(root, dir));
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HC_') || k === 'HC_BIN'));
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    HOME: root,
    // Without it the core uses the login shell; zsh in an empty HOME waits in its new-user menu.
    SHELL: '/bin/sh',
    HC_SESSION: 'test',
    HC_TEST_ISOLATED: '1',
    HC_SETTLE_MS: '0',
    XDG_RUNTIME_DIR: join(root, 'run'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CONFIG_HOME: join(root, 'config'),
  };
  const run = (args: string[]) =>
    new Promise<string>((resolve, reject) =>
      execFile(hc, args, { env, timeout: 30_000 }, (error, stdout, stderr) =>
        error ? reject(new Error(`hc ${args.join(' ')}: ${stderr || error.message}`)) : resolve(stdout),
      ),
    );
  await run(['server', 'start']);
  const socket = defaultSocketPath({ env });
  return {
    hc,
    root,
    env,
    socket,
    run,
    connect: () => connect({ socket, env, start: false }),
    stop: async () => {
      await run(['server', 'stop']).catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Polls until `check` returns a truthy value, or fails after `timeoutMs`. */
export async function waitFor<T>(check: () => T | Promise<T>, timeoutMs = 10_000, what = 'condition'): Promise<NonNullable<T>> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > until) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// Node-only entry: Unix socket and child-process transports, and the socket
// path rules from herdr-core's docs/security.md ("State and endpoints").

import { spawn, execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { HcClient, type ClientOptions } from './client.js';
import { HcConnectionError } from './errors.js';
import type { Transport } from './transport.js';

export * from './index.js';

export interface SocketPathOptions {
  /** `HC_SESSION`; default `process.env.HC_SESSION` or `default`. */
  session?: string;
  /** Environment to read (`HC_SOCKET`, `XDG_*`); default `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Where hc's client socket is for a session, following herdr-core:
 * `HC_SOCKET`, else `socket` in config.toml, else
 * `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`, else
 * `/run/user/<uid>/herdr-core/<session>.sock` when that runtime dir exists,
 * else `<state>/herdr-core/<session>/<session>.sock`.
 */
export function defaultSocketPath(options: SocketPathOptions = {}): string {
  const env = options.env ?? process.env;
  const session = (options.session ?? env.HC_SESSION ?? '').trim() || 'default';
  if (env.HC_SOCKET) return env.HC_SOCKET;
  const xdg = (name: string, fallback: string) => (env[name] ? env[name]! : fallback);
  const home = env.HOME || homedir();
  const configured = socketFromConfig(join(xdg('XDG_CONFIG_HOME', join(home, '.config')), 'herdr-core', 'config.toml'));
  if (configured) return configured;
  const state = join(xdg('XDG_STATE_HOME', join(home, '.local/state')), 'herdr-core', session);
  let run: string | undefined = env.XDG_RUNTIME_DIR || undefined;
  if (!run && process.platform !== 'win32') {
    const uidRun = `/run/user/${userInfo().uid}`;
    if (isDir(uidRun)) run = uidRun;
  }
  return join(run ? join(run, 'herdr-core') : state, `${session}.sock`);
}

/** Reads a top-level `socket = "…"` from config.toml (the only key this client needs). */
function socketFromConfig(path: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) return undefined; // Past the top-level table.
    const m = /^socket\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
    if (m) return m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2];
  }
  return undefined;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A transport over a Unix socket (or Windows named pipe path). */
export function socketTransport(path: string): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const onError = (error: Error) => reject(new HcConnectionError(`cannot connect to hc at ${path}: ${error.message}`, { cause: error }));
    socket.once('error', onError);
    socket.once('connect', () => {
      socket.off('error', onError);
      let closeError: Error | undefined;
      resolve({
        write: (bytes) => socket.write(bytes),
        close: () => socket.end(),
        listen: (onData, onClose) => {
          socket.on('data', (chunk: Buffer) => onData(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
          socket.on('error', (error) => (closeError = error));
          socket.on('close', () => onClose(closeError));
        },
      });
    });
  });
}

/**
 * A transport over a child process speaking the hc protocol on stdin/stdout,
 * e.g. `['hc', 'connect']` or `['ssh', 'box', 'hc', 'connect']`.
 */
export function commandTransport(argv: string[], options: { env?: NodeJS.ProcessEnv } = {}): Transport {
  const [cmd, ...args] = argv;
  if (!cmd) throw new TypeError('commandTransport needs a command');
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'], env: options.env ?? process.env });
  let spawnError: Error | undefined;
  child.on('error', (error) => (spawnError = error));
  return {
    write: (bytes) => {
      child.stdin.write(bytes);
    },
    close: () => {
      child.stdin.end();
      child.kill();
    },
    listen: (onData, onClose) => {
      child.stdout.on('data', (chunk: Buffer) => onData(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
      child.on('close', (code, signal) => {
        const failed = spawnError ?? (code !== 0 && code !== null ? new Error(`${cmd} exited with ${code}`) : undefined);
        onClose(signal && signal !== 'SIGTERM' ? new Error(`${cmd} ended by ${signal}`) : failed);
      });
    },
  };
}

export interface ConnectOptions extends ClientOptions, SocketPathOptions {
  /** Socket path; default `defaultSocketPath()`. */
  socket?: string;
  /**
   * Start the core when its socket is missing, with `<hc> server start`.
   * Default true, like the hc CLI.
   */
  start?: boolean;
  /** The hc executable for `start`; default `hc` on PATH. */
  hcPath?: string;
}

/**
 * Connects to the local herdr-core, starting it if needed.
 *
 * ```ts
 * import { connect } from '@krishnaagrawal-dev/hc-client/node';
 * const hc = await connect();
 * ```
 */
export async function connect(options: ConnectOptions = {}): Promise<HcClient> {
  const env = options.env ?? process.env;
  const path = options.socket ?? defaultSocketPath(options);
  if (!existsSync(path) && options.start !== false) {
    await startCore(options.hcPath ?? 'hc', { ...env, ...(options.session ? { HC_SESSION: options.session } : {}) });
  }
  return HcClient.open(await socketTransport(path), options);
}

/** Connects through a command such as `['ssh', 'box', 'hc', 'connect']`. */
export function connectCommand(argv: string[], options: ClientOptions & { env?: NodeJS.ProcessEnv } = {}): Promise<HcClient> {
  return HcClient.open(commandTransport(argv, options), options);
}

/** Runs `hc server start` and waits for it. */
export function startCore(hcPath = 'hc', env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(hcPath, ['server', 'start'], { env }, (error, _stdout, stderr) => {
      if (error) reject(new HcConnectionError(`\`${hcPath} server start\` failed: ${stderr.trim() || error.message}`, { cause: error }));
      else resolve();
    });
  });
}

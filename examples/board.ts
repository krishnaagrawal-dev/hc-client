// A live board of every herdr-core terminal and what its agent is doing.
//
//   npm run build && node examples/board.ts
//
// Ctrl+C to quit. Blocked agents (waiting on you) sort to the top.

import { TerminalWatcher, connect, type Terminal } from '@krishnaagrawal-dev/hc-client/node';

const COLOR: Record<string, string> = {
  blocked: '\x1b[1;30;41m',
  error: '\x1b[31m',
  working: '\x1b[33m',
  done: '\x1b[32m',
  idle: '\x1b[90m',
};
const RESET = '\x1b[0m';
const ORDER = ['blocked', 'error', 'working', 'done', 'idle'];

const hc = await connect();
const watcher = await TerminalWatcher.start(hc);

function row(t: Terminal): string {
  const state = t.state === 'finished' ? 'finished' : (t.status?.state ?? '-');
  const color = COLOR[state] ?? '';
  const what = t.status?.msg || t.title || t.foreground?.name || t.argv.join(' ');
  return `${t.address.padEnd(8)} ${(t.name ?? '').padEnd(14)} ${color}${` ${state} `.padEnd(10)}${RESET} ${what}`.slice(0, 120);
}

function draw(): void {
  const rank = (t: Terminal) => {
    const i = ORDER.indexOf(t.status?.state ?? '');
    return t.state === 'finished' ? 99 : i < 0 ? 50 : i;
  };
  const terminals = [...watcher.terminals.values()].sort((a, b) => rank(a) - rank(b) || a.address.localeCompare(b.address));
  const blocked = watcher.blocked().length;
  process.stdout.write('\x1b[2J\x1b[H');
  console.log(`herdr-core ${hc.version} · ${terminals.length} terminals · ${blocked ? `\x1b[31m${blocked} need you\x1b[0m` : 'nobody needs you'}\n`);
  console.log('\x1b[90mADDRESS  NAME           STATUS     WHAT\x1b[0m');
  for (const t of terminals) console.log(row(t));
}

watcher.on('change', draw);
watcher.on('reset', draw);
watcher.on('close', () => process.exit(0));
draw();

process.on('SIGINT', () => {
  process.stdout.write('\n');
  hc.close();
  process.exit(0);
});

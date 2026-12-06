// Compile-time checks: `npm run typecheck` fails if these stop holding.
import type { HcClient } from '../../src/client.js';

declare const hc: HcClient;

export async function typeChecks() {
  // No params needed.
  await hc.call('server.status');
  await hc.call('terminal.list');
  // Required params are required.
  // @ts-expect-error terminal is required
  await hc.call('terminal.read');
  // @ts-expect-error terminal is required
  await hc.call('terminal.read', { lines: 5 });
  // Wrong param types fail.
  // @ts-expect-error lines is a number
  await hc.call('terminal.read', { terminal: 't1', lines: 'five' });
  // Unknown methods fail.
  // @ts-expect-error not a method
  await hc.call('terminal.nope');
  // Results are typed.
  const list = await hc.call('terminal.list', { all: true });
  const address: string = list.terminals[0]!.address;
  const run = await hc.call('terminal.run', { argv: ['npm', 'test'], name: 'tests' });
  const pid: number | null | undefined = run.pid;
  return { address, pid };
}

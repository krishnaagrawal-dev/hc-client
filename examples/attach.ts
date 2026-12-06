// Take over a herdr-core terminal from your own terminal, like `hc attach`.
//
//   npm run build && node examples/attach.ts <terminal>
//
// Ctrl+\ detaches; the program keeps running.

import { connect } from '@krishnaagrawal-dev/hc-client/node';

const target = process.argv[2];
if (!target) {
  console.error('usage: node examples/attach.ts <terminal>   (see `hc ls`)');
  process.exit(2);
}

const hc = await connect();
const stream = await hc.attach(
  { terminal: target, cols: process.stdout.columns ?? 80, rows: process.stdout.rows ?? 24 },
  // Credit output only once the local terminal has taken it: real backpressure.
  { manualCredit: true },
);

stream.on('data', (bytes) => {
  process.stdout.write(bytes, () => stream.credit(bytes.length));
});
stream.on('close', (reason) => {
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdout.write(`\r\n[${target}: ${reason.reason}${reason.exit_code != null ? ` ${reason.exit_code}` : ''}]\r\n`);
  hc.close();
  process.exit(0);
});

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (keys: Buffer) => {
  if (keys.length === 1 && keys[0] === 0x1c) {
    void stream.close();
    return;
  }
  stream.write(keys);
});
process.stdout.on('resize', () => stream.resize(process.stdout.columns, process.stdout.rows));
stream.focus(true);

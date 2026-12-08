# hc-client

[![CI](https://github.com/krishnaagrawal-dev/hc-client/actions/workflows/ci.yml/badge.svg)](https://github.com/krishnaagrawal-dev/hc-client/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@krishnaagrawal-dev/hc-client?color=666666&labelColor=333333)](https://www.npmjs.com/package/@krishnaagrawal-dev/hc-client)
[![license](https://img.shields.io/badge/license-Apache--2.0-666666?labelColor=333333)](LICENSE)

**A typed TypeScript client for [herdr-core](https://github.com/herdrdev/herdr-core) (`hc`)**, the terminal runtime your coding agents live on.

Every JSON-RPC method, typed from hc's own OpenRPC schema. Live terminal streams with flow control. A live map of every agent and whether it needs you. Zero runtime dependencies. Works in Node and in the browser.

![demo](docs/demo.gif)

```ts
import { connect, TerminalWatcher } from '@krishnaagrawal-dev/hc-client/node';

const hc = await connect();                       // finds and starts the local core
await hc.call('terminal.run', { argv: ['claude'], name: 'reviewer' });

const agents = await TerminalWatcher.start(hc);   // snapshot + live events
agents.on('change', () => console.log('waiting on you:', agents.blocked().map((t) => t.name)));
```

## Why

herdr-core exposes everything through a socket API: start terminals, read screens, type into them, wait for agents, stream events. Its protocol has two modes, a binary framing with per-channel credit, and an event stream you have to apply to a snapshot in order. Every web dashboard, phone app and plugin built on herdr reimplements that plumbing.

This package does it once, tested against a real `hc` on Linux and macOS in CI:

- **Typed from the source of truth.** Types for all 39 methods, 44 records and 27 error kinds are generated from `hc.openrpc.json`. CI fails when the generated file is stale, and a weekly job flags when herdr-core's schema moves.
- **Framed mode done right.** Attach streams and event channels with credit-based flow control (auto or manual), ordered `SIZE_CONTROL`/`RESIZE`, `AUTOMATIC_INPUT` negotiation, and no lost frames when output races the attach reply.
- **Events applied for you.** `TerminalWatcher` keeps a `Map` of terminals current through every event type, `missed` resyncs and `seq` ordering, exactly as herdr-core's events table says.
- **Any transport.** Unix socket, `hc connect` (so `ssh box hc connect` reaches a remote core), or a WebSocket to a relay for the browser. Bring your own by implementing three functions.

## Install

```sh
npm install @krishnaagrawal-dev/hc-client
```

Needs Node 20+ and herdr-core ([install](https://github.com/herdrdev/herdr-core#install)). The client targets hc protocol generation 1; the types come from herdr-core 0.1.23.

## Use

### Call any method

```ts
import { connect, isHcError } from '@krishnaagrawal-dev/hc-client/node';

const hc = await connect();
const t = await hc.call('terminal.run', { line: 'npm test', name: 'tests' });
const done = await hc.call('terminal.wait', { terminal: t.address, timeout: 600 });
console.log(done.exit_code);

try {
  await hc.call('terminal.send', { terminal: 'tests', text: 'again' });
} catch (e) {
  if (isHcError(e, 'blocked')) console.log('the agent is asking something:', e.hint);
}
```

Params and results are checked at compile time: a wrong method name, a missing `terminal` or a string where hc wants a number won't build. Cancel any call with `{ signal }` or `{ timeoutMs }`; hc gets `$/cancelRequest`.

### Attach to a terminal

```ts
const stream = await hc.attach({ terminal: 'reviewer', cols: 120, rows: 40 }, { manualCredit: true });
stream.on('data', (bytes) => xterm.write(bytes, () => stream.credit(bytes.length)));
xterm.onData((keys) => stream.write(keys));
xterm.onResize(({ cols, rows }) => stream.resize(cols, rows));
await stream.close(); // detach; the program keeps running
```

`stream.closed` resolves with why it ended, for example `{ reason: 'exited', exit_code: 0 }`. Streams are also async-iterable: `for await (const ev of stream)`.

### Watch agents

```ts
const watcher = await TerminalWatcher.start(hc, { labels: { project: 'api' } });
watcher.on('change', (address, terminal, event) => { /* re-render */ });
watcher.blocked();             // agents waiting on a person
watcher.inState('working');
```

Status comes from what programs report through OSC 7501 (`idle`, `working`, `blocked`, `done`, `error`); hc never guesses it from the screen.

### Remote cores

```ts
import { connectCommand } from '@krishnaagrawal-dev/hc-client/node';
const remote = await connectCommand(['ssh', 'build-box', 'hc', 'connect']);
```

### In the browser

The main entry has no Node imports. Give it a WebSocket to a relay that forwards bytes to an hc socket:

```ts
import { HcClient, openWebSocket } from '@krishnaagrawal-dev/hc-client';
const hc = await HcClient.open(await openWebSocket('wss://relay.example/hc'));
```

> [!WARNING]
> Anyone who can reach hc's API can run commands as your account ([herdr-core security](https://github.com/herdrdev/herdr-core/blob/master/docs/security.md)). Never forward the raw socket to people you wouldn't give a shell. Put sign-in and permissions in front of it.

## Examples

```sh
npm run build
node examples/board.ts           # live board of every terminal, blocked agents first
node examples/attach.ts reviewer # take over a terminal; Ctrl+\ detaches
```

## Develop

```sh
npm install
npm test                  # unit tests against an in-memory core
npm run test:integration  # against a real, isolated hc (needs hc on PATH)
npm run generate          # regenerate types after updating schema/hc.openrpc.json
```

Integration tests start a throwaway core with its own `HC_SESSION`, `HOME` and XDG folders, the same way herdr-core's own tests do, so they never touch your terminals.

## Status

Early (0.x), like herdr-core's protocol itself. A community project: not affiliated with herdr. Issues and ideas are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## License

[Apache-2.0](LICENSE), the same as herdr-core.

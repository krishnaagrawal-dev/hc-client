# Changelog

## 0.1.0 (2026-12-08)

- Typed `call()` for all 39 herdr-core methods, generated from `hc.openrpc.json` (herdr-core 0.1.23).
- Framed connection with `hello` handshake, side-by-side calls, cancellation and timeouts.
- `attach()`: terminal streams with auto or manual credit, RESIZE / SIZE_CONTROL / FOCUS / FACTS, AUTOMATIC_INPUT negotiation.
- `subscribe()` and `TerminalWatcher`: event streams applied to a live terminal map, with `missed` resync.
- Node transports (Unix socket with hc's path rules, `hc connect` child process) and a WebSocket transport for browsers.

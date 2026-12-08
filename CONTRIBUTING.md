# Contributing

Thanks for helping. hc-client is a small community client for herdr-core's `hc`. It is not part of herdr, and it is not affiliated with it.

## Where to start

- **Found a bug?** Open an issue with the bug report form. Include `hc --version`, your Node version and OS, and the smallest code that shows the problem.
- **Want a feature or an API change?** Open an issue first, so we agree on the shape before you write code.
- **Is the bug in hc itself** (a wrong reply, or the core crashes)? Report it to [herdr-core](https://github.com/herdrdev/herdr-core/issues), not here.
- **Found a security problem?** Follow [SECURITY.md](SECURITY.md). Don't open a public issue.

Small issues that are good for a first contribution are labeled `good first issue`.

## Set up

You need Node 20 or later. The integration tests also need herdr-core's `hc` on your `PATH`:

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
```

Fork the repo on GitHub, then:

```sh
git clone https://github.com/<your-username>/hc-client.git
cd hc-client
npm install
npm test                  # unit tests against an in-memory core
npm run test:integration  # against a real hc
```

The integration tests start their own throwaway core with its own `HC_SESSION`, `HOME` and XDG folders, so they never touch your real terminals.

## Before you open a pull request

Run the same checks as CI:

```sh
npm run check:generated
npm run typecheck
npm test
npm run test:integration
npm run build
npm run typecheck:examples
```

## Ground rules

- **Don't edit `src/generated/api.ts` by hand.** It is generated from herdr-core's schema. To pick up a new hc version, copy its `schema/hc.openrpc.json` into `schema/`, put the herdr-core commit in `schema/SOURCE_COMMIT`, and run `npm run generate`.
- **Keep the main entry browser-safe.** `src/index.ts` and everything it imports must not use `node:` modules. Node-only code goes in `src/node.ts`.
- **No runtime dependencies.**
- **A bug fix comes with a test that fails without the fix.** Use the fake core in `test/unit/fake-core.ts` for protocol behavior, and an integration test when it depends on how the real hc behaves.
- **One change per pull request.** If users would notice it, add a line to `CHANGELOG.md`.

## License

By contributing, you agree that your contribution is licensed under [Apache-2.0](LICENSE), the license of this project.

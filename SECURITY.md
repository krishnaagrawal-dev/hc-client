# Security

hc-client talks to herdr-core's socket, and that socket can start programs and type into terminals. A bug here can be serious, so please report security problems privately.

## Report a problem

Use GitHub's private reporting: on this repo, open **Security**, then **Report a vulnerability** ([direct link](https://github.com/krishnaagrawal-dev/hc-client/security/advisories/new)). Don't open a public issue.

Please include:

- what an attacker could do
- steps to reproduce
- the versions of hc-client and herdr-core (`hc --version`)

## Supported versions

Only the latest 0.x release gets fixes.

## Problems in herdr-core

If the problem is in hc itself rather than in this client, report it to [herdr-core](https://github.com/herdrdev/herdr-core/security).

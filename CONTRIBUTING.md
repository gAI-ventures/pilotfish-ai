# Contributing

pilotfish's browser core is developed here, in the open. Pull requests are reviewed and merged in this repository.

## Good first steps

- **[Send a page pilotfish cannot get through](reef/README.md).** No fix needed.
- Issues labelled [good first issue](https://github.com/gAI-ventures/pilotfish-ai/labels/good%20first%20issue).
- Fix something in the docs that confused you.

For anything large, open an issue first so nobody's work is wasted. How the code fits together:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Set up

Node 22 or later and Google Chrome.

```sh
npm ci
npm run build
npm test           # unit tests
npm run reef       # the hard pages, in a real Chrome
npm run test:e2e   # every browser test (slower)
```

`npm run reef` and `npm run test:e2e` work on Windows, macOS and Linux. Set `PILOTFISH_CHROME` to use another Chromium.

## Pull requests

1. Fork, branch, and keep the pull request to one change.
2. Add a test when behaviour changes. A fix comes with a test that fails without it.
3. Fix the general problem, not one site: no real site names or special cases in code, comments or tests.
4. For a change to a tool, its inputs or a setting, update the tables in `packages/mcp/README.npm.md`. The package build
   checks them.
5. For a change users will notice, add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).
6. Sign off each commit with `git commit -s`. It certifies the [Developer Certificate of Origin](https://developercertificate.org):
   you wrote the change, or have the right to submit it under this repository's MIT license.

Using an AI assistant is fine. You are responsible for what you submit: understand it, run it, and answer the review yourself.

A maintainer reviews every pull request, and nobody pushes to `main` directly. All checks must pass.

## What belongs here

The core: talking to Chrome, reading pages, acting on them, the MCP server and the SDKs. It runs on the user's own
machine and makes no model calls.

Not here: getting around bot checks, blocks, paywalls or rate limits, and anything that hides automation from a site.

The maintainers also use this core in pilotfish's hosted service. A change merged here is reviewed separately before it
is used there, and that never delays your pull request.

## Conduct and security

Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md). Report security problems privately: [SECURITY.md](SECURITY.md).

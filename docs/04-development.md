# Development

Run the React UI and the Bun daemon from a source checkout.

## Prerequisites

- Node.js 20 or later + npm (frontend)
- [Bun](https://bun.sh/docs/installation) 1.x (daemon)

## Setup

```sh
git clone https://github.com/goniszewski/grimoire.git
cd grimoire

npm install
cd daemon && bun install
cd ..
```

## Run

**Terminal 1 — start the daemon first** and wait until it answers health checks:

```sh
npm run daemon:dev
curl http://127.0.0.1:3210/health
```

**Terminal 2 — then start the UI:**

```sh
npm run dev
```

- UI: [http://127.0.0.1:8080](http://127.0.0.1:8080) (talks to the daemon on `3210`)
- Daemon: [http://127.0.0.1:3210](http://127.0.0.1:3210)

If only the Vite app is running, the UI will look dead until the daemon is up.

## Useful commands

```sh
npm run lint
npm run type-check
npm run test
npm run test:daemon
npm run test:e2e
npm run build
npm run check
npm run release:metadata:check
```

Homebrew-specific validation requires Homebrew and performs a disposable
install through a local tap:

```sh
npm run test:homebrew
```

The public tap uses this same repository:

```sh
brew trust --formula goniszewski/grimoire/grimoire
brew tap goniszewski/grimoire https://github.com/goniszewski/grimoire.git
```

`npm run test:homebrew:published` checks that public path, including an online
formula audit. Run on a disposable host with no existing Grimoire Homebrew
installation or data. The smoke verifies CLI aliases, exact service version,
reinstall preservation of the database/configuration, restart, and explicit
uninstall preservation. It removes test-created data afterward.

The script isolates runtime settings and Homebrew trust using a temporary
configuration directory. `HOMEBREW_TEST_PORT=13210` selects another loopback
port using [Homebrew service environment overrides](https://docs.brew.sh/Manpage#services-subcommand), so an existing native
daemon can keep running. This requires a Homebrew version supporting service
environment files; the default port remains 3210.

For pre-publication testing, download and verify the signed release archives
first, then provide their directory in local mode. Homebrew verifies the
formula SHA-256 against the supplied archive; this does not prove public
asset availability. Set the working-tree formula URLs and checksums to those
exact candidate archives before running this command:

Archives after v1.3.0 use `grimoire-<version>-<platform>.tar.gz`, with matching
`.sha256` and `.asc` files. Published v1.3.0 and older downloads keep their
`little-imp-` names. The directory inside each archive remains `little-imp-`
for installer compatibility.

```sh
HOMEBREW_TEST_ARCHIVE_DIR=/absolute/path/to/verified-archives \
HOMEBREW_TEST_EXPECTED_VERSION=1.5.0 \
HOMEBREW_TEST_PORT=13210 npm run test:homebrew
```

For an actual upgrade, also set
`HOMEBREW_TEST_UPGRADE_FROM_FORMULA=/absolute/path/to/v1.2.0/grimoire.rb`.
The script installs that older formula, starts and stops the service, then
copies the working-tree formula into the test tap and runs `brew upgrade`.
A saved bookmark and edited `.env` are checked after restart and uninstall.
It requires the version to change and verifies preservation and service health
at the requested target version. Supply both archives when using local cache
mode. Without the older formula, the test exercises a same-version reinstall.

For the v1.3 release, after merging an approved PR into `main`:

1. Require a clean `main` at the exact remote commit and a `v1.5.0` tag at
   that commit. Build both archives from that checkout with
   `npm run package:release`, then sign them with
   `scripts/sign-release-artifacts.sh`. Run
   `npm run release:final:check` to verify the tag, source provenance,
   checksums, and detached signatures.
2. Publish the signed archives, checksums, manifest, and public signing key
   from that exact build. Only then run
   `npm run release:formula:prepare -- release/release-manifest.json` and
   update the one-command installer default and published-version docs.
   Commit the reviewed public formula and metadata changes to `main`.
   If any archive changes, rebuild, sign, and verify it again before updating
   pins. No separate tap repository is needed.
3. Run `HOMEBREW_TEST_EXPECTED_VERSION=1.5.0 npm run test:homebrew:published`
   on clean macOS and Linux Homebrew hosts. Record the public URL/download,
   service health, and data-preservation results before declaring support.

Local mode copies the current working-tree formula into its disposable tap,
so uncommitted formula edits are included. Archive URLs determine the release
installed; it does not build the current source checkout.

If tooling is missing in a constrained environment:

```sh
npm run tools:setup
export PATH="$PWD/local/bin:$PATH"
```

## Pre-release security and integrity checklist

Before publishing a release, every item below must hold on the exact release
commit. Most are enforced by CI on every pull request; run the local commands
once against the release candidate as well.

- `npm run check` passes: lint, type-check (frontend + daemon), unit and
  daemon tests, API docs drift check, production build, task-board validation
  (`npm run task-board:check`), and the production dependency audit
  (`npm run audit:production`).
- The production dependency audit has no unreviewed findings. Every remaining
  finding must be registered in
  [security-audit-exceptions.json](security-audit-exceptions.json) with an
  owner, an applicability note, and an unexpired review date; expired or
  unregistered findings fail the audit.
- CI `Quality Gates` is green on the release commit, including the browser
  e2e jobs: mocked daemon flows (`e2e-mocked`), real isolated daemon core
  journey (`e2e-real-daemon`), and the static demo smoke (`demo`).
- Request-body caps are verified by focused daemon tests: declared,
  chunked, and under-declared oversized bodies are rejected with `413`.
  Limits: 256 KiB default for mutating routes; 64 KiB for backup, restore,
  reprocess, integration-token, and other control routes; 640 KiB for
  `POST /bookmarks` and `PUT /bookmarks/:id` (notes up to 100 000
  characters); `/capture` 256 KiB; `/settings` 512 KiB; `/import` and
  `/import/preview` 10 MiB. The source of truth is `bodyLimitFor` in
  `daemon/src/server.ts`. See [SECURITY.md](../SECURITY.md) for the full
  boundary.
- The daemon remains loopback-only by default (`127.0.0.1:3210`, Docker
  `127.0.0.1:3210:3210`); any non-loopback origin must be an exact
  `CORS_ORIGINS` entry behind an authenticated proxy, never a wildcard.
- Release archives are built from the tagged commit, signed, and verified
  with `npm run release:final:check` before the formula and installer pins
  are updated (see the release steps above).

See [CONTRIBUTING.md](../CONTRIBUTING.md) for contribution expectations.

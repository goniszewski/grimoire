<div align="center">
  <img alt="Grimoire Logo" src="public/grimoire_logo_300.webp">
  <h1>Grimoire</h1>
  <p>Save, search, and organize the knowledge that matters to you — all local, all private.</p>
</div>

<br>

[![Quality Gates](https://github.com/goniszewski/grimoire/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/goniszewski/grimoire/actions/workflows/quality.yml)
![Release target](https://img.shields.io/badge/release-1.6.1-7c3aed)
![Bun 1.x](https://img.shields.io/badge/Bun-1.x-black)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Grimoire is a local-first bookmark manager for people who save technical resources and need to find them later. Save links, import browser bookmarks, extract readable content, search by keyword or meaning, and let optional AI providers summarize and organize your library — while your data stays on your machine.

> [!NOTE]
> The current Grimoire application is a complete rewrite — a fresh start for the project. The legacy Grimoire (v0.5.x, SvelteKit-based) is preserved on the [`legacy/v0.x`](https://github.com/goniszewski/grimoire/tree/legacy/v0.x) branch.
> Coming from v0.5.x? Grimoire 1.1.0 includes an **experimental** `grimoire migrate` tool for v0.5 SQLite data. See the [migration guide](./docs/migration.md) before applying it.
> Everything remains **local-first**, **private**, and **100% open source** under the MIT license.

The current source and repackaged builds use `grimoire` as the primary CLI
name; `littleimp` remains a compatibility alias. The already-published v1.1.0
archive predates this rename and exposes `littleimp` when used directly.

## Contents

- [Screenshots](#screenshots)
- [Quick Start](#quick-start)
- [Try the Public Demo](#try-the-public-demo)
- [What Grimoire Does](#what-grimoire-does)
- [How It Works](#how-it-works)
- [Install And Upgrade Paths](#install-and-upgrade-paths)
- [Data, Privacy, And Security](#data-privacy-and-security)
- [Configuration](#configuration)
- [Backups And Restore](#backups-and-restore)
- [Migration From v0.5](#migration-from-v05)
- [Local Integrations](#local-integrations)
- [Development](#development)
- [Documentation](#documentation)

## Screenshots

The screenshots below use synthetic demo data.

| Library | Search | Bookmark detail |
| --- | --- | --- |
| ![Grimoire library list with categories, domains, tags, and processing badges](./docs/assets/library-list-overview.png) | ![Search overlay with a design query against the bookmark library](./docs/assets/ai-command-palette-search-state.png) | ![Bookmark detail drawer showing notes, tags, category, actions, and related bookmarks](./docs/assets/bookmark-detail-standard.png) |

| Settings and browser integration | Import flow | Mobile library |
| --- | --- | --- |
| ![Grimoire settings screen with browser integration and local configuration controls](./docs/assets/settings-long-form.png) | ![Import dialog showing a successful browser bookmark import queued for processing](./docs/assets/import-bookmarks-success.png) | ![Mobile Grimoire library view with compact controls and bookmark cards](./docs/assets/mobile-library-stack.png) |

## Quick Start

### Try the Public Demo

Explore the [hosted Grimoire demo](https://goniszewski.com/grimoire/demo/)
without installing anything. The demo is a static, client-only profile of the
real Grimoire UI. It uses synthetic fixtures and an in-memory API in the
browser; it does not start the daemon, create an account, or persist a hosted
library.

To run the same demo locally:

```sh
npm install
npm run build:demo
npm run preview:demo
```

Open the local preview at `http://127.0.0.1:4173`.

### Source Checkout

This is the recommended development path. It works from a public clone and does not
depend on release assets.

```sh
git clone https://github.com/goniszewski/grimoire.git
cd grimoire

npm install
cd daemon && bun install
cd ..
```

Start the daemon and frontend in separate terminals:

```sh
npm run daemon:dev
```

```sh
npm run dev
```

Open the Vite app at `http://127.0.0.1:8080`. The app talks to the daemon at
`http://127.0.0.1:3210`.

### Docker

Docker serves the built frontend and daemon API from one loopback-bound port.

```sh
docker compose up -d
curl http://127.0.0.1:3210/health
```

Open `http://127.0.0.1:3210`.

## What Grimoire Does

- Saves public `http` and `https` URLs from the app, API, MCP, import flow, or
  browser bookmarklet.
- Extracts readable content from normal web pages, PDFs, GitHub repositories,
  GitHub issues, StackOverflow/StackExchange pages, and YouTube
  metadata/transcripts where available.
- Stores bookmarks, content, tags, categories, jobs, notes, timeline events,
  backups, and settings locally in SQLite and local files.
- Searches with SQLite FTS5 keyword search, semantic embedding search, or a
  hybrid ranking mode.
- Supports archive, trash, read state, read-later flags, pinning, notes,
  category/tag management, import/export, backup/restore, diagnostics, and
  local update checks.
- Runs without AI providers. Optional providers include OpenAI, Ollama,
  Anthropic, OpenRouter, DeepSeek international, Cheaper Inference, Requesty,
  Atlara, a LiteLLM proxy, and custom OpenAI-compatible chat or embeddings endpoints.
  LLM and embedding providers are configured independently, and optional
  fallback LLM providers cover provider outages.

## How It Works

Grimoire has two runtime parts:

- Frontend: React 18, Vite, TypeScript, Tailwind CSS, and Radix UI primitives
  under `src/`.
- Daemon: Bun, Hono, and SQLite under `daemon/`, listening on
  `127.0.0.1:3210` by default.

Bookmark ingestion is progressive:

```text
save URL
  -> enqueue durable SQLite job
  -> fetch public content
  -> extract readable text and metadata
  -> enrich with optional AI summary, tags, and category
  -> create optional embeddings
  -> update search indexes
```

Bookmarks are visible immediately after save. Pipeline failures keep the
bookmark usable and expose retry/reprocess controls.

## Install And Upgrade Paths

### Native Source Install

The source installer copies daemon files, installs production dependencies,
builds the frontend, writes a default config, registers the user service, and
starts the daemon. It installs `grimoire` under `~/.local/bin` and keeps
`littleimp` there as a compatibility alias.

```sh
cd daemon
./install.sh
```

Upgrade from an unpacked source checkout or release archive:

```sh
cd daemon
./install.sh --upgrade
```

Uninstall while preserving data:

```sh
cd daemon
./install.sh --uninstall
```

Purge data only when you intentionally want to remove the local library. Purge
also deletes `~/.config/littleimp/config.json` (provider API keys, S3
credentials, PIN hash), which a Homebrew install for the same user shares:

```sh
cd daemon
./install.sh --uninstall --purge
```

### Homebrew

Grimoire v1.6.1 is available through Homebrew. Homebrew is an **optional,
secondary** install path: the one-command installer above is the primary,
beta-validated path (macOS arm64 and Ubuntu/Debian), and Homebrew issues do not
gate the beta. The main Grimoire repository serves as the tap; the explicit URL
avoids requiring a separate `homebrew-grimoire` repository. Install it with:

Current Homebrew releases require explicit trust for non-official taps, so
trust only this formula:

```sh
brew trust --formula goniszewski/grimoire/grimoire
brew tap goniszewski/grimoire https://github.com/goniszewski/grimoire.git
brew install grimoire
brew services start grimoire
```

Use `brew upgrade grimoire` for Homebrew upgrades. Homebrew-managed data is
kept under `$(brew --prefix)/var/little-imp`; it is separate from the native
`~/.local/share/littleimp` directory and is not migrated automatically.

The public macOS Homebrew path passed install, service startup, reinstall,
and uninstall checks with data preservation for v1.3.0. Upgrading from v1.2 to v1.3 was
also validated. Linux Homebrew remains unverified; use the native Linux archive
or Docker Compose there.

## Data, Privacy, And Security

Native installs keep user data under `~/.local/share/littleimp/`.

| Path | Contents |
| --- | --- |
| `~/.local/share/littleimp/littleimp.db` | SQLite database |
| `~/.local/share/littleimp/.env` | Daemon environment overrides, read at startup |
| `~/.local/share/littleimp/dist/` | Built frontend served by the daemon |
| `~/.local/share/littleimp/backups/` | Local snapshots and encrypted packages |
| `~/.local/share/littleimp/restore-rollbacks/` | Pre-restore rollback copies |
| `~/.local/share/littleimp/logs/` | Daemon logs |

Runtime user settings live at `~/.config/littleimp/config.json`. Homebrew
installs keep Homebrew-managed data under `$(brew --prefix)/var/little-imp`.

Grimoire is local-first and loopback-first:

- Native daemon default: `127.0.0.1:3210`.
- Docker host port default: `127.0.0.1:3210:3210`.
- General REST routes are intended for first-party loopback use.
- MCP and protected capture endpoints require managed local integration bearer
  tokens.
- Public-network exposure is not a supported mode; put an authenticated tunnel,
  VPN, or reverse proxy in front of it if you deliberately need remote access.

The static public demo is a separate client-only build: it ships synthetic
fixtures, keeps session mutations in memory, makes no daemon or provider
requests, and uses no cookies, third-party scripts, or fingerprinting.

See [SECURITY.md](./SECURITY.md) for the supported network boundary.

## Configuration

The installed daemon (native, Homebrew, or Docker, all of which run with
`NODE_ENV=production`) reads environment variables at startup and, for any
variable that is not already set, falls back to `<DATA_DIR>/.env` (`~/.local/share/littleimp/.env`
for native installs, `$(brew --prefix)/var/little-imp/.env` for Homebrew). Edit
that file and restart the daemon to apply changes. Variables set by the service
definition or the environment win over the file: the native LaunchAgent and
systemd unit, the Homebrew service, and the Docker image pin `HOST`, `PORT`,
`DATA_DIR`, `NODE_ENV`, and `LOG_FORMAT`, so change those in the service
environment instead (native service files are rewritten on upgrade).

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address. Keep localhost for security. |
| `PORT` | `3210` | Daemon HTTP port. |
| `DATA_DIR` | `~/.local/share/littleimp` | Database, backups, and logs. Not read from the `.env` file itself. |
| `CORS_ORIGINS` | none in production; the Vite dev-server origins (`:8080`, `:5173`) otherwise | Comma-separated exact browser origins trusted for writes, in addition to the daemon's own origin. Required for an authenticated reverse proxy or a non-default browser-facing port, for example `https://grimoire.example.com`. Paths, credentials, and wildcards are not accepted. |
| `ALLOWED_HOSTS` | none | Comma-separated extra hostnames accepted in the `Host` header. `localhost`, IP addresses, and the hostnames in `CORS_ORIGINS` are always accepted. |
| `NODE_ENV` | `development` (installed services set `production`) | Use `development` for local development logging. |
| `LOG_FORMAT` | `pretty` in development, `json` in production | `json` or `pretty`. |

AI and embedding settings are managed in Settings and persisted in
`~/.config/littleimp/config.json`. Secret fields are redacted in API responses,
diagnostics, and portable settings backups.

## Backups And Restore

Settings and the packaged `grimoire` CLI can create, verify, encrypt, and
restore local backup snapshots. The legacy `littleimp` command remains
available as a compatibility alias. Each normal snapshot contains:

- `snapshot.db`
- `manifest.json`
- `checksums.sha256`
- `data/settings.json`
- `media-cache/` files for bookmarks with cached media (so snapshots can be
  much larger than the database)

CLI examples:

```sh
grimoire backup create
grimoire backup list
grimoire backup verify --file ~/.local/share/littleimp/backups/BACKUP_NAME
grimoire backup restore BACKUP_NAME --yes
```

Encrypted package examples:

```sh
LITTLEIMP_BACKUP_PASSWORD='use-a-long-unique-password' \
  grimoire backup create --encrypt --output ~/Desktop/little-imp-backup.enc

LITTLEIMP_BACKUP_PASSWORD='use-a-long-unique-password' \
  grimoire backup verify --encrypted --file ~/Desktop/little-imp-backup.enc
```

Restores verify checksums, create a rollback directory, replace local data, and
return a restart command plus `/health` URL. They keep this device's local
secrets and its backup destination, schedule, and S3 settings; see
[Backups](./docs/03-using-grimoire.md#backups).

## Migration From v0.5

The experimental v0.5 migrator imports one owner's SQLite library, categories,
tags, and available local media into Grimoire 1.x. Start with `inspect`, review
an `apply --dry-run`, then apply with `--yes`:

```sh
grimoire migrate inspect --data-dir /path/to/grimoire/data
grimoire migrate apply --data-dir /path/to/grimoire/data --owner YOUR_USERNAME --dry-run
grimoire migrate apply --data-dir /path/to/grimoire/data --owner YOUR_USERNAME --yes
```

See the complete [migration guide](./docs/migration.md) for archive inputs,
owner-password verification, duplicate handling, and unsupported PocketBase
backups.

## Local Integrations

### REST API

The generated API reference is [API.md](./API.md). The source contract is
[docs/api-contract.json](./docs/api-contract.json), generated from
`daemon/src/api/contract.ts`.

```sh
curl http://127.0.0.1:3210/health
```

### MCP

Grimoire exposes Streamable HTTP MCP at `http://127.0.0.1:3210/mcp`. Create
a local integration token first:

```sh
curl -X POST http://127.0.0.1:3210/integration-tokens \
  -H "Content-Type: application/json" \
  -d '{"name":"Local MCP client"}'
```

Use the returned token as `Authorization: Bearer ...`.

### Browser Bookmarklet

Settings -> Browser Integration can create a token-backed bookmarklet. Drag it
to your browser bookmarks bar, then click it on a page to capture the current
URL, title, and selected text into Grimoire.

The bookmarklet opens a short-lived local Grimoire capture window so restrictive
page CSPs (including GitHub's) cannot block the request. Grimoire reports
success only after the daemon confirms the capture. Allow popups for the page
if your browser blocks the capture window.

The bookmarklet embeds an integration token. Treat it like a password.
Bookmarklets created before the current bridge flow must be replaced after an
upgrade; create a new token because the old full secret cannot be recovered.

## Development

```sh
npm install
cd daemon && bun install
cd ..
```

Core commands:

```sh
npm run dev
npm run daemon:dev
npm run lint
npm run type-check
npm run test
npm run test:daemon
npm run test:e2e
npm run build
```

Homebrew-specific validation requires Homebrew and performs a disposable
install through a local tap:

```sh
npm run test:homebrew
```

`npm run test:homebrew:published` exercises
the one-argument `brew tap goniszewski/grimoire` path.

Full local quality gate:

```sh
npm run check
```

If `node`, `npm`, `npx`, or `bun` are missing in a sandboxed environment, run:

```sh
npm run tools:setup
export PATH="$PWD/local/bin:$PATH"
```

Then rerun the normal commands.

## Documentation

Guides in this repo (also on the web at **[goniszewski.com/grimoire](https://goniszewski.com/grimoire/)**):

- [Docs index](./docs/README.md)
- [Introduction](./docs/01-intro.md)
- [Quick start](./docs/02-quick-start.md)
- [Using Grimoire](./docs/03-using-grimoire.md)
- [Migration from v0.5](./docs/migration.md)
- [Development](./docs/04-development.md)
- [Install without Docker](./docs/05-install-without-docker.md)
- [Remote access](./docs/06-remote-access.md)
- [FAQ](./docs/faq.md)

Reference and engineering:

- [API Reference](./API.md)
- [API Contract](./docs/api-contract.json)
- [Diagnostics](./docs/diagnostics.md)
- [Docker Deployment](./docs/docker-deployment.md)
- [Security Policy](./SECURITY.md)
- [Contributing Guide](./CONTRIBUTING.md)

## Changelog

See [CHANGELOG.md](./CHANGELOG.md).

## License

MIT. See [LICENSE](./LICENSE).

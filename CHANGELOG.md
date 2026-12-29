# Changelog

All notable changes to Grimoire will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Fallback LLM providers: an ordered, optional list under Settings. When the
  primary provider fails during enrichment, Grimoire tries each fallback in
  turn (each keeps its own credentials). Local database errors are never
  retried against a fallback. New `ai.fallbacks` setting,
  `runtime.llm_fallbacks` capability report, and `POST /settings/test-ai?provider=`
  to test one provider.
- Embedding providers now have their own connection details:
  `ai.embeddings.ollama.base_url` and `ai.embeddings.openai.api_key`, so a
  remote LLM can be combined with local (Ollama) embeddings. Empty values fall
  back to the LLM provider's URL/key, so existing setups are unchanged.
- `POST /settings/test-embeddings` and a "Test embeddings" button; embedding
  presets (Local Ollama, OpenAI, self-hosted) and an embedding status line.
- Settings: sticky Save/Discard bar for AI edits, unsaved-changes prompts,
  section navigation that follows scrolling, an Integrations section, and a
  confirmation before "Reprocess all". Backup cards are ordered folder →
  schedule → remote → create/restore.

- Diagnostics (Settings and `GET /diagnostics`) list fallback LLM providers in
  order as `providers.llm_fallbacks`, with redacted URLs and no secrets.
- `GET /bookmarks/status` returns the processing status of many bookmarks at
  once. List pages use it instead of one request per card.

### Changed
- "Rebuild embeddings" is disabled until an embedding provider is saved
  (previously it queued jobs that all failed).
- Switching the embedding provider between OpenAI and Ollama swaps the model
  to that provider's default unless you typed a custom one.
- `Settings.tsx` was split into section components under `src/pages/settings/`.
- **Check before upgrading:** `LLM_API_KEY` is now used for embeddings only
  when the embedding endpoint is `api.openai.com` or the same address as
  `LLM_BASE_URL`. If `EMBEDDING_BASE_URL` points anywhere else, set
  `EMBEDDING_API_KEY` or save an embedding key in Settings.
- Settings rejects provider URLs with embedded credentials, and credentials in
  already saved URLs are removed from API responses.
- The bookmark list, trash, search and related-bookmark endpoints answer 422
  to an invalid or zero `limit` or an invalid `offset`, and the list also to an
  `archived` value other than `true` or `false`. These were replaced with
  defaults before.
- `GET /updates/check` accepts the `source` parameter again. Private and
  loopback addresses are refused.
- Semantic search is faster on large libraries (adds a database index).

### Fixed
- Deleting a tag no longer passes an extra argument to the API client.
- Unsaved S3 credentials are no longer wiped when an unrelated settings
  refetch occurs.
- Bookmarks left unprocessed because the daemon stopped before queueing them
  are now queued at startup.

### Security
- After 30 failed integration token attempts within a minute, token-protected
  routes answer 429 until the attempts age out, for valid tokens too.
- Error messages from AI providers no longer include the provider's reply,
  which could repeat your API key in the app, the logs or the bookmark's
  failure record.

## [1.6.2] - 2026-12-23

### Changed
- A browser request for `GET /search` in semantic or hybrid mode now needs the
  `X-LittleImp-Frontend` header, which the app sends. Scripts and other
  non-browser clients are unaffected.

### Security
- The bookmarklet no longer carries an integration token. A page saved with an
  older bookmarklet could read its token and later add bookmarks with it
  (GHSA-vp4q-j46w-q97p). **Delete old bookmarklets, revoke their tokens, and copy
  the new one from Settings → Browser Integration.** The capture window now shows
  what will be saved and waits for you to click **Save**.

## [1.6.1] - 2026-12-11

### Fixed
- Testing the AI connection no longer fails with "LLM returned empty content" for
  reasoning models, and sends one request instead of up to three, so a rate
  limit is not made worse. Rate-limit errors now say what happened.
- Bookmark enrichment allows reasoning models room to answer, and DeepSeek is
  asked not to think before categorising.
- The Add dialog accepts a list pasted from Safari's **Copy Links**, which puts
  each tab's title above its link. The title lines are skipped instead of being
  reported as invalid URLs.

## [1.6.0] - 2026-12-10

### Added
- Requesty is available as an AI provider in Settings, with its own API key,
  base URL and model. The key is left out of backups (#287).

### Changed
- Installed daemons no longer trust the dev-server origins (`localhost:8080`,
  `localhost:5173`) by default. Only the daemon's own origin and `CORS_ORIGINS`
  are trusted, so add a dev UI origin there if you need it.
- The daemon now reads `<DATA_DIR>/.env` at startup (native, Homebrew and
  Docker) for variables the service does not already set, so `CORS_ORIGINS`,
  `ALLOWED_HOSTS` and provider keys placed there take effect.
- `config.json` now stores only the settings you changed, not values that come
  from the environment (S3 credentials, backup schedule, AI provider). Values
  written by earlier versions stay and take priority until you remove them.
- `install.sh --uninstall --purge` now also deletes
  `~/.config/littleimp/config.json` (API keys, S3 credentials, PIN hash) and any
  `config.json.corrupt-*` or `config.json.tmp-*` copies.
- The installer refuses to overwrite a kept `.daemon.previous` left by an
  earlier failed upgrade unless you pass `--force`.
- Restoring a backup now keeps this device's backup destination, schedule and
  S3 settings. They come from the backup only when unset here, and a backup's
  folder is used only if it exists and is writable on this device.
- Date-time filters (saved date, last opened) must include `Z` or a UTC offset,
  or the API returns 422. Date-only values still work.
- Backup schedules that run more often than hourly, or never, are rejected. An
  unusable saved schedule is reported as an error and replaced by a daily run at
  03:00.
- Backup retention now deletes only scheduled snapshots made by this device.
  Manual snapshots, encrypted packages and other devices' snapshots are never
  pruned, so several devices can share a synced backup folder (iCloud, Dropbox).
  Every device sharing a folder must run this version or later; an older version
  still prunes the whole folder. Scheduled snapshots made before this version
  count as this device's only in the default backup folder.
- Each install now has a device ID in `<DATA_DIR>/device.json`, tied to the
  machine, so a copied data folder on new hardware gets its own ID. Snapshots
  record a device label instead of the host name ("macOS device a1b2c3" by
  default). Rename it in Settings; the backup list in Settings and
  `grimoire backup list` show which device made each snapshot.
- Encrypted backup packages and S3 uploads leave out media above 512 MiB and
  show a warning (`media_omitted`). The database is always included.

### Security
- The one-command installer (`install.sh`) now refuses releases without a
  detached signature, and refuses machines without `gpg`, unless
  `LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1` is set. On macOS, install gnupg first
  (`brew install gnupg`).
- App Lock now protects every page. Before, opening any route other than the
  library or Later (for example Settings, Tags or Archive) skipped the lock, and
  returning to the library locked again every time.
- The OpenAI key saved in Settings is never sent to a non-OpenAI embedding host.
- Restoring a backup no longer brings back integration tokens that were revoked
  or rotated after the backup was taken.
- Docker images no longer include `.env` files from any folder, such as a
  developer's `daemon/.env`.
- Query strings and fragments, where tokens often appear, are removed from URLs
  in logs and fetch error messages, including blocked-fetch errors and job
  failure records.
- CSV export no longer lets a bookmarked page's title inject spreadsheet
  formulas (CWE-1236). Fields starting with `=`, `+`, `-`, `@`, a tab or a
  carriage return are prefixed with `'` and quoted, so Excel, LibreOffice and
  Google Sheets show them as text.

### Fixed
- The app no longer shows a blank page when Google Fonts can't be loaded
  (offline or blocked).
- An unreadable `config.json` is no longer replaced by defaults on the next
  settings save. A copy is kept as `config.json.corrupt-<timestamp>` (or saving
  is refused if none can be made), and settings are written atomically.
- Scheduled backups now follow the real cron time, catch up after the daemon was
  stopped or the machine slept, write to the configured folder and upload to S3
  when configured. Cron steps, ranges, lists and days of the month now work.
- Backups now include cached media (screenshots, images, favicons, migrated
  uploads) and restore brings it back. A media file that can't be copied is
  skipped and counted, and the database backup is kept.
- Restoring a backup no longer permanently deletes media of bookmarks added
  after it. That media is moved to the restore rollback folder.
- Restoring a backup with invalid settings no longer blocks the restore. The
  invalid parts are dropped and listed in the result's warnings.
- A failed S3 upload during a backup is now reported instead of looking like a
  success: Settings shows a warning and `grimoire backup create` prints it and
  exits with status 1.
- A backup or restore can no longer overlap another one. A scheduled backup
  skips its run while one is in progress.
- An interrupted encrypted backup no longer leaves a truncated
  `.littleimp-backup.enc` that blocks retries.
- Restore and rollback instructions now use the right commands on macOS
  (`launchctl unload`/`load -w`, so launchd can't undo them) and Homebrew
  (`brew services`). Docker volume backup commands no longer produce an empty
  archive.
- `install.sh --upgrade` stages the new version before stopping the running
  daemon, and restores the previous install and service if a later step fails.
  On macOS the LaunchAgent is unloaded so the daemon isn't restarted
  mid-upgrade.
- Re-running `grimoire migrate apply` without `--merge` no longer restores
  bookmarks you moved to Trash. They stay in Trash and are reported as skipped.
  With `--merge` they are restored. Dry run reports the same counts.
- `grimoire migrate apply` prints how many bookmarks were restored from Trash or
  left in Trash.
- `migrate inspect` and `apply` now read a v0.5 `db.sqlite` copied without its
  `-wal`/`-shm` files, without creating files next to it. Unreadable, locked or
  busy databases give a clear error.
- Migrated v0.5 bookmarks keep their original updated time, and bare origins
  keep the trailing slash (`https://example.com/`), so saving the same page
  later no longer creates a duplicate.
- `migrate apply` always shows failed and skipped bookmarks and summarizes
  legacy notices in one line each. `--merge --dry-run` no longer reports
  categories the real run wouldn't create.
- Media migrated from v0.5 no longer counts toward the 250 MB media cache limit,
  so newly saved bookmarks keep their images.
- The app lock now covers every page (Archive, Trash, Tags, Settings and the
  rest), and unlocking once no longer re-prompts when you return to the library.
- Importing or capturing with a chosen category no longer replaces it with an AI
  category.
- Retry and reprocess no longer erase stored AI summaries, overwrite
  descriptions with raw page text or replace stored content when extraction
  fails. Reprocessing with "replace AI fields" drops the stale summary.
- Page, LLM, embedding, YouTube and media requests now time out even when the
  server stalls after sending headers, so the job queue no longer hangs.
- A job interrupted by a crash now counts as an attempt. After the last one it
  is marked failed with a Retry button instead of re-running on every start.
- Trash purge and the organization agent now run every 24 hours even when the
  daemon restarts more often.
- GitHub pull request, file, wiki, release and commit links are no longer saved
  as the repository README.
- Article extraction no longer stops at the first nested `</div>`, and HTML
  entities such as `&#8217;` and `&mdash;` are decoded.
- HTML pages served at a `.pdf` path (for example GitHub file viewers) are
  extracted as HTML. Only real PDF content types go to the PDF extractor.
- Hybrid search paging is stable: the total and page contents no longer change
  with the offset.
- Renaming a bookmark while it is processed no longer leaves search on the old
  title.
- Rejected category-merge suggestions no longer return on every organization
  agent run, and a rejected pair is never merged automatically.
- Deleting or merging a category no longer fails when a subcategory has the same
  name as one at the destination. The moved subcategory is renamed, e.g.
  "News (2)".
- Undoing a Revisit decision reverts only what that decision changed. Revisit
  shows an error with Retry when Later can't load, and postponing two cards in a
  row with the same delay works.
- Assigning a missing category returns 422 "Category not found". A URL with
  surrounding whitespace no longer creates a duplicate bookmark, and notes up to
  100 000 characters can be saved, including multi-byte text.
- Blank tag names are ignored when editing tags, and creating a tag with a
  non-object JSON body returns 422.
- Saved-date and last-opened filters (and filtered exports) use your local
  calendar days instead of shifting by a day ahead of UTC, and the public demo
  applies them and all selected tag filters, with the all/any setting.
- Opening a bookmark from the command palette, Related bookmarks or a share link
  shows live tags, notes, pin and read state, so a second tag edit no longer
  erases the first. The detail also picks up content and summary when
  processing finishes.
- Tags added in the bookmark detail are normalised like in the Add dialog, and
  category edits accept any letter case, can clear the category and report
  unknown or ambiguous names.
- Bulk Move to category, bulk Later and failed saves now show errors instead of
  claiming success. A failed update no longer undoes other updates made at the
  same time.
- Restoring from Trash and unarchiving now refresh sidebar counts and search
  results.
- Trash and Archive show an error with Retry when loading fails instead of
  looking empty. Empty trash now deletes more than 500 items and reports ones it
  couldn't, and Archive loads beyond the first 500. The Trash header and the
  Empty trash dialog show the exact number of items.
- Renaming or deleting a tag, or merging categories, no longer leaves the
  library stuck on a filter that no longer exists. A tag filter picked just
  after creating the tag is kept.
- Removing a tag filter that came from a tag link also clears it from the
  address bar, and "Browse all" from Later no longer restricts later visits.
- A failed page load keeps showing the error instead of jumping back to page 1,
  and a page whose code fails to load after an update offers a reload.
- Bookmarks can be opened, selected and edited with the keyboard in list and
  grid view, and filter chips, tag removal and the category badge are keyboard
  accessible.
- The Add bookmark shortcut is now N (Cmd/Ctrl+N is reserved by browsers) and no
  longer fires while a button or select has focus. The shortcut sheet shows Ctrl
  or ⌘ for your platform.
- Escape now closes the bulk-delete, Move and category-edit dialogs without
  clearing the selection or saving, and clicking the "Move to trash?" backdrop
  no longer opens the bookmark detail.
- Import and Preferences (including App Lock) are reachable on narrow screens
  from a new header menu.
- Settings no longer discards unsaved AI, embeddings, S3 or backup-schedule
  edits when reloaded, and editing one category's metadata no longer saves its
  values onto the next category you open.
- Import Bookmarks can be used with the keyboard, no longer resets the preview
  when you edit a mapping name, and no longer hangs if the progress connection
  drops. The library refreshes when a mid-import dialog close finishes.
- The first-run guided tour is now an accessible modal dialog that takes focus,
  keeps it and closes with Escape.
- The update check honours `LITTLEIMP_UPDATE_SOURCE`, the update banner stays
  after you leave the library, and an upgraded install stops offering the
  release it already has.
- A successful embedding refresh clears the previous embedding failure, and the
  MCP `bookmark://{id}` resource now returns the bookmark.

### Performance
- Search-index updates no longer scan the whole index. Deleting a tag used on
  thousands of bookmarks, editing tags, renaming and deleting bookmarks are
  60–1,000× faster on large libraries (a tag on 8,000 bookmarks in a 100k
  library: 102 s → 85 ms). The upgrade migrates the index in place, and the
  daemon repairs it at startup if an older version wrote to it after a rollback.
- Finished background jobs older than 30 days are pruned daily (the latest job
  of each bookmark is always kept), so the database no longer grows without
  limit.
- The sidebar loads the 200 most used tags and domains instead of all of them,
  with "Show all" linking to the Tags and Domains pages (about 2× faster and
  20× smaller at 100k bookmarks). The API returns full lists unless a client
  asks for `list_limit`.
- Converting large pages to Markdown now takes linear time. Very large pages
  with unclosed list or paragraph tags could freeze the daemon for minutes.
- "Reprocess failed" and "Reprocess all" no longer freeze the daemon on large
  libraries, and pipeline status lookups are indexed.
- Semantic and hybrid search use the vector index for a bounded set of
  candidates instead of scoring every embedding on each query.
- Importing large bookmark files with many folders and tags no longer slows down
  quadratically, and malformed files with unclosed links parse in linear time.
- The initial app bundle is about 260 kB smaller: the bookmark detail, import
  wizard, command palette, preferences and date picker load on demand.
- Bulk delete, move, Later and undo refresh lists and sidebar counts once per
  batch instead of once per bookmark.
- Typing in search no longer re-renders every card and the sidebar, and the
  Domains page renders large lists in pages.
- Pinning, opening, marking read and pipeline status updates no longer rewrite
  the full-text index unless the title changed.
- List cards no longer request pipeline status for indexed bookmarks or refetch
  the whole list as each badge loads.
- Backups hard-link unchanged media from the previous snapshot instead of
  copying it.
- Fetched pages are assembled in a single allocation, and the library tag counts
  query is cheaper.

## [1.5.0] - 2026-12-09

### Added
- Save a page from the Share menu with an Apple Shortcut or the installed
  Android web app. On Android, review the shared URL and choose **Save bookmark**.
- WorldRouter as an AI provider in Settings, with its own API key, base URL
  (default `https://inference-api.worldrouter.ai/v1`) and model (default
  `gpt-6.1-sol:value-lite`), sent through the OpenAI-compatible client.

### Changed
- The daemon now rejects requests whose `Host` header is an unknown domain name,
  which blocks DNS rebinding. `localhost`, IP addresses and hostnames in
  `CORS_ORIGINS` keep working. If you reach Grimoire by another name (for
  example a Tailscale Serve URL or `host.docker.internal`), add it to
  `CORS_ORIGINS` or the new `ALLOWED_HOSTS` variable.
- Filtering by a category now includes the bookmarks in its subcategories, in
  the library, search, export, the API and MCP.

### Fixed
- The one-command installer and CLI updater can verify signed releases with
  the published signing key in a temporary keyring. The installer also fixes
  plain installations on macOS Bash 3.2. If the v1.4.0 CLI cannot verify an
  upgrade, use the updated `install.sh --upgrade` or import the official
  `grimoire-release-key.asc` into your GnuPG keyring before retrying.
- The Cmd+K command palette no longer hides search results returned by the
  daemon.
- Keyword search weights title, summary, tags and content as intended, and
  highlights the matching text even when it is not in the title.
- The MCP `list_bookmarks` category filter now works with category IDs.
- MCP requests no longer fail with "Parse error: Invalid JSON" (a regression
  from the request body limit, never released).
- The organization agent no longer moves suspected duplicate bookmarks to Trash
  on its own. It adds a suggestion to the Review Queue that names the URL to be
  kept and the one to be trashed, and does not ask again about a reviewed pair.
  If you use embeddings, check the Timeline for "Auto-removed duplicate" entries
  and restore any wrong ones from Trash (purged after 30 days).
- Accepting a duplicate suggestion is refused when the bookmark to be kept is
  already gone.
- Saved page titles and authors no longer stop at an apostrophe ("Don't Panic"
  became "Don") or keep HTML entities such as `&#039;` and `&amp;`.
- Pages served in a non-UTF-8 encoding (for example ISO-8859-1 or Shift_JIS)
  are decoded with their declared charset instead of showing garbled text.

## [1.4.0] - 2026-11-18

### Added
- Tags can have an optional description. Add one when creating a tag or edit it
  from the Tags page or a tag's detail page; it shows under the tag name and
  is kept in backups (#186).
- Filter by several tags at once: turn on Combine in the sidebar's Tags header
  (or Ctrl/Cmd/Shift-click tags) and choose whether bookmarks must have all of
  them or any of them. The API accepts up to 25 repeated `tag` parameters with
  `tag_match=all|any` (#10).
- Share links: opening `/add?url=…&title=…&note=…&tags=a,b` prefills the Add
  Bookmark dialog (usable from bookmarklets, scripts, or Android share). If the
  URL is already saved, the existing bookmark opens for editing instead. The
  Add dialog now also accepts a title and tags for a single URL.
- Unsaved drafts of the Add dialog and of bookmark title/notes edits are kept in
  browser local storage and offered back after an accidental close, failed save,
  or crash. They never leave the browser, are not part of backups, and expire
  after 7 days.
- A gallery view shows bookmarks as an image-first masonry of their cached
  preview images, with an optional "Images only" filter (#197).
- A LiteLLM proxy is available as an AI provider in Settings. Choose a model
  from the list the proxy serves; the virtual key is optional and is left out
  of backups.
- Multi-architecture (amd64 and arm64) Docker images are published to Docker Hub
  as `goniszewski/grimoire`, tagged with the exact version (`X.Y.Z`) and the
  minor version (`X.Y`). `docker compose up -d` now pulls the image instead of
  building it.
- A guide for moving a v0.5 Docker install to 1.x, using `grimoire migrate`
  inside the container.

### Fixed
- Imports from Shaarli and other PHP-based exporters no longer show apostrophes
  as `&#039;` in titles and notes, and the import guide now covers Shaarli,
  Linkding and Pinboard exports (#8).
- Imported tags are converted to Grimoire's tag format (for example `Web Dev`
  becomes `web-dev`) instead of being created with spellings the tag editor
  would reject. Tags with nothing usable left are skipped, and the import
  preview shows the final name for each tag.

### Changed
- The Docker Hub `latest` tag now points to Grimoire 1.x. The old v0.5 image
  stays available as `goniszewski/grimoire:legacy-v0.5`. A v0.5 data volume is
  not compatible with 1.x (data moved from `/app/data` to `/data`); follow the
  migration guide before upgrading.

### Security
- Development dependency `minimatch` updated to resolve a Dependabot alert.

## [1.3.1] - 2026-11-06

### Added
- Cheaper Inference is available as an AI provider.

### Fixed
- Theme switching works and the selected theme is remembered.
- Grimoire works behind trusted reverse proxy origins.

### Security
- Outbound fetches resolve each hop's hostname and reject private or reserved
  addresses, including NAT64, 6to4, and Teredo-embedded IPv6 and internal-only
  hostnames.
- Dependencies updated to resolve audit findings, including `fast-uri`
  (GHSA-58mr-gqgx-xq4g, GHSA-qw65-cvwx-89v3).

## [1.3.0] - 2026-09-28

### Added
- Later / Revisit rounds present a small shuffled stack of saved bookmarks,
  remember progress locally, and support Skip, Mark as read, Postpone, Undo,
  Remove from Later, and recoverable Trash.
- Paste multiple links into the save dialog, optionally add them to Later, and
  see per-link failures; a single link can include a note.
- Sidebar folders can expand and collapse.

### Fixed
- Bookmarklet capture works on pages whose content security policy blocks the
  old embedded frame, and failed AI enrichment responses can be retried.
- Docker builds use aligned frontend lockfiles.

## [1.2.0] - 2026-09-17

### Added
- Homebrew installation and managed service support, with `grimoire` as the
  primary CLI and `littleimp` retained as a compatibility alias.
- Versioned Companion protocol discovery and capability negotiation for official
  browser extensions.
- Authenticated single-page and bulk-tab capture with editable titles, notes,
  categories, tags, selected text, pinning, and Read Later state.
- Managed integration tokens for Companion, bookmarklets, MCP clients, and
  other supported local integrations.

### Changed
- Browser Integration settings now explain how named integration tokens are
  shared across supported clients and recommend separate tokens for independent
  revocation.

### Fixed
- Search defaults to relevance instead of inheriting the library date sort,
  restoring meaningful ordering for AI and mixed search. Explicit search sorts
  remain available without changing the saved library order.
- Model connection tests can be retried after a failed attempt in Settings.
- Native self-updates are blocked for Homebrew-managed installations; use
  `brew upgrade grimoire` instead.
- Opening Browser Integration settings from an extension now loads the SPA
  instead of returning the JSON settings endpoint.

## [1.1.0] - 2026-08-12

### Added
- AI provider model picker in Settings: a searchable OpenRouter model combobox
  with a Free models only filter and custom (typed) model entry, backed by a
  new `GET /settings/ai-models` catalog endpoint (SSRF-guarded, size-capped).
- Route-level error boundary so malformed API data cannot blank the app.

### Fixed
- OpenRouter default model normalized to `openai/gpt-latest` (the `~` fallback
  prefix is dropped and stored values are stripped on load).
- Concurrent same-URL bookmark creates return the existing bookmark instead of
  failing with a raw error; trashed/archived duplicates get a clear 409.
- Mutations await daemon confirmation before success toasts, dialog close, and
  undo actions; failures surface as destructive toasts.
- Bulk category moves use category IDs, and list/search filters prefer
  `category_id` over the category name.
- The bookmarklet embeds the token and daemon URL via `JSON.stringify` so
  quotes or backslashes cannot break the generated script.

### Security
- SSRF hardening: outbound page fetches and update checks follow redirects
  manually and validate every hop; private hosts, embedded credentials, and
  non-http(s) schemes are rejected at bookmarks, capture, MCP, and import.
- Remote upgrades require HTTPS release bases and detached signatures by
  default, with optional signing-key fingerprint pinning and download size
  caps; `--allow-unsigned` / `LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1` is an
  explicit escape hatch.
- The daemon refuses non-loopback binds unless running in a container or
  `LITTLEIMP_ALLOW_NON_LOOPBACK_BIND=1` is set explicitly.
- Mutating HTTP routes get default JSON body limits; restore no longer accepts
  `allow_unsafe_no_checksum` over the HTTP API.

## [1.0.0] - 2026-07-20

### Changed
- General-availability release. The `littleimp`/`littleimpd` daemon and CLI
  tooling names are stable on-disk identifiers and remain unchanged.

## [1.0.1] - 2026-08-03

### Fixed
- The one-command installer now defaults to the current release version instead
  of the stale `0.1.0-beta`.
- GitHub issue and repository extraction now accepts `www.github.com` URLs and
  keeps stripping a trailing `.git` from repository names.
- Outbound HTTP requests identify as `Grimoire/<version>` (derived from the
  packaged version) instead of the stale `LittleImp/0.0`.
- The sqlite-vec index is rebuilt in a single atomic transaction at daemon start.
- E2E mocks, test fixtures, and release docs aligned with the 1.0.x version
  identity and the `goniszewski/grimoire` repository.

## [1.0.1] - 2026-08-03

### Fixed
- The one-command installer now defaults to the current release version instead
  of the stale `0.1.0-beta`.
- GitHub issue and repository extraction now accepts `www.github.com` URLs and
  keeps stripping a trailing `.git` from repository names.
- Outbound HTTP requests identify as `Grimoire/<version>` (derived from the
  packaged version) instead of the stale `LittleImp/0.0`.
- The sqlite-vec index is rebuilt in a single atomic transaction at daemon start.
- E2E mocks, test fixtures, and release docs aligned with the 1.0.x version
  identity and the `goniszewski/grimoire` repository.

## [0.1.0-beta] - 2026-05-28

### Added
- Local-first bookmark manager with a React SPA frontend (Vite + Tailwind + shadcn/ui)
- `littleimpd` — a standalone Bun/Hono background daemon that runs at `127.0.0.1:3210`
- SQLite-backed bookmark storage with full-text and semantic (embedding) search
- Content extraction pipeline: fetches page title, description, favicon, and reading time
- AI enrichment: auto-tagging and category suggestions via a local LLM (Ollama-compatible)
- Auto-clustering / category organisation — disabled until library reaches 20 bookmarks
- Browser bookmark import (HTML export format supported by Chrome, Firefox, Safari)
- JSON / CSV export with active-filter support
- Archive, trash, pin, and read-status tracking per bookmark
- Keyboard shortcuts: `⌘N` add, `⌘K` AI palette, `Escape` dismiss selection
- Global paste handler — paste any URL on the main screen to add it instantly
- Dark mode by default; light mode toggle
- macOS LaunchAgent (auto-starts on login) and Linux systemd user unit
- Idempotent `install.sh` with `--upgrade` and `--uninstall [--purge]` modes
- `DaemonOfflineBanner` — shown when the daemon is unreachable
- First-run empty-state screen with prompts to add or import bookmarks
- Timeline, Archive, Trash, Domains, and Review Queue views
- App lock with optional PIN and configurable auto-lock timeout
- Settings page for AI, embeddings, backup destination, scheduled snapshots, and S3-compatible backup targets
- Portable backup/restore snapshots with manifest, checksums, non-secret settings export, rollback directory creation, and restart-required restore responses
- Docker deployment path that serves the frontend and daemon API from one loopback-bound container port
- Streamable HTTP MCP endpoint at `/mcp` with bookmark search, read, create, and category-list tools
- Source-of-truth API contract in `daemon/src/api/contract.ts` with generated `API.md` and `docs/api-contract.json`
- CI and local quality gates for linting, type-checks, frontend tests, daemon tests, API docs drift checks, production build, E2E tests, and Docker health validation
- Packaged `littleimp` CLI backup commands for create, list, restore, verify, encrypted package creation, encrypted package verification, and encrypted package restore.
- In-app local backup verification from Settings without restoring a snapshot.
- Multi-provider LLM settings for Anthropic, OpenRouter, OpenAI-compatible custom endpoints, and DeepSeek, plus custom OpenAI-compatible embeddings.
- Native installer support for installing a prebuilt frontend bundle from packaged release layouts.
- CLI, daemon API, and Settings update checks for GitHub Releases-compatible release sources.
- Packaged `littleimp update install` flow for explicit native upgrades with archive download, local archive support, checksum/signature verification, daemon restart, health-version verification, and rollback guidance.
- Settings backup rows can create encrypted `.littleimp-backup.enc` packages through the daemon `/backup/package` endpoint.
- Settings and daemon API support encrypted package verification and restore for package files under the configured backup folder.
- Homebrew formula for an alternate MVP install path backed by checksum-verified release archives and `brew services`.
- Redacted local diagnostics from Settings, `littleimp diagnostics`, and `GET /diagnostics` for support bundles without telemetry.
- Production browser hardening headers, loopback-only unsafe browser origin handling, and declared body-size guards for expensive local operations.
- Installed-artifact E2E smoke coverage for packaged archive install, daemon health, core user journeys, backup/restore, update checks, upgrade data preservation, and uninstall without purge.

### Changed
- Release documentation now leads with install-without-clone paths, separates shipped MVP behavior from post-MVP ideas, and calls out publication-gated Homebrew validation.

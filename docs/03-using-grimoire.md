# Using Grimoire

Plain overview of the features that ship in 1.x. Nothing here is aspirational.

## Save links

Add a URL from the library (or paste into the main page). Grimoire rejects private/loopback hosts and non-http(s) schemes. Duplicates of an active bookmark return the existing item. Links already in archive or trash need restore or permanent delete first.

New bookmarks show up immediately as saved, then a background job fetches and processes them. Failures leave the bookmark usable; you can retry from the detail view or reprocess batches in Settings.

## Content extraction

After save, Grimoire pulls readable content when it can:

| Source | What it stores |
| --- | --- |
| Normal web pages | Cleaned text / Markdown |
| PDFs | Extracted text |
| GitHub repositories | Metadata + README |
| GitHub issues | Issue body, labels, top comments |
| Stack Overflow / Stack Exchange | Question and top or accepted answer |
| YouTube | Metadata and captions when available |

## Organize

- **Categories** — create, rename, nest (max three levels), drag to reorder or reparent
- **Tags** — create, rename, add a short description, attach; browse from Tags pages
- **Per bookmark** — title, notes, pin, read/unread, Later, archive, trash, restore, permanent delete
- **Bulk** — select bookmarks to delete, move, or toggle Later
- **Filters** — category, tag, domain, date, and related library filters
- **Views** — switch between list, grid, and gallery from the library toolbar or Preferences. Gallery is an image-first masonry layout using each bookmark's cached preview image; bookmarks without one show a placeholder, and **Images only** hides them. The choice is remembered in this browser.

## Later and Revisit

Use **Add → Add these to Later** to save one URL or paste a list of URLs. A single
link can also have a note explaining why you saved it. The save dialog confirms
which links reached Grimoire; failed links remain in the dialog for retry. An
existing active bookmark is added to Later without replacing its note or tags.

**Later** appears in the sidebar, and the library shows an invitation when you
have Later bookmarks. Start a shuffled round of five (or choose ten or twenty),
or browse all Later bookmarks with the ordinary library filter. You can pause a round and continue
it later. The queue and progress are stored in the local daemon.

Opening the original page or reading extracted content does not mark a bookmark
read. **Mark as read** records its read time and removes it from Later while keeping
the bookmark. **Skip** moves to the next card while keeping the bookmark in Later;
it can appear again in a later pass. **Postpone for** makes it eligible after a day,
week, or month; it does not send a notification. For an already-read card, **Done
with this** removes it from Later without changing its read time. The **More** menu
offers **Remove from Later** without marking an unread bookmark read, plus **Move
to Trash** using the ordinary recoverable trash. **Undo** reverses the last round
decision and returns to that card.

Optional AI can suggest summary, tags, and a broad category during ingest. When an **embedding** provider is configured, an organization agent may propose duplicates or similar categories; review them in **Review Queue**. Suspected duplicates are never moved to Trash unless you accept the suggestion.

### AI settings

Open **Settings → AI**. Changes are saved with the Save bar that appears at the bottom; leaving the page asks before discarding unsaved edits.

- **LLM provider** — summaries, tags and categories. Use **Test connection** after saving.
- **Fallback providers** (optional) — if the LLM provider fails, Grimoire tries these in order. Each keeps its own credentials; use **Configure** to edit them and **Test** to check one. Fallbacks apply to enrichment only, and are ignored while the LLM provider is *None*.
- **Embedding provider** — semantic search and related bookmarks, configured independently of the LLM (for example a remote LLM with local Ollama embeddings). Pick a preset, then **Test embeddings**. The status line shows whether a saved provider is active.

### Library maintenance

**Settings → Library** has **Retry failed**, **Reprocess all** (asks for confirmation) and **Rebuild embeddings**. Rebuild embeddings needs a saved embedding provider and should be run after changing the embedding provider or model, because existing vectors came from the old model. *Allow AI field updates* is per run and is not saved: when on, existing summaries and categories are overwritten.

## Search

| Mode | When it works |
| --- | --- |
| Keyword | Always (SQLite FTS5 over title, summary, tags, content) |
| Semantic | Embedding provider configured |
| Hybrid | Embedding provider configured (keyword + vector + recency) |

Related bookmarks use embeddings when available.

### Searching by several words and tags

Keyword search treats each space-separated word as its own term, and every term
must match somewhere in the bookmark's title, summary, tags, or saved content.
Typing `android app opensource` therefore finds bookmarks that carry those three
tags, or mention them elsewhere. Matching is whole-word, and there is no
`tag:name` syntax.

To filter by tags exactly, click a tag in the sidebar, then Ctrl/Cmd/Shift-click
more tags to add or remove them. The active tags appear under **Filtering by**
with a **Match all / Match any** button: *all* keeps bookmarks that have every
selected tag (the default), *any* keeps bookmarks that have at least one. Tag
filters combine with the search box and the other filters. A tag that does not
exist matches nothing under *all* and is ignored under *any*. Multi-tag
selections last for the session; only the first tag is remembered.

Through the API, repeat the parameter: `GET /bookmarks?tag=android&tag=app&tag_match=any`
(also supported by `/search`, `/bookmarks/aggregates`, and `/export`).

## Capture from the browser

### Grimoire Companion extension

Install Companion from the [Chrome Web Store](https://chromewebstore.google.com/detail/grimoire-companion/mbciogjbnegofhhhlcbmlobjcgjdbgfh) or [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/grimoire-companion/). The Firefox listing also works in Firefox for Android 142 or newer. Create a token under **Settings → Browser Integration**, paste it into Companion, and save the current page or several open tabs at once, with category, tags, notes, Pin, and Read Later. See the [browser extension guide](https://goniszewski.com/grimoire/08-browser-extension) for setup details, including phones.

### Bookmarklet

For other browsers, or if you'd rather not install an extension, use the built-in bookmarklet:

1. Open **Settings → Browser Integration**
2. Create an integration token (the full secret is shown once — copy it if you need it elsewhere)
3. While that new token is still on screen, use **copy the bookmarklet URL** (or the **Bookmarklet** button on that token row)
4. In your browser, create a bookmark and paste the copied `javascript:…` URL into the bookmark’s URL field

Existing tokens only store a prefix. You cannot regenerate a bookmarklet for an old token — create a new one. The bookmarklet embeds the token; treat it like a password.

Replace bookmarklets created by older Grimoire versions after upgrading. The
old full token is not recoverable, so create a new integration token and copy a
new bookmarklet URL.

When clicked, the bookmarklet opens a short-lived local Grimoire capture window
and reports success only after the daemon confirms the save. This avoids
restrictive page CSPs such as GitHub's. Allow popups for the page if the browser
blocks the capture window.

### Save from your phone or Safari (Share menu)

Send the page you are reading to Grimoire from the Share menu, then close the
tab. Open **Settings → Save from your phone** for the same steps in the app.

Your phone must be able to reach Grimoire. The daemon stays on loopback, so
publish it privately first, for example with Tailscale Serve (see
[Remote access](./06-remote-access.md)). `127.0.0.1` only works on the machine
that runs Grimoire.

**iPhone, iPad and Mac (Apple Shortcuts)**

1. In **Settings → Save from your phone → iPhone & Mac**, enter the address your
   device uses to reach Grimoire, optionally a category, and choose
   **Generate SendToGrimoire.shortcut**.
2. Open the downloaded file on the device (AirDrop or iCloud Drive for an
   iPhone) and choose **Add Shortcut**.
3. In Safari, tap **Share → SendToGrimoire**. The first time, Shortcuts asks
   whether the shortcut may send data to your Grimoire address; choose
   **Always Allow**. A “Saved to Grimoire” notification confirms the save.

If the save fails, Shortcuts stops with an alert such as “no value was found
for dictionary key ‘data’”. That means Grimoire rejected the request: check
that the address is reachable from the device and that the token has not been
revoked. A URL that is in your trash or archive is also rejected.

Shortcuts only imports signed files. When Grimoire runs on macOS it signs the
file for you with the system `shortcuts sign --mode anyone` command, which asks
Apple's signing service to sign it, so this step needs internet access. If
Grimoire runs on Linux or in Docker, the download is unsigned and the app shows
a command to sign it on any Mac:

```sh
shortcuts sign --mode anyone -i SendToGrimoire.shortcut -o SendToGrimoire-signed.shortcut
```

Every generated file embeds its own new integration token named “Apple
Shortcut”. Treat the file like a password and revoke the token under
**Settings → Browser Integration** if you lose a device. The shortcut posts to
`POST /capture`, so a URL that is already saved is not duplicated.

**Android (installed web app)**

1. Open Grimoire in Chrome on the phone using an **HTTPS** address.
2. Choose **Install app** from the Chrome menu.
3. In any browser, tap **Share → Grimoire**. Check the URL and tap
   **Save bookmark**. Grimoire confirms when the link is saved.

Android only lists installed web apps in the Share menu, which is why HTTPS is
required. Shared links go through the same access as the web UI; no token is
stored on the phone.

You can also import a Netscape/HTML bookmark export from your browser, and export your library as JSON or CSV.

### Importing from Shaarli, Linkding, Pinboard and others

Any tool that exports the standard Netscape/HTML bookmark format works with
**Import**, including Shaarli (*Tools → Export*), Linkding, Pinboard and
browsers. A preview shows what will happen before anything is saved. What
carries over:

- URL, title, and the added date (`ADD_DATE`).
- Tags from the `TAGS` attribute. Names are converted to Grimoire's tag format
  (lowercase letters, digits and hyphens): `Web Dev` becomes `web-dev`, `über`
  becomes `uber`, `c++` becomes `c-plus-plus`. A tag with nothing usable left,
  such as one written only in a non-Latin script, is skipped. The preview shows
  the resulting name for every tag, and you can rename, merge or skip it there.
- Notes: the description that follows a link (`<DD>`) becomes the bookmark's notes.
- Folders become categories.

What does not carry over:

- Public/private flags (`PRIVATE`): Grimoire is single-user and local-first, so
  every bookmark is simply yours.
- Notes without a link (for example a Shaarli grocery-list note): there is no
  URL to save, so they are listed as skipped in the preview. Copy them manually
  if you need them.
- Links to private or loopback addresses and non-http(s) links are skipped.

## Share links (prefilled Add dialog)

Open Grimoire at `/add` with query parameters to start a save from a bookmarklet,
a custom script, or an Android share action:

```
http://127.0.0.1:3210/add?url=https%3A%2F%2Fexample.com%2Fpost&title=Nice%20post&note=Read%20later&tags=reading,rust
```

`127.0.0.1:3210` is the default address of the installed app and the Docker image. When running the Vite dev server (`npm run dev`), use `http://127.0.0.1:8080` instead.

| Parameter | Meaning | Limits |
|-----------|---------|--------|
| `url` | Link to save. Must be `http` or `https`, no embedded credentials. | 2048 characters |
| `title` | Optional title | 300 characters |
| `note` | Optional personal note | 10,000 characters |
| `tags` | Optional comma-separated tags | 20 tags, 50 characters each |

Remember to URL-encode the values. Grimoire opens the Add dialog with those
fields filled in; nothing is saved until you press **Save Bookmark**. If the URL
is already saved as an active bookmark, that bookmark opens for editing instead
and the shared title, note and tags are ignored. Parameters are removed from the
address bar once read. Invalid values (for example a `javascript:` URL) are
dropped, and everything is treated as plain text.

## Unsaved drafts

While the Add dialog is open, and while you edit a bookmark's title or notes,
Grimoire keeps your in-progress text in this browser's local storage. If you
close the dialog by accident, a save fails, or the tab crashes, reopening the
same dialog restores the text with a "Restored unsaved draft" notice and a
**Discard** button. Drafts are cleared when you save, cancel, or discard, and drafts older than 7 days are dropped automatically. They
stay in the browser only: they are never sent to the daemon and are not part of
backups. Clearing site data removes them.

## Backups

From **Settings → Backup** (folder, schedule, remote, then Backup & Restore) or the `grimoire` CLI you can create, list, verify, and restore local snapshots. The legacy `littleimp` command remains available as a compatibility alias. Encrypted packages and optional scheduled/S3 targets are available in Settings when configured. Restores verify checksums and create a rollback copy first.

- **Contents.** A snapshot holds the database, a manifest, checksums, portable
  settings (secrets omitted), and the cached media files (`media-cache/`) of
  your bookmarks. Because of the media, snapshots can be much larger than the
  database alone. Media that has not changed since the previous snapshot in
  the same folder is hard-linked rather than copied, so it takes no extra
  space (on file systems without hard links it is copied). A media file that
  cannot be read is skipped and counted (`media_skipped` in the API response);
  the database backup is still made.
- **Encrypted packages and S3 uploads** include the media only while the whole
  backup stays under 512 MiB. Above that they carry the database and settings
  only, and the result reports `media_omitted` with a warning; the local
  snapshot still has the media.
- **Restore keeps this device's backup setup.** A restore replaces the library
  and the portable AI and app settings, but keeps the backup destination,
  schedule, and S3 connection configured on this device, as well as all local
  secrets. Those backup settings are taken from the snapshot only when they are
  not set here, and a destination folder that does not exist on this device is
  skipped. A settings section in the snapshot that fails validation (for
  example an unknown AI provider) is left out and listed in the restore
  result's `warnings`; the library is restored anyway.
- **Schedule.** The schedule is a 5-part numeric cron expression: minute, hour,
  day of month, month, day of week (0-7; Sunday is 0 or 7). Each field accepts
  `*`, `n`, `a-b`, `*/n`, `a-b/n`, and comma lists of those. Month and day
  names and the `L`, `W`, and `#` operators are not supported, and a schedule
  may run at most once per hour (the minute field must be a single value); the
  API rejects other expressions with `422`. If a saved schedule cannot be used
  (for example one edited by hand in `config.json` or set through
  `BACKUP_SCHEDULE_CRON`), the daemon logs an error, `GET /backup/schedule`
  reports it in `error`, and backups run daily at 03:00 local time until it is
  fixed. A scheduled run that was missed while the daemon was stopped
  or the machine was asleep is caught up shortly after the daemon is running
  again. A manual backup made on this device counts as the last run, so it can
  postpone the next scheduled one; backups made by other devices do not.
  Scheduled runs are skipped while another backup or a restore
  is in progress.
- **Retention** keeps this device's newest *scheduled* snapshots up to the
  configured count. Manual snapshots, encrypted packages, snapshots made by
  other devices, and snapshots made before schedule marking existed are never
  deleted automatically. In the default backup folder (`backups` in the data
  directory), scheduled snapshots made before devices were recorded count as
  this device's, for retention and for working out when the next one is due;
  in a custom destination they are never deleted automatically.
- **Sharing a destination between devices.** Several devices can use the same
  synced backup folder (iCloud Drive, Dropbox and similar). Each install has
  its own device ID, kept in `device.json` in the data directory; it is never
  part of a backup and a restore does not replace it. Each snapshot records the
  device that made it, and its folder name ends with a short device tag so two
  devices backing up at the same moment do not collide. Each device prunes
  only its own scheduled snapshots and works out when its next scheduled backup
  is due from its own snapshots. The backup list in Settings shows "This
  device" or the other device's name for each snapshot (`device_id`,
  `device_name` and `is_this_device` in `GET /backup/list`), and so does
  `grimoire backup list`, which shows `-` for unknown devices; older snapshots
  show "Unknown device" in Settings. You can restore a snapshot made by any
  device.
  - **Device name.** Each device has a label, shown as "This device: …" above
    the backup list, where you can rename it (`GET`/`PUT /backup/device`). The
    default is the platform and the start of the device ID, for example
    "macOS device a1b2c3"; your computer's host name is never recorded.
  - **Copied data directories.** `device.json` also stores a hash of a machine
    identifier (the hardware UUID on macOS, `/etc/machine-id` on Linux, the
    host name otherwise; never the raw value). If you copy the whole data
    directory to another machine, that machine notices and gives itself a new
    device ID, keeping the old one under `previous_ids`. In Docker the check is
    skipped, because the container's machine ID and host name change when it
    is recreated; the ID lives in the data volume. To reset a device ID by
    hand, stop the daemon first, then delete `device.json`.
  - If `device.json` cannot be read (permissions, disk errors, a cloud file
    that is not downloaded), Grimoire leaves it untouched, uses a temporary ID
    until it can read it again, logs an error, and skips retention so nothing
    is pruned under the wrong ID.
  - **Every device sharing a destination must run this version or later.**
    Older versions prune scheduled snapshots folder-wide, including other
    devices' snapshots. Rolling back one device to an older version brings
    that back.
- **Restarting after a restore on macOS.** The LaunchAgent restarts the daemon
  whenever it stops, so the restore result tells you to use
  `launchctl unload -w ~/Library/LaunchAgents/com.littleimp.daemon.plist` to
  stop it and `launchctl load -w` on the same file to start it again. Homebrew
  installs use `brew services stop grimoire` / `brew services restart grimoire`.
- **S3 upload failures.** When S3 is configured and the upload fails, the local
  snapshot is kept. Settings shows a warning, the API response includes
  `remote_error`, and `grimoire backup create` prints a warning and exits with
  status `1`.

The already-published v1.1.0 archive predates the CLI rename and uses
`littleimp` when invoked directly; current source installs and future
repackaged releases use `grimoire`.

## Local integrations

- **REST** — see [API.md](../API.md); health at `GET /health`
- **MCP** — Streamable HTTP at `http://127.0.0.1:3210/mcp` with an integration bearer token
- **Capture API** — token-protected `POST /capture` for same-machine clients
- **Browser Companion protocol** — authenticated capability negotiation at
  `GET /integrations/browser/v1/capabilities`, with authenticated taxonomy at
  `GET /integrations/browser/v1/taxonomy`, before extension capture

## Privacy defaults

Data stays under your local data directory (Docker volume, or `~/.local/share/littleimp/` for native installs). The daemon binds to loopback by default. External AI is opt-in; without it, nothing leaves your machine for enrichment or embeddings.

More answers: [FAQ](./faq.md).

Search results default to **Relevance**. You can choose a different sort while
searching; clearing the query restores your saved library sort. AI and mixed
search rank indexed bookmarks by similarity, so their result count can include
the full indexed library even when keyword search would return no matches.

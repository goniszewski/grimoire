# Install without Docker

Native install on macOS or Linux. There is no native Windows installer; use Docker with WSL2 instead.

## Prerequisites

- [Bun](https://bun.sh/docs/installation) 1.x
- A git clone of this repository (or an unpacked release that includes the frontend build sources)
- macOS or Linux
- `curl`, `tar`, and `gpg` for the one-command release installer. Minimal Ubuntu and Debian installs may not include GnuPG: `sudo apt install gnupg`

The installer installs production dependencies, builds the frontend when possible, and registers a user service. It installs the `grimoire` CLI under `~/.local/bin` and keeps `littleimp` as a compatibility alias. You do not need to run `npm install` first.

The published v1.1.0 archive predates this CLI rename and exposes `littleimp`
when used directly. The `grimoire` name is available from the current source
installer and future repackaged releases.

## Install

```sh
cd daemon
./install.sh
```

Then check:

```sh
curl http://127.0.0.1:3210/health
```

Open [http://127.0.0.1:3210](http://127.0.0.1:3210) when health succeeds.

If the checkout has no frontend build output and cannot build one, the installer can leave the API running **without a UI**. Prefer a full source clone for first installs.

## Release signatures

The one-command installer (`install.sh` at the repository root) verifies each
release archive's SHA-256 checksum and its detached `.asc` GPG signature. A
release without a signature, or a machine without `gpg`, is refused unless you
set `LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1`, which falls back to checksum
verification only. Only use that opt-out for a source you trust: the checksum
is downloaded from the same place as the archive. `gpg` must be installed but
not preconfigured:
it imports the `grimoire-release-key.asc` published with the release into a
temporary keyring and accepts only signatures made by the Grimoire release
key, whose primary-key fingerprint is:

```text
DB04 AD8F 2F2C B775 3F0D  FA3F ED72 EFB5 8D92 8945
```

Your own GnuPG keyring is neither read nor changed. To verify an archive by
hand, import `grimoire-release-key.asc`, confirm the fingerprint above, and run
`gpg --verify <archive>.asc <archive>`.

## Data locations

| Path | Contents |
| --- | --- |
| `~/.local/share/littleimp/` | Database, built UI, backups, logs |
| `~/.config/littleimp/config.json` | Runtime settings (including AI) |

## Linux note

The service is a **systemd user** unit. If the daemon stops after you log out, enable lingering for your user so the unit can keep running:

```sh
loginctl enable-linger "$USER"
```

## Upgrade / uninstall

```sh
cd daemon
./install.sh --upgrade
```

```sh
cd daemon
./install.sh --uninstall          # keep data
./install.sh --uninstall --purge  # also delete the library and settings (API keys)
```

## Development without the installer

For day-to-day coding, prefer [Development](./04-development.md) (`npm run daemon:dev` + `npm run dev`) instead of reinstalling.

The published v1.5.0 Homebrew formula targets the signed macOS and Linux archives. On v1.3.0 the macOS path passed public download, install, service, reinstall, and uninstall checks, plus a v1.2 to v1.3 upgrade with bookmark and configuration preservation. Linux Homebrew remains unverified; use the native Linux installer above. The explicit repository URL uses Grimoire itself as the tap; no separate tap repository is required. Trust only this formula before tapping:

```sh
brew trust --formula goniszewski/grimoire/grimoire
brew tap goniszewski/grimoire https://github.com/goniszewski/grimoire.git
brew install grimoire
brew services start grimoire
```

Use `brew upgrade grimoire` for Homebrew upgrades. Homebrew stores its data
under `$(brew --prefix)/var/little-imp`, separately from native-install data.

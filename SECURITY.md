# Security Policy For Grimoire

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.6.2` | Yes |
| `1.6.1` | Yes |
| `1.6.0` | Yes |
| `1.5.0` | Yes |
| `1.4.0` | Yes |
| `1.3.1` | Yes |
| `1.3.0` | Yes |
| `1.2.0` | Yes |
| `1.1.0` | Yes |
| `1.0.x` | No |
| `0.1.0-beta` | No |

## Reporting A Vulnerability

Report security concerns privately to the maintainer contact listed in the
GitHub repository profile. If GitHub private vulnerability reporting is enabled
for the repository, that is also an appropriate channel.

Do not report security vulnerabilities through public GitHub issues.

The PGP key attached to GitHub releases verifies release artifacts; it is not
an encrypted-reporting channel. Ask the maintainer for a preferred secure
channel before sharing sensitive exploit details.

Please include:

- A description of the vulnerability.
- Steps to reproduce it.
- The affected version or commit.
- The potential impact.
- Any suggested remediation.

## Security Boundary Summary

Grimoire is local-first, single-user, and loopback-first for `1.6.2`.

- Native daemon default: `127.0.0.1:3210`.
- Docker host port default: `127.0.0.1:3210:3210`.
- The first-party browser UI is trusted from the daemon origin, configured
  loopback development origins, or exact origins explicitly allowlisted for an
  authenticated reverse proxy or VPN.
- General REST routes remain tokenless and are intended only for first-party
  loopback use or access through an authenticated proxy or VPN with an exact
  configured browser origin.
- MCP and protected local capture endpoints require managed local integration
  bearer tokens.
- Public-network exposure is not a supported Grimoire mode. Any remote access
  must be protected before requests reach the daemon, for example with an
  authenticated tunnel, VPN, or reverse proxy.
- The optional [static public demo](https://goniszewski.com/grimoire/demo/) is
  not a daemon deployment mode. Its demo build runs the real frontend against
  an in-browser fixture router, keeps session state in memory, and contains no
  server database, secrets, cookies, third-party scripts, or fingerprinting.

Any broader public or multi-user mode requires a separate security review and
explicit authentication, origin, secrets, and network-exposure controls.

## Implemented Controls

### Network Security

- Localhost-only native binding.
- Loopback-only Docker port publishing.
- Requests with an untrusted `Host` header are rejected (DNS rebinding
  protection): only `localhost`, IP addresses, and hostnames from
  `CORS_ORIGINS` or `ALLOWED_HOSTS` are accepted.
- Unsafe browser requests are accepted only from default loopback origins or
  exact origins explicitly configured with `CORS_ORIGINS`.
- Explicit non-loopback origins are intended only for authenticated reverse
  proxies or VPNs. Wildcard origins are not accepted, and the origin allowlist
  is not a substitute for authentication.
- Private, loopback, link-local, and unspecified hosts are blocked for bookmark
  fetching and update-source handling where route behavior requires public
  targets.
- Request size limits and timeout protection are applied to expensive local
  operations.

### Browser Response Hardening

Static frontend and API responses include conservative browser headers,
including:

- `Content-Security-Policy`
- `X-Content-Type-Options`
- `X-Frame-Options`
- `Referrer-Policy`
- `Permissions-Policy`
- `Cross-Origin-Opener-Policy`
- `Cross-Origin-Resource-Policy`

Scripts are limited to the app origin, object/embed content is blocked, and
other sites cannot frame the UI.

### Input And File Validation

- Public URL validation before content fetching.
- Private-network URL blocking.
- Path traversal protection for backup, restore, verification, encrypted
  package, and release archive operations.
- Parameterized SQLite queries.
- JSON object validation for high-impact routes.
- Safe backup names and daemon-local encrypted package path checks.
- In-process guards that prevent concurrent destructive or expensive backup
  work.
- Request-body caps enforced while reading the stream, so chunked bodies
  (no `Content-Length`) and bodies larger than their declared
  `Content-Length` are rejected with `413` just like oversized declared
  bodies. Mutating routes cap at 256 KiB by default; backup, restore,
  reprocess, integration-token, and other control routes cap at 64 KiB;
  `/bookmarks` and `/bookmarks/:id` at 640 KiB (notes up to 100 000
  characters); `/settings` at 512 KiB; and `/import` at 10 MiB.

### Data Protection

- SQLite WAL mode for local database consistency.
- Backup checksum verification.
- Restore rollback directory creation before data replacement.
- Settings backup omits secrets and restore preserves current local secrets.
- Encrypted backup package passwords are required per verify/restore operation
  and are not stored.
- Diagnostics omit API keys, URL credentials and query strings, app lock PIN
  hashes, S3 credentials, backup package passwords, bookmark contents, notes,
  and embeddings.
- Logs mask known secret values.

### Release Artifact Verification

- The intended one-command installer verifies the published SHA-256 checksum
  before extraction.
- Detached `.asc` signatures are required. The one-command installer verifies
  each archive's signature against the pinned Grimoire release key and refuses
  to run the archive's installer when no signature is published or `gpg` is
  not installed. Setting `LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1` is an explicit
  opt-out that falls back to checksum verification only; the checksum comes
  from the same host as the archive, so it does not protect against a tampered
  release.
- The packaged `grimoire update install` flow verifies checksums, requires a
  detached signature by default (`--allow-unsigned` or
  `LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1` opts out), rejects unsafe archive
  layouts, runs the native
  installer in upgrade mode, and confirms `/health` reports the upgraded
  version. The legacy `littleimp` alias has the same behavior for native
  packaged installs; Homebrew-managed installs are upgraded with
  `brew upgrade grimoire`.
- The Homebrew formula uses the same release archives and verifies their
  published SHA-256 checksums.

Public one-command, published-artifact, and Homebrew validation must not be
claimed while unauthenticated release URLs return `404`.

## Dependency Audit Exceptions

`npm run audit:production` runs the production dependency audits (root npm
tree, root `bun.lock` tree, and the daemon) and fails on any advisory that is
not listed in [`docs/security-audit-exceptions.json`](docs/security-audit-exceptions.json).
Each exception must name an owner, an applicability note, and a review date;
expired review dates fail the check. The same gate runs in CI (Quality Gates,
`dependency-audit` job).

## Known Limitations

- Any local process that can reach `127.0.0.1:3210` can call unprotected REST
  routes. This is part of the local-first trust model.
- Grimoire is not designed for multi-user hosts or shared public servers in
  `1.1.0`.
- DNS rebinding is not fully mitigated and is accepted only because the daemon
  is loopback-only.
- Content extraction fetches user-supplied public URLs. Protections reduce
  risk, but users should still avoid bookmarking malicious URLs.
- External AI providers are optional. If configured, provider-bound content and
  API keys are subject to that provider's security model and the security of
  the local machine.
- The static public demo intentionally omits live URL capture, AI and embedding
  calls, imports, backups, diagnostics, integration tokens, update checks, and
  subpath hosting. It must not be presented as a hosted Grimoire account or a
  remotely exposed daemon.

## User Best Practices

1. Keep the daemon bound to `127.0.0.1`.
2. Do not publish Docker as `3210:3210` or `0.0.0.0:3210:3210` unless an
   authenticated tunnel, VPN, or reverse proxy protects the service first.
3. Protect your OS account and avoid untrusted local processes.
4. Use local LLM providers when you do not want content sent to external AI
   services.
5. Verify release archives with their checksums and signatures, and do not set
   `LITTLEIMP_ALLOW_UNSIGNED_UPGRADE=1` unless you trust the download source.
6. Keep backups and encrypted backup passwords separately.
7. Review imported bookmarks before processing large imports.

## Development Security Guidelines

When contributing:

- Never trust user input.
- Keep GET and HEAD routes read-only.
- Use parameterized queries for database access.
- Validate URLs before fetching.
- Reject private-network targets where a route expects public URLs.
- Avoid logging secrets, bookmark contents, notes, embeddings, or backup
  passwords.
- Keep backup, restore, diagnostics, Settings, MCP, capture, and update routes
  under route-specific security review.

## Future Security Work

These are not shipped in `1.1.0`:

- Optional authentication for future public or multi-user modes.
- Per-client rate limiting for authenticated non-local deployment modes.
- Stronger content-extraction sandboxing.
- Dedicated security audit logging.
- Additional CI vulnerability scanning.

# Remote access

Grimoire is built for local use. Keep the daemon on loopback:

- Native: `127.0.0.1:3210`
- Docker: host publish `127.0.0.1:3210:3210`

Do not publish port `3210` on a public interface. Put remote access in front of loopback.

## Minimal path: SSH tunnel

On the machine that runs Grimoire, leave the daemon bound to `127.0.0.1:3210`. From another device:

```sh
ssh -N -L 3210:127.0.0.1:3210 user@grimoire-host
```

Open [http://127.0.0.1:3210](http://127.0.0.1:3210) on the client. Traffic stays encrypted in SSH; Grimoire never listens on the public network.

## Minimal path: Tailscale Serve

If both machines are on Tailscale and Grimoire listens on loopback on the host:

```sh
tailscale serve --bg 3210
```

Use the Serve URL Tailscale prints. Prefer this over opening firewall ports. Details: [Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve).

Serve forwards its own hostname, so the daemon must trust the Serve URL: set
`CORS_ORIGINS=https://<machine>.<tailnet>.ts.net` for it (see
[Accepted hostnames](#accepted-hostnames)). For a native install, add that line
to `~/.local/share/littleimp/.env` (Homebrew: `$(brew --prefix)/var/little-imp/.env`)
and restart the daemon.

## What not to do

- Do not change Docker publish to `0.0.0.0:3210:3210` for convenience
- Do not treat Grimoire as a multi-user public web app — it is single-user and local-trust
- If you use a reverse proxy, terminate auth at the proxy or VPN and keep Grimoire on `127.0.0.1`

## Browser access through a reverse proxy

The browser-facing origin must be explicitly trusted for write requests. With
the repository Compose file, pass the exact origin when creating the container:

```sh
CORS_ORIGINS=https://grimoire.example.com docker compose up -d --force-recreate
```

Include the scheme and any non-default port. Use commas for more than one exact
origin. Paths, credentials, and wildcards are rejected. `CORS_ORIGINS` only
controls the browser origin check; it does not authenticate users, so keep
authentication at the proxy or VPN.

## Accepted hostnames

To block DNS rebinding, the daemon answers only requests whose `Host` header is
`localhost`, an IP address, a hostname listed in `CORS_ORIGINS`, or a hostname
listed in `ALLOWED_HOSTS`. Anything else gets `403`. A reverse proxy or tunnel
that forwards a public name needs that origin in `CORS_ORIGINS`. Non-browser
clients that use another name, such as a container reaching
`host.docker.internal`, need it in `ALLOWED_HOSTS` (comma-separated names).

Threat model: [SECURITY.md](../SECURITY.md). Docker notes: [docker-deployment.md](./docker-deployment.md).

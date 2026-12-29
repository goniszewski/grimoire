import type { Context, Next } from "hono";
import type { Database } from "bun:sqlite";
import { IntegrationTokenRepository } from "../db/integration-token-repository.js";

const BEARER_REALM = 'Bearer realm="littleimp-local-integrations"';

// ─── Brute-force throttle ────────────────────────────────────────────────────
// Tokens are 256-bit random, so guessing is infeasible; the throttle only caps
// online probing of token-protected routes. Failures are counted globally, NOT
// per presented token: every guess is a different token, so a per-token key
// would give each guess a fresh counter and throttle nothing. The cost is that
// a burst of bad tokens briefly locks out valid ones too (loopback-only daemon,
// so the only party able to trigger this is a local process).

const FAILURE_WINDOW_MS = 60_000;
const MAX_FAILURES_PER_WINDOW = 30;
const GLOBAL_KEY = "global";
const failureWindows = new Map<string, number[]>();

function throttleKey(_token: string): string {
  return GLOBAL_KEY;
}

function isThrottled(key: string): boolean {
  const now = Date.now();
  const window = (failureWindows.get(key) ?? []).filter((t) => now - t < FAILURE_WINDOW_MS);
  failureWindows.set(key, window);
  return window.length >= MAX_FAILURES_PER_WINDOW;
}

function recordFailure(key: string): void {
  const now = Date.now();
  const window = (failureWindows.get(key) ?? []).filter((t) => now - t < FAILURE_WINDOW_MS);
  window.push(now);
  failureWindows.set(key, window);
}

/** Test hook: clear recorded failures. */
export function resetIntegrationAuthThrottle(): void {
  failureWindows.clear();
}

function tooManyRequests(c: Context): Response {
  return c.json(
    {
      type: "https://littleimp.app/problems/too-many-requests",
      title: "Too Many Requests",
      status: 429,
      detail: "Too many failed authentication attempts. Wait a minute and try again.",
    },
    429,
    { "Content-Type": "application/problem+json" }
  );
}

function unauthorized(c: Context, detail: string): Response {
  c.header("WWW-Authenticate", BEARER_REALM);
  return c.json(
    {
      type: "https://littleimp.app/problems/integration-token-required",
      title: "Unauthorized",
      status: 401,
      detail,
    },
    401,
    { "Content-Type": "application/problem+json" }
  );
}

function bearerToken(c: Context): string | null {
  const raw = c.req.header("authorization");
  if (!raw) return null;
  const match = raw.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token || null;
}

export function requireIntegrationToken(db: Database) {
  const repo = new IntegrationTokenRepository(db);

  return async (c: Context, next: Next): Promise<Response | void> => {
    if (c.req.method === "OPTIONS") {
      await next();
      return;
    }

    const token = bearerToken(c);
    if (!token) {
      return unauthorized(c, "A managed integration bearer token is required for this route");
    }

    const key = throttleKey(token);
    if (isThrottled(key)) {
      return tooManyRequests(c);
    }
    const record = repo.verify(token);
    if (!record) {
      recordFailure(key);
      return unauthorized(c, "The integration bearer token is invalid, rotated, or revoked");
    }

    await next();
  };
}

export function validatePresentedIntegrationToken(db: Database, skipPaths: ReadonlySet<string> = new Set()) {
  const repo = new IntegrationTokenRepository(db);

  return async (c: Context, next: Next): Promise<Response | void> => {
    if (c.req.method === "OPTIONS" || skipPaths.has(c.req.path)) {
      await next();
      return;
    }

    const raw = c.req.header("authorization");
    if (!raw) {
      await next();
      return;
    }

    const token = bearerToken(c);
    if (!token) {
      return unauthorized(c, "Authorization must use a bearer integration token");
    }

    const key = throttleKey(token);
    if (isThrottled(key)) {
      return tooManyRequests(c);
    }
    const record = repo.verify(token);
    if (!record) {
      recordFailure(key);
      return unauthorized(c, "The integration bearer token is invalid, rotated, or revoked");
    }

    await next();
  };
}

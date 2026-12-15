import { Hono } from "hono";
import type { Context } from "hono";
import type { Next } from "hono";
import { cors } from "hono/cors";
import { serveStatic } from "hono/bun";
import { Database } from "bun:sqlite";
import { Config } from "./config.js";
import { log } from "./logger.js";
import { JobQueue } from "./queue.js";
import { createHealthRoute } from "./routes/health.js";
import { createDiagnosticsRoute } from "./routes/diagnostics.js";
import { createBookmarksRoute } from "./routes/bookmarks.js";
import { createSearchRoute } from "./routes/search.js";
import { createImportRoute } from "./routes/import.js";
import { createMigrateRoute } from "./routes/migrate.js";
import { createCategoriesRoute } from "./routes/categories.js";
import { createTagsRoute } from "./routes/tags.js";
import { createExportRoute } from "./routes/export.js";
import { createSettingsRoute } from "./routes/settings.js";
import { createDomainsRoute } from "./routes/domains.js";
import { createTimelineRoute } from "./routes/timeline.js";
import { createSuggestionsRoute } from "./routes/suggestions.js";
import { createBackupRoute } from "./routes/backup.js";
import { createMcpRoute } from "./routes/mcp.js";
import { createUpdatesRoute } from "./routes/updates.js";
import { createReprocessRoute } from "./routes/reprocess.js";
import { createMediaRoute } from "./routes/media.js";
import { createIntegrationTokensRoute } from "./routes/integration-tokens.js";
import { createAppleShortcutRoute } from "./routes/apple-shortcut.js";
import { createCaptureRoute } from "./routes/capture.js";
import { createDemoRoute } from "./routes/demo.js";
import { createBrowserIntegrationRoute } from "./routes/browser-integration.js";
import { createRevisitRoute } from "./routes/revisit.js";
import { validatePresentedIntegrationToken } from "./lib/integration-auth.js";
import { isAllowedHostHeader } from "./lib/host-policy.js";
import { join } from "path";
import { existsSync } from "fs";

export interface AppDeps {
  db: Database;
  queue: JobQueue;
  startTime: Date;
  version: string;
  staticDir?: string | false;
  dataDir?: string;
  /** Called right before a restore closes `db` (see BackupDeps.onDatabaseClose). */
  onDatabaseClose?: () => void;
}

const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
const LOCAL_JSON_BODY_MAX_BYTES = 64 * 1024;
const CAPTURE_JSON_BODY_MAX_BYTES = 256 * 1024;
/** Default cap for mutating routes that are not on the allowlist below. */
const DEFAULT_JSON_BODY_MAX_BYTES = 256 * 1024;
/**
 * Bookmark create/update bodies may carry notes up to 100 000 characters.
 * JSON escaping can take 6 bytes per character, so allow 640 KiB.
 */
const BOOKMARK_JSON_BODY_MAX_BYTES = 640 * 1024;
const BOOKMARK_ITEM_PATH = /^\/bookmarks\/[^/]+$/;
const ORIGIN_REJECTED_MESSAGE =
  "Origin is not allowed for this local daemon. Add the exact trusted browser origin to CORS_ORIGINS.";

const HOST_REJECTED_MESSAGE =
  "Host is not allowed for this local daemon. Add the hostname to ALLOWED_HOSTS, or the browser origin to CORS_ORIGINS.";

const LOCAL_JSON_BODY_LIMIT_PATHS = new Set([
  "/backup",
  "/backup/verify",
  "/backup/package",
  "/backup/package/verify",
  "/backup/destination",
  "/backup/schedule",
  "/bookmarks/reprocess",
  "/integration-tokens",
  "/integrations/apple-shortcut",
  "/restore",
  "/settings/test-s3",
  "/demo/load",
  "/migrate/legacy/inspect",
  "/migrate/legacy/apply",
]);

/** Larger JSON mutators that still need an explicit higher cap. */
const LARGE_JSON_BODY_LIMIT_PATHS = new Map<string, number>([
  ["/settings", 512 * 1024],
  ["/bookmarks", BOOKMARK_JSON_BODY_MAX_BYTES],
]);

function isFrontendNavigation(c: Context): boolean {
  if (c.req.method !== "GET") return false;
  if (!c.req.header("Accept")?.includes("text/html")) return false;
  return !/\/[^/]+\.[^/]+$/.test(c.req.path);
}

function normalizeOrigin(origin: string): string | null {
  // Reject raw path syntax before URL parsing can normalize dot segments away.
  if (!/^https?:\/\/[^/?#\\]+\/?$/i.test(origin)) return null;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    if (parsed.hostname.includes("*")) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function allowedBrowserOrigins(): Set<string> {
  const origins = new Set<string>([
    `http://localhost:${Config.PORT}`,
    `http://127.0.0.1:${Config.PORT}`,
    `http://[::1]:${Config.PORT}`,
  ]);

  for (const origin of Config.CORS_ORIGINS) {
    const normalized = normalizeOrigin(origin);
    if (normalized) {
      origins.add(normalized);
    }
  }

  return origins;
}

function isAllowedLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const normalized = normalizeOrigin(origin);
  return !!normalized && allowedBrowserOrigins().has(normalized);
}

const BROWSER_EXTENSION_PROTOCOLS = new Set([
  "chrome-extension:",
  "moz-extension:",
  "safari-web-extension:",
]);

function isBrowserExtensionOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (!BROWSER_EXTENSION_PROTOCOLS.has(parsed.protocol)) return false;
    if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    return parsed.pathname === "" || parsed.pathname === "/";
  } catch {
    return false;
  }
}

function hasBrowserExtensionScheme(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    return BROWSER_EXTENSION_PROTOCOLS.has(new URL(origin).protocol);
  } catch {
    return false;
  }
}

const BROWSER_EXTENSION_INTEGRATION_PATHS = new Set([
  "/capture",
  "/integrations/browser/v1/capabilities",
  "/integrations/browser/v1/taxonomy",
]);

function isBrowserExtensionIntegrationPath(path: string): boolean {
  return BROWSER_EXTENSION_INTEGRATION_PATHS.has(path);
}

function isAllowedRequestOrigin(origin: string | undefined, path: string): boolean {
  return isAllowedLocalOrigin(origin) ||
    (isBrowserExtensionIntegrationPath(path) && isBrowserExtensionOrigin(origin));
}

function isValidCspSourceOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return !parsed.hostname.includes(":") && !parsed.hostname.includes("[") && !parsed.hostname.includes("]");
  } catch {
    return false;
  }
}

function securityHeaders(path?: string): Record<string, string> {
  const connectSrc = ["'self'", ...[...allowedBrowserOrigins()].filter(isValidCspSourceOrigin)].join(" ");
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https://fonts.gstatic.com",
      `connect-src ${connectSrc}`,
    ].join("; "),
    // The bookmarklet bridge is intentionally opened from arbitrary web pages.
    // Keep its opener relationship so it can return the capture result via
    // postMessage; every other daemon document remains isolated.
    "Cross-Origin-Opener-Policy": path === "/capture/bookmarklet" ? "unsafe-none" : "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
}

function bodyLimitFor(path: string, method: string): number | null {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  if (path === "/import") return IMPORT_MAX_BYTES;
  if (path === "/import/preview") return IMPORT_MAX_BYTES;
  if (path === "/capture") return CAPTURE_JSON_BODY_MAX_BYTES;
  if (LOCAL_JSON_BODY_LIMIT_PATHS.has(path)) return LOCAL_JSON_BODY_MAX_BYTES;
  const large = LARGE_JSON_BODY_LIMIT_PATHS.get(path);
  if (large != null) return large;
  if (BOOKMARK_ITEM_PATH.test(path)) return BOOKMARK_JSON_BODY_MAX_BYTES;
  // Bookmark / category / tag patch routes use path params — apply default.
  return DEFAULT_JSON_BODY_MAX_BYTES;
}

function declaredContentLength(c: Context): number | "invalid" | null {
  const raw = c.req.header("content-length");
  if (raw === undefined) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return "invalid";
  return parsed;
}

async function applySecurityHeaders(c: Context, next: Next): Promise<void> {
  await next();
  for (const [name, value] of Object.entries(securityHeaders(c.req.path))) {
    c.header(name, value);
  }
}

async function enforceAllowedHost(c: Context, next: Next): Promise<Response | void> {
  // Browsers always send Host; only a present, untrusted value is rejected.
  const host = c.req.header("host");
  const trusted = { corsOrigins: Config.CORS_ORIGINS, allowedHosts: Config.ALLOWED_HOSTS };
  if (host !== undefined && !isAllowedHostHeader(host, trusted)) {
    log.warn("Rejected request with untrusted Host header", { host });
    return c.json({ error: HOST_REJECTED_MESSAGE }, 403);
  }
  await next();
}

async function enforceLocalOrigin(c: Context, next: Next): Promise<Response | void> {
  const origin = c.req.header("origin");
  const method = c.req.method;
  const isPreflight = method === "OPTIONS" && !!c.req.header("access-control-request-method");
  if (isPreflight && origin && !isAllowedRequestOrigin(origin, c.req.path)) {
    return c.json({ error: ORIGIN_REJECTED_MESSAGE }, 403);
  }

  if (hasBrowserExtensionScheme(origin) && !isAllowedRequestOrigin(origin, c.req.path)) {
    return c.json({ error: ORIGIN_REJECTED_MESSAGE }, 403);
  }

  const unsafeBrowserRequest = !!origin && method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  if (unsafeBrowserRequest && !isAllowedRequestOrigin(origin, c.req.path)) {
    return c.json({ error: ORIGIN_REJECTED_MESSAGE }, 403);
  }
  await next();
}

async function applyBrowserExtensionCors(c: Context, next: Next): Promise<void> {
  const origin = c.req.header("origin");
  if (!isBrowserExtensionOrigin(origin) || !isBrowserExtensionIntegrationPath(c.req.path)) {
    await next();
    return;
  }

  await next();
  c.header("Access-Control-Allow-Origin", origin);
  c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  c.header("Vary", "Origin", { append: true });
}

async function enforceRequestBodyLimits(c: Context, next: Next): Promise<Response | void> {
  const limit = bodyLimitFor(c.req.path, c.req.method);
  if (limit === null) {
    await next();
    return;
  }
  const contentLength = declaredContentLength(c);
  if (contentLength === "invalid") {
    return c.json({ error: "Invalid Content-Length header" }, 400);
  }
  if (typeof contentLength === "number" && contentLength > limit) {
    return c.json({ error: `Request body exceeds ${limit} byte limit` }, 413);
  }
  // Hard cap while reading: chunked bodies (no Content-Length) and bodies that
  // exceed their declared length must not be parsed unbounded either. The
  // capped bytes are replayed to route handlers through Hono's body cache.
  const stream = c.req.raw.body;
  if (stream) {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > limit) {
          await reader.cancel();
          return c.json({ error: `Request body exceeds ${limit} byte limit` }, 413);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    // Handlers that read the raw Request (the MCP transport) need a fresh body,
    // because the original stream is now consumed.
    c.req.raw = new Request(c.req.raw, { method: c.req.raw.method, body: bytes });
    // Hono stores promises in bodyCache at runtime (its Partial<Body> type lies), so cast.
    c.req.bodyCache.arrayBuffer = Promise.resolve(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    ) as unknown as ArrayBuffer;
  }
  await next();
}

function registerStaticFrontend(app: Hono, staticDir: string): void {
  if (!existsSync(staticDir)) return;

  app.get("*", serveStatic({ root: staticDir }));

  app.get("*", async (c) => {
    if (!isFrontendNavigation(c)) return c.notFound();

    const indexFile = Bun.file(join(staticDir, "index.html"));
    if (!(await indexFile.exists())) return c.notFound();

    return new Response(indexFile, {
      headers: {
        "Cache-Control": "no-cache",
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  });
}

/**
 * Creates and configures the Hono application.
 * Does NOT start the server — call Bun.serve() in index.ts.
 */
export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  // Middleware
  app.use("*", applySecurityHeaders);
  app.use("*", enforceAllowedHost);
  app.use("*", applyBrowserExtensionCors);
  app.use("*", enforceLocalOrigin);
  app.use("*", enforceRequestBodyLimits);
  app.use(
    "*",
    cors({
      origin: (origin) => (isAllowedLocalOrigin(origin) ? origin : undefined),
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-LittleImp-Frontend"],
    })
  );
  app.use(
    "*",
    validatePresentedIntegrationToken(
      deps.db,
      new Set([
        "/mcp",
        "/capture",
        "/integrations/browser/v1/capabilities",
        "/integrations/browser/v1/taxonomy",
      ])
    )
  );

  // JSON error handler — never leak internal details in production
  app.onError((err, c) => {
    const isProd = Config.NODE_ENV === "production";
    const message = isProd
      ? "Internal server error"
      : err instanceof Error
        ? err.message
        : "Internal server error";
    log.error("Unhandled request error", {
      error: err instanceof Error ? err.message : String(err),
    });
    // Problem+json, matching the 500 shape most routes declare in the contract.
    return c.json(
      {
        type: "https://littleimp.app/problems/internal-server-error",
        title: "Internal Server Error",
        status: 500,
        detail: message,
      },
      500,
      { "Content-Type": "application/problem+json" }
    );
  });

  // Routes
  app.route("/", createHealthRoute(deps));
  app.route("/", createDiagnosticsRoute(deps));
  app.route("/", createBookmarksRoute({ db: deps.db, queue: deps.queue, dataDir: deps.dataDir ?? Config.DATA_DIR }));
  app.route("/", createRevisitRoute(deps.db));
  app.route("/", createCaptureRoute({ db: deps.db, queue: deps.queue }));
  app.route("/", createBrowserIntegrationRoute({ db: deps.db, version: deps.version }));
  app.route("/", createMediaRoute({ db: deps.db, dataDir: deps.dataDir ?? Config.DATA_DIR }));
  app.route("/", createSearchRoute({ db: deps.db }));
  app.route("/", createImportRoute({ db: deps.db, queue: deps.queue }));
  app.route("/", createMigrateRoute({ db: deps.db, queue: deps.queue, dataDir: deps.dataDir ?? Config.DATA_DIR }));
  app.route("/", createCategoriesRoute({ db: deps.db }));
  app.route("/", createTagsRoute({ db: deps.db }));
  app.route("/", createExportRoute({ db: deps.db }));
  app.route("/", createSettingsRoute());
  app.route("/", createDomainsRoute({ db: deps.db }));
  app.route("/", createTimelineRoute({ db: deps.db }));
  app.route("/", createSuggestionsRoute({ db: deps.db }));
  app.route("/", createBackupRoute({
    db: deps.db,
    dbPath: join(Config.DATA_DIR, "littleimp.db"),
    onDatabaseClose: deps.onDatabaseClose,
  }));
  app.route("/", createUpdatesRoute());
  app.route("/", createReprocessRoute({ db: deps.db, queue: deps.queue }));
  app.route("/", createIntegrationTokensRoute({ db: deps.db }));
  app.route("/", createAppleShortcutRoute({ db: deps.db }));
  app.route("/", createMcpRoute({ db: deps.db, queue: deps.queue, version: deps.version }));
  app.route("/", createDemoRoute({ db: deps.db }));

  if (deps.staticDir !== false) {
    registerStaticFrontend(app, deps.staticDir ?? join(import.meta.dir, "../../dist"));
  }

  return app;
}

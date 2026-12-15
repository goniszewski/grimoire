import { readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

function resolveDataDir(raw: string): string {
  if (raw === "~" || raw.startsWith("~/")) {
    return join(homedir(), raw.slice(1));
  }
  return raw;
}

const DEFAULT_DATA_DIR = "~/.local/share/littleimp";

/**
 * Parse a dotenv-style file: KEY=VALUE lines, optional `export ` prefix,
 * `#` comments, and single- or double-quoted values.
 */
export function parseEnvFile(contents: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rest] = match;
    let value = rest;
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
      if (quote === '"') value = value.replace(/\\n/g, "\n");
    } else {
      // Strip inline comments on unquoted values (" # comment").
      const hash = value.search(/\s#/);
      if (hash !== -1) value = value.slice(0, hash);
      value = value.trim();
    }
    result[key] = value;
  }
  return result;
}

/**
 * Load `<DATA_DIR>/.env` (the file the installers create) into `env`. Values
 * already present in `env` always win, so service-level settings (launchd,
 * systemd, Homebrew, Docker) and the user's shell keep precedence. A missing
 * file is not an error. DATA_DIR itself is ignored because the file's
 * location already depends on it. Returns the keys that were applied.
 */
export function loadDataDirEnvFile(env: NodeJS.ProcessEnv = process.env): string[] {
  const dataDir = resolveDataDir(env.DATA_DIR ?? DEFAULT_DATA_DIR);
  const file = join(dataDir, ".env");
  let contents: string;
  try {
    contents = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      process.stderr.write(`[config] Could not read ${file}: ${(error as Error).message}\n`);
    }
    return [];
  }
  const applied: string[] = [];
  for (const [key, value] of Object.entries(parseEnvFile(contents))) {
    if (key === "DATA_DIR") continue;
    if (env[key] === undefined) {
      env[key] = value;
      applied.push(key);
    }
  }
  return applied;
}

// Bun's automatic .env loading only covers the working directory (the daemon
// install dir), so load the documented DATA_DIR/.env explicitly. Only the
// installed daemons (launchd, systemd, Homebrew, Docker), which all run with
// NODE_ENV=production, read it: a dev daemon (`npm run daemon:dev`) and
// `bun test` keep using daemon/.env and their own environment, so an
// installed library's config never leaks into development or tests.
if (process.env.NODE_ENV === "production" && process.env.LITTLEIMP_SKIP_ENV_FILE !== "1") {
  loadDataDirEnvFile();
}

const DEV_CORS_ORIGINS =
  "http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080,http://127.0.0.1:8080";

function parsePort(raw: string | undefined): number {
  const port = parseInt(raw ?? "3210", 10);
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid PORT value "${raw}". Must be an integer between 1 and 65535.`
    );
  }
  return port;
}

export const Config = {
  HOST: process.env.HOST ?? "127.0.0.1",
  PORT: parsePort(process.env.PORT),
  DATA_DIR: resolveDataDir(
    process.env.DATA_DIR ?? DEFAULT_DATA_DIR
  ),
  // Comma-separated list of additional trusted browser origins. The daemon's
  // own origin is always trusted. The Vite dev-server origins (:8080, :5173)
  // are added by default only outside production, so an unrelated app on those
  // common ports cannot drive an installed daemon.
  CORS_ORIGINS: (process.env.CORS_ORIGINS ??
    (process.env.NODE_ENV === "production" ? "" : DEV_CORS_ORIGINS))
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  // Comma-separated extra hostnames accepted in the Host header, for clients
  // that reach the daemon by name without a browser origin in CORS_ORIGINS.
  ALLOWED_HOSTS: (process.env.ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean),
  LOG_FORMAT: (process.env.LOG_FORMAT ??
    (process.env.NODE_ENV === "production" ? "json" : "pretty")) as "pretty" | "json",
  NODE_ENV: process.env.NODE_ENV ?? "development",

  // ─── LLM enrichment (TASK-007) ──────────────────────────────────────────────
  // Set LLM_API_KEY to enable enrichment. Leave blank to disable (bookmarks
  // remain fully usable without enrichment).
  LLM_API_KEY: process.env.LLM_API_KEY ?? "",
  LLM_BASE_URL: process.env.LLM_BASE_URL ?? "https://api.openai.com/v1",
  LLM_MODEL: process.env.LLM_MODEL ?? "gpt-4o-mini",

  // ─── Embeddings (TASK-008) ────────────────────────────────────────────────────
  // Set EMBEDDING_API_KEY for a third-party embedding endpoint. It is never
  // derived from LLM_API_KEY: an LLM key must not be sent to another host.
  // For the default api.openai.com endpoint the LLM key is still used as a
  // fallback (see runtime-settings.ts).
  // Leave EMBEDDING_API_KEY empty to disable embedding generation.
  EMBEDDING_API_KEY: process.env.EMBEDDING_API_KEY ?? "",
  EMBEDDING_BASE_URL: process.env.EMBEDDING_BASE_URL ?? process.env.LLM_BASE_URL ?? "https://api.openai.com/v1",
  EMBEDDING_MODEL: process.env.EMBEDDING_MODEL ?? "text-embedding-3-small",

  // ─── Backup schedule (TASK-038) ───────────────────────────────────────────────
  // BACKUP_SCHEDULE_ENABLED: set to "true" to enable automatic snapshots.
  // BACKUP_SCHEDULE_CRON: cron expression (default: daily at 3 AM).
  // BACKUP_RETENTION_COUNT: max local backups to keep (older ones are deleted).
  BACKUP_SCHEDULE_ENABLED: (process.env.BACKUP_SCHEDULE_ENABLED ?? "false") === "true",
  BACKUP_SCHEDULE_CRON: process.env.BACKUP_SCHEDULE_CRON ?? "0 3 * * *",
  BACKUP_RETENTION_COUNT: Math.max(1, parseInt(process.env.BACKUP_RETENTION_COUNT ?? "7", 10) || 1),

  // ─── Remote backup / S3 (TASK-037) ───────────────────────────────────────────
  // Set BACKUP_S3_BUCKET + credentials to enable S3-compatible remote backups.
  // Leave BACKUP_S3_BUCKET empty to disable remote upload (local-only behavior).
  BACKUP_S3_ENDPOINT: process.env.BACKUP_S3_ENDPOINT ?? "",      // custom endpoint (R2, MinIO); omit for AWS
  BACKUP_S3_BUCKET: process.env.BACKUP_S3_BUCKET ?? "",
  BACKUP_S3_ACCESS_KEY: process.env.BACKUP_S3_ACCESS_KEY ?? "",
  BACKUP_S3_SECRET_KEY: process.env.BACKUP_S3_SECRET_KEY ?? "",
  BACKUP_S3_REGION: process.env.BACKUP_S3_REGION ?? "us-east-1",
  BACKUP_S3_PREFIX: process.env.BACKUP_S3_PREFIX ?? "little-imp-backups/",
} as const;

export type AppConfig = typeof Config;

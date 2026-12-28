import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, existsSync, writeFileSync, readFileSync, symlinkSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { createBackupRoute } from "../../routes/backup.js";
import { createEncryptedBackupPackage } from "../../backup/package.js";
import { runMigrations } from "../../db/migrations.js";
import { settingsManager } from "../../settings.js";
import { version as DAEMON_VERSION } from "../../../package.json";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeTempDir(): string {
  const dir = join(tmpdir(), `littleimp-backup-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Opens a real file-based SQLite DB at <dir>/littleimp.db, runs migrations,
 * and returns { db, dbPath }.
 */
function makeFileDb(dir: string): { db: Database; dbPath: string } {
  const dbPath = join(dir, "littleimp.db");
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  return { db, dbPath };
}

// Shared fixture for the Cheaper Inference provider block in settings payloads.
function cheaperInferenceSettings(prefix: "backup" | "current") {
  return {
    api_key: `${prefix}-cheaperinference-secret`,
    base_url: "https://api.cheaperinference.com/v1",
    model: "gpt-5.4-mini",
  };
}

// Shared fixture for the Requesty provider block in settings payloads.
function requestySettings(prefix: "backup" | "current") {
  return {
    api_key: `${prefix}-requesty-secret`,
    base_url: "https://router.requesty.ai/v1",
    model: "openai/gpt-4o-mini",
  };
}

// Shared fixture for the bf16.ai provider block in settings payloads.
function bf16Settings(prefix: "backup" | "current") {
  return {
    api_key: `${prefix}-bf16-secret`,
    base_url: "https://api.bf16.ai/v1",
    model: `${prefix}-bf16-model`,
  };
}

// Shared fixture for the LiteLLM proxy block: the key is a proxy virtual key.
function litellmSettings(prefix: "backup" | "current") {
  return { api_key: `${prefix}-litellm-virtual-key`, base_url: "https://litellm.backup.example", model: `${prefix}-proxy-alias` };
}

const EMPTY_S3_CONFIG = {
  endpoint: "",
  bucket: "",
  access_key: "",
  secret_key: "",
  region: "us-east-1",
  prefix: "little-imp-backups/",
};

const MIN_RESTORE_APP_VERSION = "0.1.0-beta";

/** Returns the SHA-256 hex digest of a file. */
async function sha256File(path: string): Promise<string> {
  const data = await Bun.file(path).arrayBuffer();
  const hashBuf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("Backup API", () => {
  const originalConfigHome = process.env.XDG_CONFIG_HOME;
  let tmpDir: string;
  let dataDir: string;
  let db: Database;
  let dbPath: string;
  let app: ReturnType<typeof createBackupRoute>;

  beforeEach(() => {
    tmpDir = makeTempDir();
    process.env.XDG_CONFIG_HOME = join(tmpDir, "config-home");
    settingsManager.invalidate();

    dataDir = join(tmpDir, "data");
    mkdirSync(dataDir, { recursive: true });

    const result = makeFileDb(dataDir);
    db = result.db;
    dbPath = result.dbPath;

    app = createBackupRoute({ db, dbPath, dataDir });
  });

  afterEach(() => {
    try { db.close(); } catch { /* ignore */ }
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (originalConfigHome === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = originalConfigHome;
    }
    settingsManager.invalidate();
  });

  // ─── POST /backup ──────────────────────────────────────────────────────────

  it("POST /backup returns 201 with path and metadata", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const res = await localOnlyApp.request("/backup", { method: "POST" });
    expect(res.status).toBe(201);
    const json = await res.json() as {
      path: string;
      size_bytes: number;
      bookmark_count: number;
      created_at: string;
    };
    expect(json.path).toBeString();
    expect(json.size_bytes).toBeGreaterThan(0);
    expect(json.bookmark_count).toBe(0);
    expect(json.created_at).toBeString();
  });

  it("POST /backup creates snapshot.db, manifest.json, and checksums.sha256", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const res = await localOnlyApp.request("/backup", { method: "POST" });
    expect(res.status).toBe(201);
    const json = await res.json() as { path: string };

    expect(existsSync(join(json.path, "snapshot.db"))).toBeTrue();
    expect(existsSync(join(json.path, "manifest.json"))).toBeTrue();
    expect(existsSync(join(json.path, "checksums.sha256"))).toBeTrue();
  });

  it("POST /backup manifest contains correct structure", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const res = await localOnlyApp.request("/backup", { method: "POST" });
    const { path } = await res.json() as { path: string };
    const manifest = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8")) as {
      version: number;
      backup_format_version: number;
      app_version: string;
      created_at: string;
      db_size_bytes: number;
      bookmark_count: number;
      database: { filename: string; schema_version: string; size_bytes: number };
      settings: { included: boolean; filename: string; secrets_policy: string };
      checksum_algorithm: string;
      included_files: string[];
      compatibility: { min_app_version: string; restore_supported: boolean };
    };
    expect(manifest.version).toBe(1);
    expect(manifest.backup_format_version).toBe(1);
    expect(manifest.app_version).toBe(DAEMON_VERSION);
    expect(manifest.bookmark_count).toBe(0);
    expect(manifest.db_size_bytes).toBeGreaterThan(0);
    const latestSchemaVersion = db
      .query<{ version: string }, []>("SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1")
      .get()?.version;
    if (!latestSchemaVersion) throw new Error("Expected at least one applied schema migration");
    expect(manifest.database).toEqual({
      filename: "snapshot.db",
      schema_version: latestSchemaVersion,
      size_bytes: manifest.db_size_bytes,
    });
    expect(manifest.settings).toEqual({
      included: true,
      filename: "data/settings.json",
      secrets_policy: "secrets omitted; current local secrets are preserved on restore",
    });
    expect(manifest.checksum_algorithm).toBe("sha256");
    expect(manifest.included_files).toEqual(["snapshot.db", "data/settings.json"]);
    expect(manifest.compatibility).toEqual({
      min_app_version: MIN_RESTORE_APP_VERSION,
      restore_supported: true,
    });
    expect(manifest.created_at).toBeString();
  });

  it("POST /backup includes non-secret durable settings and checksums them", async () => {
    settingsManager.write({
      ai: {
        provider: "ollama",
        fallbacks: [],
        openai: { api_key: "backup-openai-secret", model: "gpt-backup" },
        ollama: { base_url: "http://localhost:11434", model: "llama3.2" },
        anthropic: {
          api_key: "backup-anthropic-secret",
          base_url: "https://api.anthropic.com",
          model: "claude-sonnet-4-6",
        },
        openrouter: {
          api_key: "backup-openrouter-secret",
          base_url: "https://openrouter.ai/api/v1",
          model: "openai/gpt-latest",
        },
        openai_compatible: {
          api_key: "backup-custom-secret",
          base_url: "https://llm.backup.example/v1",
          model: "custom-backup-chat",
        },
        deepseek: {
          api_key: "backup-deepseek-secret",
          base_url: "https://api.deepseek.com",
          model: "deepseek-v4-flash",
        },
        cheaperinference: cheaperInferenceSettings("backup"),
        requesty: requestySettings("backup"),
        bf16: bf16Settings("backup"),
        litellm: litellmSettings("backup"),
        embeddings: {
          provider: "openai_compatible",
          model: "nomic-embed-text",
          openai: { api_key: "" },
          ollama: { base_url: "" },
          openai_compatible: {
            api_key: "backup-embedding-secret",
            base_url: "https://embed.backup.example/v1",
            model: "custom-backup-embed",
          },
        },
      },
      app: {
        autostart: true,
        theme: "dark",
        lock: { enabled: true, pin_hash: "pin-secret" },
      },
      backup: {
        local: { destination_path: "/tmp/littleimp-custom-backups" },
        schedule: { enabled: true, cron: "15 2 * * *", retention_count: 9 },
        s3: {
          endpoint: "https://s3.example.test",
          bucket: "littleimp",
          access_key: "s3-access-secret",
          secret_key: "s3-secret",
          region: "eu-central-1",
          prefix: "safe-prefix/",
        },
      },
    });

    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const res = await localOnlyApp.request("/backup", { method: "POST" });
    const { path } = await res.json() as { path: string };

    const settingsPath = join(path, "data", "settings.json");
    expect(existsSync(settingsPath)).toBeTrue();

    const backupSettings = JSON.parse(readFileSync(settingsPath, "utf8")) as {
      ai: {
        provider: string;
        openai: { api_key?: string; model: string };
        ollama: { base_url: string; model: string };
        anthropic: { api_key?: string; base_url: string; model: string };
        openrouter: { api_key?: string; base_url: string; model: string };
        openai_compatible: { api_key?: string; base_url: string; model: string };
        deepseek: { api_key?: string; base_url: string; model: string };
        bf16: { api_key?: string; base_url: string; model: string };
        litellm: { api_key?: string; base_url: string; model: string };
        embeddings: {
          provider: string;
          model: string;
          ollama: { base_url: string };
          openai_compatible: { api_key?: string; base_url: string; model: string };
        };
      };
      app: { autostart: boolean; theme: string; lock: { enabled: boolean; pin_hash?: string } };
      backup: {
        local: { destination_path: string };
        schedule: { enabled: boolean; cron: string; retention_count: number };
        s3: {
          endpoint: string;
          bucket: string;
          access_key?: string;
          secret_key?: string;
          region: string;
          prefix: string;
        };
      };
    };

    expect(backupSettings.ai.provider).toBe("ollama");
    expect(backupSettings.ai.openai.model).toBe("gpt-backup");
    expect(backupSettings.ai.openai.api_key).toBeUndefined();
    expect(backupSettings.ai.anthropic).toEqual({
      base_url: "https://api.anthropic.com",
      model: "claude-sonnet-4-6",
    });
    expect(backupSettings.ai.openrouter).toEqual({
      base_url: "https://openrouter.ai/api/v1",
      model: "openai/gpt-latest",
    });
    expect(backupSettings.ai.openai_compatible).toEqual({
      base_url: "https://llm.backup.example/v1",
      model: "custom-backup-chat",
    });
    expect(backupSettings.ai.deepseek).toEqual({
      base_url: "https://api.deepseek.com",
      model: "deepseek-v4-flash",
    });
    expect(backupSettings.ai.bf16).toEqual({
      base_url: "https://api.bf16.ai/v1",
      model: "backup-bf16-model",
    });
    expect(backupSettings.ai.litellm).toEqual({
      base_url: "https://litellm.backup.example",
      model: "backup-proxy-alias",
    });
    expect(backupSettings.ai.embeddings).toEqual({
      provider: "openai_compatible",
      model: "nomic-embed-text",
      ollama: { base_url: "" },
      openai_compatible: {
        base_url: "https://embed.backup.example/v1",
        model: "custom-backup-embed",
      },
    });
    expect(backupSettings.app.lock.enabled).toBeTrue();
    expect(backupSettings.app.lock.pin_hash).toBeUndefined();
    expect(backupSettings.backup.schedule).toEqual({
      enabled: true,
      cron: "15 2 * * *",
      retention_count: 9,
    });
    expect(backupSettings.backup.s3).toEqual({
      endpoint: "https://s3.example.test",
      bucket: "littleimp",
      region: "eu-central-1",
      prefix: "safe-prefix/",
    });

    const checksums = readFileSync(join(path, "checksums.sha256"), "utf8");
    expect(checksums).toContain("  snapshot.db\n");
    expect(checksums).toContain("  data/settings.json\n");
  });

  it("POST /backup returns 409 when another backup is already in progress", async () => {
    // Kick off first backup but don't await it yet
    const first = app.request("/backup", { method: "POST" });
    const second = app.request("/backup", { method: "POST" });
    const [r1, r2] = await Promise.all([first, second]);
    // One should succeed, one should be 409
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  // ─── GET /backup/list ──────────────────────────────────────────────────────

  it("GET /backup/list returns empty array when no backups exist", async () => {
    const res = await app.request("/backup/list");
    expect(res.status).toBe(200);
    const json = await res.json() as { data: unknown[] };
    expect(json.data).toEqual([]);
  });

  it("GET /backup/list hides incomplete local backup directories", async () => {
    const backupsDir = join(dataDir, "backups");
    const incompleteDir = join(backupsDir, "incomplete-with-manifest");
    mkdirSync(incompleteDir, { recursive: true });
    writeFileSync(join(incompleteDir, "manifest.json"), JSON.stringify({
      version: 1,
      created_at: new Date().toISOString(),
      db_size_bytes: 10,
      bookmark_count: 0,
    }));

    const res = await app.request("/backup/list");
    expect(res.status).toBe(200);
    const json = await res.json() as { data: unknown[] };
    expect(json.data).toEqual([]);
  });

  it("GET /backup/list returns created backup", async () => {
    await app.request("/backup", { method: "POST" });
    const res = await app.request("/backup/list");
    expect(res.status).toBe(200);
    const json = await res.json() as { data: Array<{ name: string; size_bytes: number }> };
    expect(json.data).toHaveLength(1);
    expect(json.data[0].size_bytes).toBeGreaterThan(0);
    expect(json.data[0].name).toBeString();
  });

  it("GET /backup/list returns multiple backups sorted newest first", async () => {
    await app.request("/backup", { method: "POST" });
    await Bun.sleep(10); // ensure different millisecond timestamps
    await app.request("/backup", { method: "POST" });

    const res = await app.request("/backup/list");
    const json = await res.json() as { data: Array<{ created_at: string }> };
    expect(json.data).toHaveLength(2);
    // Newest first
    expect(Date.parse(json.data[0].created_at) >= Date.parse(json.data[1].created_at)).toBeTrue();
  });

  // ─── POST /backup/verify ───────────────────────────────────────────────────

  it("POST /backup/verify validates a local backup without replacing the live database", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    db.exec("CREATE TABLE _verify_marker (id INTEGER PRIMARY KEY)");
    db.exec("INSERT INTO _verify_marker VALUES (42)");
    const liveHashBeforeVerify = await sha256File(dbPath);

    const res = await localOnlyApp.request("/backup/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });

    expect(res.status).toBe(200);
    const json = await res.json() as {
      ok: boolean;
      name: string;
      path: string;
      checksum_verified: boolean;
      verified_files: string[];
      bookmark_count: number;
      created_at: string;
    };
    expect(json.ok).toBeTrue();
    expect(json.name).toBe(backupName);
    expect(json.path).toBe(backupPath);
    expect(json.checksum_verified).toBeTrue();
    expect(json.verified_files).toContain("snapshot.db");
    expect(json.verified_files).toContain("data/settings.json");
    expect(json.bookmark_count).toBe(0);
    expect(json.created_at).toBeString();
    expect(await sha256File(dbPath)).toBe(liveHashBeforeVerify);
    expect(() => db.exec("CREATE TABLE _write_after_verify (id INTEGER PRIMARY KEY)")).not.toThrow();
  });

  it("POST /backup/verify returns 422 for invalid backup names", async () => {
    const traversalAttempts = ["../../etc", "../data", "/etc", "foo/../../bar", "foo\\bar", ".", " name "];
    for (const name of traversalAttempts) {
      const res = await app.request("/backup/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      expect(res.status).toBe(422);
    }
  });

  it("POST /backup/verify returns 422 when checksum verification fails", async () => {
    const backupRes = await app.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    writeFileSync(join(backupPath, "snapshot.db"), "tampered content that will fail checksum");

    const res = await app.request("/backup/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("Checksum");
  });

  it("POST /backup/verify refuses unsupported backup format versions", async () => {
    const backupRes = await app.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const manifestPath = join(backupPath, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { backup_format_version: number };
    manifest.backup_format_version = 999;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const res = await app.request("/backup/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("Unsupported backup format version");
  });

  // ─── POST /backup/package ──────────────────────────────────────────────────

  it("POST /backup/package creates an encrypted package for an existing local backup", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    const res = await localOnlyApp.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "correct horse battery staple" }),
    });

    expect(res.status).toBe(201);
    const json = await res.json() as {
      path: string;
      source_path: string;
      encrypted: boolean;
      size_bytes: number;
      created_at: string;
    };
    expect(json.path).toBe(join(dataDir, "backups", `${backupName}.littleimp-backup.enc`));
    expect(json.source_path).toBe(backupPath);
    expect(json.encrypted).toBeTrue();
    expect(json.size_bytes).toBeGreaterThan(0);
    expect(json.created_at).toBeString();
    expect(existsSync(json.path)).toBeTrue();
  });

  it("POST /backup/package returns 422 when the password is missing", async () => {
    const backupRes = await app.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    const res = await app.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "" }),
    });

    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("Password is required");
  });

  it("POST /backup/package returns 400 when the body is not an object", async () => {
    const res = await app.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    });

    expect(res.status).toBe(400);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("Request body must be an object");
  });

  it("POST /backup/package returns 422 when backup verification fails", async () => {
    const backupRes = await app.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    writeFileSync(join(backupPath, "snapshot.db"), "tampered content that will fail checksum");

    const res = await app.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "correct horse battery staple" }),
    });

    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("Checksum");
  });

  it("POST /backup/package/verify validates an encrypted package without replacing the live database", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const packageRes = await localOnlyApp.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "correct horse battery staple" }),
    });
    const { path: packagePath } = await packageRes.json() as { path: string };

    db.exec("CREATE TABLE _encrypted_verify_marker (id INTEGER PRIMARY KEY)");
    db.exec("INSERT INTO _encrypted_verify_marker VALUES (42)");
    const liveHashBeforeVerify = await sha256File(dbPath);

    const res = await localOnlyApp.request("/backup/package/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: packagePath, password: "correct horse battery staple" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json() as {
      ok: boolean;
      path: string;
      package_encrypted: boolean;
      checksum_verified: boolean;
      verified_files: string[];
      bookmark_count: number;
      created_at: string;
    };
    expect(json.ok).toBeTrue();
    expect(json.path).toBe(packagePath);
    expect(json.package_encrypted).toBeTrue();
    expect(json.checksum_verified).toBeTrue();
    expect(json.verified_files).toContain("snapshot.db");
    expect(json.verified_files).toContain("data/settings.json");
    expect(json.bookmark_count).toBe(0);
    expect(json.created_at).toBeString();
    expect(await sha256File(dbPath)).toBe(liveHashBeforeVerify);
    expect(() => db.exec("CREATE TABLE _write_after_encrypted_verify (id INTEGER PRIMARY KEY)")).not.toThrow();
  });

  it("POST /backup/package/verify returns 422 for wrong encrypted package passwords", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const packageRes = await localOnlyApp.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "correct-password" }),
    });
    const { path: packagePath } = await packageRes.json() as { path: string };

    const res = await localOnlyApp.request("/backup/package/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: packagePath, password: "wrong-password" }),
    });

    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("password is incorrect or package is corrupted");
  });

  it("POST /backup/package/verify accepts package symlinks that resolve outside the backup directory", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const outsidePackagePath = join(tmpDir, "outside-package.littleimp-backup.enc");
    await createEncryptedBackupPackage({
      sourceDir: backupPath,
      outputPath: outsidePackagePath,
      password: "correct horse battery staple",
    });
    const symlinkPath = join(dataDir, "backups", "outside-link.littleimp-backup.enc");
    symlinkSync(outsidePackagePath, symlinkPath);

    const res = await localOnlyApp.request("/backup/package/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: symlinkPath, password: "correct horse battery staple" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json() as {
      ok: boolean;
      path: string;
      package_encrypted: boolean;
      checksum_verified: boolean;
      verified_files: string[];
      bookmark_count: number;
      created_at: string;
    };
    expect(json.ok).toBeTrue();
    expect(json.checksum_verified).toBeTrue();
    expect(json.verified_files).toContain("snapshot.db");
  });

  it("POST /backup/package/verify accepts a package at an arbitrary path outside the backup directory", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    // Create a package at a path outside the configured backup directory
    const outsideDir = mkdtempSync(join(tmpdir(), "littleimp-outside-test-"));
    const outsidePackagePath = join(outsideDir, "remote-package.littleimp-backup.enc");
    const packageRes = await localOnlyApp.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "test-password" }),
    });
    const { path: createdPackagePath } = await packageRes.json() as { path: string };
    // Move the package to the outside path
    renameSync(createdPackagePath, outsidePackagePath);

    const res = await localOnlyApp.request("/backup/package/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: outsidePackagePath, password: "test-password" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json() as {
      ok: boolean;
      path: string;
      package_encrypted: boolean;
      checksum_verified: boolean;
      bookmark_count: number;
    };
    expect(json.ok).toBeTrue();
    expect(json.package_encrypted).toBeTrue();
    expect(json.checksum_verified).toBeTrue();
    // Cleanup
    rmSync(outsideDir, { recursive: true, force: true });
  });

  // ─── POST /restore ─────────────────────────────────────────────────────────

  it("POST /restore with a valid backup restores the database file", async () => {
    // Create backup and get its name
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const snapshotPath = join(backupPath, "snapshot.db");

    // Mutate the live DB after backup so the files differ
    db.exec("CREATE TABLE _test_marker (id INTEGER PRIMARY KEY)");
    db.exec("INSERT INTO _test_marker VALUES (42)");

    // Restore
    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(200);
    const json = await res.json() as {
      restored_at: string;
      bookmark_count: number;
      checksum_verified: boolean;
      rollback_path: string;
      restart_required: boolean;
      restart_command: string;
      health_url: string;
      rollback_instructions: string[];
    };
    expect(json.restored_at).toBeString();
    expect(json.bookmark_count).toBe(0);
    expect(json.checksum_verified).toBeTrue();
    expect(json.rollback_path).toBeString();
    expect(existsSync(join(json.rollback_path, "littleimp.db"))).toBeTrue();
    expect(json.restart_required).toBeTrue();
    expect(json.restart_command).toBeString();
    expect(json.restart_command.length).toBeGreaterThan(0);
    expect(json.health_url).toBe("http://127.0.0.1:3210/health");
    expect(json.rollback_instructions.join("\n")).toContain(json.rollback_path);
    expect(json.rollback_instructions.join("\n")).toContain("littleimp.db");

    // Verify the live DB file now matches the snapshot byte-for-byte
    const restoredHash = await sha256File(dbPath);
    const snapshotHash = await sha256File(snapshotPath);
    expect(restoredHash).toBe(snapshotHash);
  });

  it("POST /restore preserves tag descriptions from the backup", async () => {
    db.run("INSERT INTO tags (name, description) VALUES ('rag', 'Retrieval notes')");
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const backupName = ((await backupRes.json()) as { path: string }).path.split("/").at(-1)!;

    db.run("UPDATE tags SET description = 'changed after backup'");
    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(200);

    const restored = new Database(dbPath);
    try {
      const row = restored
        .query<{ description: string | null }, []>("SELECT description FROM tags WHERE name = 'rag'")
        .get();
      expect(row?.description).toBe("Retrieval notes");
    } finally {
      restored.close();
    }
  });

  it("POST /restore accepts an older backup whose tags table has no description column", async () => {
    db.run("INSERT INTO tags (name) VALUES ('legacy')");
    db.run("ALTER TABLE tags DROP COLUMN description");
    db.run("DELETE FROM schema_migrations WHERE version = '0022'");
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const backupName = ((await backupRes.json()) as { path: string }).path.split("/").at(-1)!;

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(200);

    const restored = new Database(dbPath);
    try {
      const row = restored
        .query<{ name: string; description: string | null }, []>("SELECT name, description FROM tags WHERE name = 'legacy'")
        .get();
      expect(row).toEqual({ name: "legacy", description: null });
    } finally {
      restored.close();
    }
  });

  it("POST /restore stores rollback data inside DATA_DIR when its parent is not writable", async () => {
    process.env.XDG_CONFIG_HOME = join(dataDir, "config-home");
    settingsManager.invalidate();
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    chmodSync(tmpDir, 0o555);
    try {
      const res = await localOnlyApp.request("/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: backupName }),
      });

      expect(res.status).toBe(200);
      const json = await res.json() as { rollback_path: string; restart_required: boolean };
      expect(json.rollback_path.startsWith(`${join(dataDir, "restore-rollbacks")}/`)).toBeTrue();
      expect(existsSync(join(json.rollback_path, "littleimp.db"))).toBeTrue();
      expect(json.restart_required).toBeTrue();
    } finally {
      chmodSync(tmpDir, 0o755);
    }
  });

  it("POST /restore closes the live database handle until restart", async () => {
    // Background work is told to stop while the handle is still open.
    const dbOpenAtNotice: boolean[] = [];
    const onDatabaseClose = () => {
      dbOpenAtNotice.push((() => { try { db.query("SELECT 1").get(); return true; } catch { return false; } })());
    };
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG, onDatabaseClose });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(200);

    expect(() => db.exec("CREATE TABLE _write_after_restore (id INTEGER PRIMARY KEY)")).toThrow();
    expect(dbOpenAtNotice).toEqual([true]);
  });

  it("POST /restore refuses a backup without checksums", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    rmSync(join(backupPath, "checksums.sha256"), { force: true });

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("checksum");
  });

  it("POST /restore refuses unsupported backup format versions", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const manifestPath = join(backupPath, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { backup_format_version: number };
    manifest.backup_format_version = 999;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("Unsupported backup format version");
  });

  it("POST /restore refuses manifests that point at unexpected payload paths", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const manifestPath = join(backupPath, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      database: { filename: string };
    };
    manifest.database.filename = "data/littleimp.db";
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("Unsupported database filename");
  });

  it("POST /restore refuses backups with newer database schema versions", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const manifestPath = join(backupPath, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      database: { schema_version: string };
    };
    manifest.database.schema_version = "9999";
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("newer than this daemon supports");
  });

  it("POST /restore restores backed-up non-secret settings without clearing current secrets", async () => {
    settingsManager.write({
      ai: {
        provider: "ollama",
        fallbacks: [],
        openai: { api_key: "backup-secret", model: "gpt-backup" },
        ollama: { base_url: "http://localhost:11434", model: "llama3.2" },
        anthropic: {
          api_key: "backup-anthropic-secret",
          base_url: "https://api.anthropic.com",
          model: "claude-sonnet-4-6",
        },
        openrouter: {
          api_key: "backup-openrouter-secret",
          base_url: "https://openrouter.ai/api/v1",
          model: "openai/gpt-latest",
        },
        openai_compatible: {
          api_key: "backup-custom-secret",
          base_url: "https://llm.backup.example/v1",
          model: "custom-backup-chat",
        },
        deepseek: {
          api_key: "backup-deepseek-secret",
          base_url: "https://api.deepseek.com",
          model: "deepseek-v4-flash",
        },
        cheaperinference: cheaperInferenceSettings("backup"),
        requesty: requestySettings("backup"),
        bf16: bf16Settings("backup"),
        litellm: litellmSettings("backup"),
        embeddings: {
          provider: "openai_compatible",
          model: "nomic-embed-text",
          openai: { api_key: "" },
          ollama: { base_url: "" },
          openai_compatible: {
            api_key: "backup-embedding-secret",
            base_url: "https://embed.backup.example/v1",
            model: "custom-backup-embed",
          },
        },
      },
      backup: {
        local: { destination_path: "" },
        schedule: { enabled: true, cron: "30 4 * * *", retention_count: 12 },
        s3: {
          endpoint: "https://s3.backup.example",
          bucket: "backup-bucket",
          access_key: "backup-access",
          secret_key: "backup-secret-key",
          region: "eu-west-1",
          prefix: "backup-prefix/",
        },
      },
    });

    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    settingsManager.write({
      ai: {
        provider: "openai",
        fallbacks: [],
        openai: { api_key: "current-secret", model: "gpt-current" },
        ollama: { base_url: "http://localhost:11434", model: "llama-current" },
        anthropic: {
          api_key: "current-anthropic-secret",
          base_url: "https://api.anthropic.com",
          model: "claude-current",
        },
        openrouter: {
          api_key: "current-openrouter-secret",
          base_url: "https://openrouter.ai/api/v1",
          model: "current-router",
        },
        openai_compatible: {
          api_key: "current-custom-secret",
          base_url: "https://llm.current.example/v1",
          model: "custom-current-chat",
        },
        deepseek: {
          api_key: "current-deepseek-secret",
          base_url: "https://api.deepseek.com",
          model: "deepseek-current",
        },
        cheaperinference: cheaperInferenceSettings("current"),
        requesty: requestySettings("current"),
        bf16: bf16Settings("current"),
        litellm: litellmSettings("current"),
        embeddings: {
          provider: "openai",
          model: "embed-current",
          openai: { api_key: "" },
          ollama: { base_url: "" },
          openai_compatible: {
            api_key: "current-embedding-secret",
            base_url: "https://embed.current.example/v1",
            model: "custom-current-embed",
          },
        },
      },
      backup: {
        local: { destination_path: "" },
        schedule: { enabled: false, cron: "0 1 * * *", retention_count: 3 },
        s3: {
          endpoint: "",
          bucket: "current-bucket",
          access_key: "current-access",
          secret_key: "current-secret-key",
          region: "us-east-1",
          prefix: "current-prefix/",
        },
      },
    });

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(200);

    const restored = settingsManager.read();
    expect(restored.ai.provider).toBe("ollama");
    expect(restored.ai.openai.model).toBe("gpt-backup");
    expect(restored.ai.openai.api_key).toBe("current-secret");
    expect(restored.ai.ollama.model).toBe("llama3.2");
    expect(restored.ai.anthropic.model).toBe("claude-sonnet-4-6");
    expect(restored.ai.anthropic.api_key).toBe("current-anthropic-secret");
    expect(restored.ai.openrouter.model).toBe("openai/gpt-latest");
    expect(restored.ai.openrouter.api_key).toBe("current-openrouter-secret");
    expect(restored.ai.openai_compatible.model).toBe("custom-backup-chat");
    expect(restored.ai.openai_compatible.api_key).toBe("current-custom-secret");
    expect(restored.ai.deepseek.model).toBe("deepseek-v4-flash");
    expect(restored.ai.deepseek.api_key).toBe("current-deepseek-secret");
    expect(restored.ai.bf16.model).toBe("backup-bf16-model");
    expect(restored.ai.bf16.api_key).toBe("current-bf16-secret");
    expect(restored.ai.litellm.model).toBe("backup-proxy-alias");
    expect(restored.ai.litellm.api_key).toBe("current-litellm-virtual-key");
    expect(restored.ai.embeddings.provider).toBe("openai_compatible");
    expect(restored.ai.embeddings.model).toBe("nomic-embed-text");
    expect(restored.ai.embeddings.openai_compatible.model).toBe("custom-backup-embed");
    expect(restored.ai.embeddings.openai_compatible.api_key).toBe("current-embedding-secret");
    // This device's backup schedule and S3 connection are kept on restore.
    expect(restored.backup.schedule).toEqual({
      enabled: false,
      cron: "0 1 * * *",
      retention_count: 3,
    });
    expect(restored.backup.s3.access_key).toBe("current-access");
    expect(restored.backup.s3.secret_key).toBe("current-secret-key");
    expect(restored.backup.s3.bucket).toBe("current-bucket");
    expect(restored.backup.s3.prefix).toBe("current-prefix/");
    expect(restored.backup.s3.endpoint).toBe("");
  });

  it("POST /restore returns 422 when name field is missing", async () => {
    const res = await app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(422);
  });

  it("POST /restore returns 422 when backup name does not exist", async () => {
    const res = await app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "nonexistent-backup" }),
    });
    expect(res.status).toBe(422);
  });

  it("POST /restore returns 422 for path traversal attempts", async () => {
    const traversalAttempts = ["../../etc", "../data", "/etc", "foo/../../bar", "foo\\bar", ".", " name "];
    for (const name of traversalAttempts) {
      const res = await app.request("/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      expect(res.status).toBe(422);
    }
  });

  it("POST /restore returns 422 when checksum is wrong (tampered snapshot)", async () => {
    const backupRes = await app.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;

    // Tamper with the snapshot file
    writeFileSync(join(backupPath, "snapshot.db"), "tampered content that will fail checksum");

    const res = await app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("Checksum");
  });

  it("POST /restore restores from an encrypted package path after password verification", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const snapshotPath = join(backupPath, "snapshot.db");
    const packageRes = await localOnlyApp.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "correct horse battery staple" }),
    });
    const { path: packagePath } = await packageRes.json() as { path: string };

    db.exec("CREATE TABLE _encrypted_restore_marker (id INTEGER PRIMARY KEY)");
    db.exec("INSERT INTO _encrypted_restore_marker VALUES (42)");

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "encrypted_package",
        path: packagePath,
        password: "correct horse battery staple",
      }),
    });

    expect(res.status).toBe(200);
    const json = await res.json() as {
      restored_at: string;
      bookmark_count: number;
      checksum_verified: boolean;
      rollback_path: string;
      restart_required: boolean;
    };
    expect(json.restored_at).toBeString();
    expect(json.bookmark_count).toBe(0);
    expect(json.checksum_verified).toBeTrue();
    expect(existsSync(join(json.rollback_path, "littleimp.db"))).toBeTrue();
    expect(json.restart_required).toBeTrue();
    expect(await sha256File(dbPath)).toBe(await sha256File(snapshotPath));
  });

  it("POST /restore rejects wrong encrypted package passwords before replacing the database", async () => {
    const localOnlyApp = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const backupRes = await localOnlyApp.request("/backup", { method: "POST" });
    const { path: backupPath } = await backupRes.json() as { path: string };
    const backupName = backupPath.split("/").at(-1)!;
    const packageRes = await localOnlyApp.request("/backup/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName, password: "correct-password" }),
    });
    const { path: packagePath } = await packageRes.json() as { path: string };

    db.exec("CREATE TABLE _encrypted_restore_password_marker (id INTEGER PRIMARY KEY)");
    const liveHashBeforeRestore = await sha256File(dbPath);

    const res = await localOnlyApp.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "encrypted_package",
        path: packagePath,
        password: "wrong-password",
      }),
    });

    expect(res.status).toBe(422);
    const json = await res.json() as { error: string };
    expect(json.error).toInclude("password is incorrect or package is corrupted");
    expect(await sha256File(dbPath)).toBe(liveHashBeforeRestore);
    expect(() => db.exec("CREATE TABLE _write_after_wrong_password (id INTEGER PRIMARY KEY)")).not.toThrow();
  });

  it("POST /restore returns 422 when snapshot.db is missing", async () => {
    // Create a fake backup dir inside the backups/ directory
    const backupsDir = join(dataDir, "backups");
    mkdirSync(backupsDir, { recursive: true });
    const fakeName = "fake-backup-no-snapshot";
    const fakeDir = join(backupsDir, fakeName);
    mkdirSync(fakeDir, { recursive: true });
    writeFileSync(join(fakeDir, "manifest.json"), JSON.stringify({ version: 1 }));

    const res = await app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: fakeName }),
    });
    expect(res.status).toBe(422);
  });
});

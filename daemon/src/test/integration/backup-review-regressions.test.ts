import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  applyRetentionPolicy,
  createBackupRoute,
  createBackupSnapshot,
} from "../../routes/backup.js";
import { createEncryptedBackupPackage, extractEncryptedBackupPackage } from "../../backup/package.js";
import { createScheduledBackupTask } from "../../backup/scheduled.js";
import { loadDeviceIdentity } from "../../backup/device.js";
import { releaseBackupLock, tryAcquireBackupLock } from "../../backup/lock.js";
import { backupCronError, effectiveBackupCron, FALLBACK_BACKUP_CRON } from "../../lib/cron.js";
import { runMigrations } from "../../db/migrations.js";
import { BookmarkRepository } from "../../db/bookmark-repository.js";
import { getConfigDir, getConfigFile, settingsManager, validateSettingsPatch } from "../../settings.js";
import { restartCommandForPlatform, stopCommandForPlatform } from "../../restore-recovery.js";
import { resolveRuntimeSettings } from "../../runtime-settings.js";
import { Config } from "../../config.js";
import { log } from "../../logger.js";

const EMPTY_S3 = {
  endpoint: "",
  bucket: "",
  access_key: "",
  secret_key: "",
  region: "us-east-1",
  prefix: "little-imp-backups/",
};

function makeFileDb(dir: string): { db: Database; dbPath: string } {
  const dbPath = join(dir, "littleimp.db");
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  return { db, dbPath };
}

function addMedia(db: Database, dataDir: string, fileName: string, contents: string): string {
  const bookmarkId = new BookmarkRepository(db, { dataDir }).create(`https://example.com/${crypto.randomUUID()}`, "t").id;
  const cachePath = join("media-cache", "bookmarks", bookmarkId, fileName);
  mkdirSync(join(dataDir, "media-cache", "bookmarks", bookmarkId), { recursive: true });
  writeFileSync(join(dataDir, cachePath), contents);
  db.run(
    `INSERT INTO bookmark_media
       (id, bookmark_id, kind, source_url, cache_path, media_type, size_bytes, alt, display_order)
     VALUES (?, ?, 'screenshot', ?, ?, 'image/png', ?, NULL, 0)`,
    [crypto.randomUUID(), bookmarkId, `legacy://1/screenshot/${fileName}`, cachePath, contents.length]
  );
  return cachePath;
}

describe("backup review regressions", () => {
  const originalConfigHome = process.env.XDG_CONFIG_HOME;
  let tmpDir: string;
  let dataDir: string;
  let backupsDir: string;
  let db: Database;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "littleimp-backup-regress-"));
    process.env.XDG_CONFIG_HOME = join(tmpDir, "config-home");
    settingsManager.invalidate();
    dataDir = join(tmpDir, "data");
    backupsDir = join(dataDir, "backups");
    mkdirSync(dataDir, { recursive: true });
    ({ db, dbPath } = makeFileDb(dataDir));
  });

  afterEach(() => {
    releaseBackupLock();
    try { db.close(); } catch { /* ignore */ }
    try { chmodSync(tmpDir, 0o700); } catch { /* ignore */ }
    rmSync(tmpDir, { recursive: true, force: true });
    if (originalConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalConfigHome;
    settingsManager.invalidate();
  });

  // Issue 1: retention only prunes scheduled snapshots.
  it("retention deletes only the oldest scheduled snapshots, never manual ones or packages", async () => {
    const manual = await createBackupSnapshot(db, backupsDir, { dataDir });
    await Bun.sleep(5);
    const pkgPath = join(backupsDir, "manual.littleimp-backup.enc");
    await createEncryptedBackupPackage({ sourceDir: manual.path, outputPath: pkgPath, password: "pw" });
    const scheduled: string[] = [];
    for (let i = 0; i < 3; i++) {
      scheduled.push((await createBackupSnapshot(db, backupsDir, { dataDir, trigger: "scheduled" })).path);
      await Bun.sleep(5);
    }

    expect(applyRetentionPolicy(backupsDir, 1, { deviceId: loadDeviceIdentity(dataDir).id })).toBe(2);
    expect(existsSync(manual.path)).toBe(true);
    expect(existsSync(pkgPath)).toBe(true);
    expect(existsSync(scheduled[2])).toBe(true);
    expect(existsSync(scheduled[0])).toBe(false);
    expect(existsSync(scheduled[1])).toBe(false);
  });

  it("the scheduled task marks its snapshots and never prunes manual ones", async () => {
    settingsManager.write({
      backup: { schedule: { enabled: true, cron: "0 3 * * *", retention_count: 1 } },
    } as never);
    const manual = await createBackupSnapshot(db, backupsDir, { dataDir });
    // Two scheduled runs, each one day apart.
    let now = new Date(Date.now() + 2 * 86_400_000);
    const task = createScheduledBackupTask({ db, dataDir, now: () => now });
    expect(await task()).toBe("created");
    await Bun.sleep(5);
    now = new Date(now.getTime() + 2 * 86_400_000);
    const firstScheduled = readdirSync(backupsDir).filter((name) => join(backupsDir, name) !== manual.path);
    expect(firstScheduled).toHaveLength(1);
    const manifest = JSON.parse(readFileSync(join(backupsDir, firstScheduled[0], "manifest.json"), "utf8"));
    expect(manifest.trigger).toBe("scheduled");
    expect(await task()).toBe("created");
    expect(existsSync(manual.path)).toBe(true);
    expect(readdirSync(backupsDir)).toHaveLength(2);
  });

  // Issue 1 + 2: cron validation.
  it("rejects crons that fire more often than hourly or never", () => {
    expect(backupCronError("* * * * *")).toContain("once per hour");
    expect(backupCronError("*/30 * * * *")).toContain("once per hour");
    expect(backupCronError("0,30 3 * * *")).toContain("once per hour");
    expect(backupCronError("0 0 31 2 *")).toContain("never fires");
    expect(backupCronError("0 * * * *")).toBeNull();
    expect(backupCronError("0 3 * * *")).toBeNull();
    expect(validateSettingsPatch({ backup: { schedule: { cron: "*/5 * * * *" } } })).toContain("once per hour");
  });

  it("PUT /backup/schedule rejects a sub-hourly cron", async () => {
    const app = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3 });
    const res = await app.request("/backup/schedule", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cron: "*/5 * * * *" }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toContain("once per hour");
  });

  it("an unusable saved cron is reported, logged once and replaced by a daily 03:00 run", async () => {
    mkdirSync(getConfigDir(), { recursive: true });
    writeFileSync(
      getConfigFile(),
      JSON.stringify({ backup: { schedule: { enabled: true, cron: "* * * * *", retention_count: 3 } } })
    );
    settingsManager.invalidate();

    const effective = effectiveBackupCron("* * * * *");
    expect(effective.cron).toBe(FALLBACK_BACKUP_CRON);

    const app = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3 });
    const res = await app.request("/backup/schedule");
    const { data } = (await res.json()) as { data: { error?: string; next_run_at: string | null; cron: string } };
    expect(data.cron).toBe("* * * * *");
    expect(data.error).toContain("03:00");
    const next = new Date(data.next_run_at!);
    expect(next.getHours()).toBe(3);
    expect(next.getMinutes()).toBe(0);

    const errorSpy = spyOn(log, "error");
    try {
      let now = new Date();
      const task = createScheduledBackupTask({ db, dataDir, now: () => now });
      expect(await task()).toBe("created"); // never backed up: catch up
      // With "* * * * *" this would be due a few minutes later; with the fallback it is not.
      now = new Date(now.getTime() + 5 * 60_000);
      const outcome = await task();
      if (now.getHours() !== 3 || now.getMinutes() > 5) expect(outcome).toBe("not_due");
      const cronErrors = errorSpy.mock.calls.filter((call) => String(call[0]).includes("saved cron"));
      expect(cronErrors).toHaveLength(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  // Issue 3: per-file media copy errors.
  it("skips and counts media files that cannot be copied, keeping the database backup", async () => {
    const good = addMedia(db, dataDir, "good.png", "good");
    const bad = addMedia(db, dataDir, "bad.png", "bad");
    chmodSync(join(dataDir, bad), 0o000);
    try {
      const result = await createBackupSnapshot(db, backupsDir, { dataDir });
      expect(result.media_skipped).toBe(1);
      expect(result.warnings?.[0]).toContain("could not be copied");
      expect(existsSync(join(result.path, "snapshot.db"))).toBe(true);
      expect(existsSync(join(result.path, good))).toBe(true);
      expect(existsSync(join(result.path, bad))).toBe(false);
      const checksums = readFileSync(join(result.path, "checksums.sha256"), "utf8");
      expect(checksums).toContain(good);
      expect(checksums).not.toContain(bad);
    } finally {
      chmodSync(join(dataDir, bad), 0o600);
    }
  });

  // Issue 4: hard links between local snapshots.
  it("hard-links unchanged media from the previous snapshot and copies changed media", async () => {
    const same = addMedia(db, dataDir, "same.png", "unchanged");
    const changed = addMedia(db, dataDir, "changed.png", "v1");
    const first = await createBackupSnapshot(db, backupsDir, { dataDir });
    await Bun.sleep(5);
    writeFileSync(join(dataDir, changed), "v2-longer");
    const second = await createBackupSnapshot(db, backupsDir, { dataDir });

    expect(statSync(join(second.path, same)).ino).toBe(statSync(join(first.path, same)).ino);
    expect(statSync(join(second.path, changed)).ino).not.toBe(statSync(join(first.path, changed)).ino);
    expect(readFileSync(join(second.path, changed), "utf8")).toBe("v2-longer");

    const app = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3 });
    const verify = await app.request("/backup/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: second.path.split("/").at(-1) }),
    });
    expect(verify.status).toBe(200);

    // Deleting the older snapshot leaves the linked file intact.
    rmSync(first.path, { recursive: true, force: true });
    expect(readFileSync(join(second.path, same), "utf8")).toBe("unchanged");
  });

  it("copies media instead of linking when the previous snapshot's file changed at the same size", async () => {
    const media = addMedia(db, dataDir, "same-size.png", "original");
    const first = await createBackupSnapshot(db, backupsDir, { dataDir });
    await Bun.sleep(5);
    // Same size, different bytes: the recorded checksum no longer describes the file.
    rmSync(join(first.path, media));
    writeFileSync(join(first.path, media), "tampered");

    const second = await createBackupSnapshot(db, backupsDir, { dataDir });
    expect(statSync(join(second.path, media)).ino).not.toBe(statSync(join(first.path, media)).ino);
    expect(readFileSync(join(second.path, media), "utf8")).toBe("original");
  });

  // Issue 4: encrypted package media cap.
  it("omits media from an encrypted package above the cap and the package still restores", async () => {
    const media = addMedia(db, dataDir, "big.png", "x".repeat(4096));
    const snapshot = await createBackupSnapshot(db, backupsDir, { dataDir });
    const outputPath = join(tmpDir, "capped.littleimp-backup.enc");
    const result = await createEncryptedBackupPackage({
      sourceDir: snapshot.path,
      outputPath,
      password: "pw",
      mediaCapBytes: 1024,
    });
    expect(result.media_omitted).toBe(true);
    expect(result.warnings?.[0]).toContain("512 MiB");

    const extractDir = join(tmpDir, "extract");
    const verification = await extractEncryptedBackupPackage({ packagePath: outputPath, outputDir: extractDir, password: "pw" });
    expect(verification.verified_files).not.toContain(media);
    expect(existsSync(join(extractDir, media))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(extractDir, "manifest.json"), "utf8"));
    expect(manifest.media_omitted).toBe(true);
    expect(manifest.included_files).not.toContain(media);

    // Under the cap, media is included byte for byte.
    const fullPath = join(tmpDir, "full.littleimp-backup.enc");
    const full = await createEncryptedBackupPackage({ sourceDir: snapshot.path, outputPath: fullPath, password: "pw" });
    expect(full.media_omitted).toBeUndefined();
    const fullDir = join(tmpDir, "extract-full");
    await extractEncryptedBackupPackage({ packagePath: fullPath, outputDir: fullDir, password: "pw" });
    expect(readFileSync(join(fullDir, media), "utf8")).toBe("x".repeat(4096));
  });

  // Issue 12: shared lock.
  it("the scheduled task skips while a backup or restore holds the shared lock", async () => {
    settingsManager.write({ backup: { schedule: { enabled: true, cron: "0 3 * * *", retention_count: 3 } } } as never);
    const task = createScheduledBackupTask({ db, dataDir });
    expect(tryAcquireBackupLock()).toBe(true);
    try {
      expect(await task()).toBe("busy");
      const app = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3 });
      expect((await app.request("/backup", { method: "POST" })).status).toBe(409);
    } finally {
      releaseBackupLock();
    }
    expect(await task()).toBe("created");
  });
});

// Issue 5: macOS commands survive KeepAlive.
describe("restore recovery commands on macOS", () => {
  it("unloads and loads the LaunchAgent plist instead of stop/start", () => {
    const env = { HOME: "/Users/example" };
    const plist = "/Users/example/Library/LaunchAgents/com.littleimp.daemon.plist";
    expect(stopCommandForPlatform("darwin", env)).toBe(`launchctl unload -w ${plist}`);
    expect(restartCommandForPlatform("darwin", env)).toBe(
      `launchctl unload -w ${plist}; launchctl load -w ${plist}`
    );
    expect(restartCommandForPlatform("darwin", { HOME: "/Users/a b" })).toContain(
      "'/Users/a b/Library/LaunchAgents/com.littleimp.daemon.plist'"
    );
    const brew = { ...env, LITTLEIMP_PACKAGE_MANAGER: "homebrew" };
    expect(restartCommandForPlatform("darwin", brew)).toBe("brew services restart grimoire");
    expect(stopCommandForPlatform("darwin", brew)).toBe("brew services stop grimoire");
  });
});

// Issue 11: the saved OpenAI key never goes to another embedding host.
describe("embedding key routing", () => {
  type MutableConfig = { EMBEDDING_API_KEY: string; EMBEDDING_BASE_URL: string; LLM_API_KEY: string };
  const mutable = Config as unknown as MutableConfig;
  const original = {
    EMBEDDING_API_KEY: mutable.EMBEDDING_API_KEY,
    EMBEDDING_BASE_URL: mutable.EMBEDDING_BASE_URL,
    LLM_API_KEY: mutable.LLM_API_KEY,
  };
  afterEach(() => Object.assign(mutable, original));

  it("does not fall back to the saved OpenAI key for a non-OpenAI embedding host", () => {
    mutable.EMBEDDING_BASE_URL = "https://proxy.invalid/v1";
    mutable.EMBEDDING_API_KEY = "";
    mutable.LLM_API_KEY = "";
    const settings = structuredClone(settingsManager.read());
    settings.ai.openai.api_key = "sk-saved-openai";
    settings.ai.embeddings.provider = "openai";
    const resolved = resolveRuntimeSettings(settings);
    expect(resolved.embeddingConfig?.apiKey ?? "").not.toBe("sk-saved-openai");
    expect(resolved.embeddingConfig).toBeNull();
  });
});

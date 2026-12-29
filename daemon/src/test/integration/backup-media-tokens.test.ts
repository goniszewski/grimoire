import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { createBackupRoute, createBackupSnapshot } from "../../routes/backup.js";
import { createEncryptedBackupPackage } from "../../backup/package.js";
import { createScheduledBackupTask, isBackupDue } from "../../backup/scheduled.js";
import { runMigrations } from "../../db/migrations.js";
import { BookmarkRepository } from "../../db/bookmark-repository.js";
import { IntegrationTokenRepository } from "../../db/integration-token-repository.js";
import { settingsManager } from "../../settings.js";

function makeFileDb(dir: string): { db: Database; dbPath: string } {
  const dbPath = join(dir, "littleimp.db");
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  return { db, dbPath };
}

function addMedia(db: Database, dataDir: string, bookmarkId: string, fileName: string, contents: string): string {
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

describe("backup media, token state and scheduled backups", () => {
  const originalConfigHome = process.env.XDG_CONFIG_HOME;
  let tmpDir: string;
  let dataDir: string;
  let db: Database;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "littleimp-backup-media-"));
    process.env.XDG_CONFIG_HOME = join(tmpDir, "config-home");
    settingsManager.invalidate();
    dataDir = join(tmpDir, "data");
    mkdirSync(dataDir, { recursive: true });
    ({ db, dbPath } = makeFileDb(dataDir));
  });

  afterEach(() => {
    try { db.close(); } catch { /* ignore */ }
    rmSync(tmpDir, { recursive: true, force: true });
    if (originalConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalConfigHome;
    settingsManager.invalidate();
  });

  it("includes cached media in the backup, its checksums and the encrypted package", async () => {
    const repo = new BookmarkRepository(db, { dataDir });
    const bookmark = repo.create("https://example.com/a", "A");
    const cachePath = addMedia(db, dataDir, bookmark.id, "shot.png", "PNGDATA");

    const result = await createBackupSnapshot(db, join(dataDir, "backups"), { dataDir });
    expect(readFileSync(join(result.path, cachePath), "utf8")).toBe("PNGDATA");
    expect(readFileSync(join(result.path, "checksums.sha256"), "utf8")).toContain(cachePath);
    const manifest = JSON.parse(readFileSync(join(result.path, "manifest.json"), "utf8")) as { included_files: string[] };
    expect(manifest.included_files).toContain(cachePath);

    const pkg = await createEncryptedBackupPackage({
      sourceDir: result.path,
      outputPath: join(tmpDir, "out.littleimp-backup.enc"),
      password: "pw",
    });
    expect(existsSync(pkg.path)).toBe(true);
    expect(readdirSync(tmpDir).filter((n) => n.includes(".partial-"))).toHaveLength(0);
  });

  it("restores media and moves media of bookmarks absent from the backup into the rollback dir", async () => {
    const repo = new BookmarkRepository(db, { dataDir });
    const kept = repo.create("https://example.com/kept", "Kept");
    const keptPath = addMedia(db, dataDir, kept.id, "shot.png", "OLD");
    const app = createBackupRoute({ db, dbPath, dataDir });
    const backupRes = await app.request("/backup", { method: "POST" });
    expect(backupRes.status).toBe(201);
    const backupName = (await backupRes.json() as { path: string }).path.split("/").pop()!;

    // After the backup: media lost for the kept bookmark, a new bookmark is added.
    rmSync(join(dataDir, keptPath));
    const added = repo.create("https://example.com/new", "New");
    const addedPath = addMedia(db, dataDir, added.id, "new.png", "NEW");

    const restoreRes = await app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(restoreRes.status).toBe(200);
    const restore = await restoreRes.json() as { rollback_path: string; rollback_instructions: string[] };

    expect(readFileSync(join(dataDir, keptPath), "utf8")).toBe("OLD");
    expect(existsSync(join(dataDir, addedPath))).toBe(false);
    expect(readFileSync(join(restore.rollback_path, addedPath), "utf8")).toBe("NEW");
    expect(restore.rollback_instructions.join("\n")).toContain("media-cache");
  });

  it("keeps tokens revoked after the backup revoked when that backup is restored", async () => {
    const tokens = new IntegrationTokenRepository(db);
    const created = tokens.create("bookmarklet");
    const app = createBackupRoute({ db, dbPath, dataDir });
    const backupRes = await app.request("/backup", { method: "POST" });
    const backupName = (await backupRes.json() as { path: string }).path.split("/").pop()!;

    expect(tokens.revoke(created.record.id)).toBe(true);
    const restoreRes = await app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: backupName }),
    });
    expect(restoreRes.status).toBe(200);

    const reopened = new Database(dbPath);
    try {
      expect(new IntegrationTokenRepository(reopened).verify(created.token)).toBeNull();
    } finally {
      reopened.close();
    }
  });

  it("decides due backups from the newest backup and the real cron schedule", () => {
    const last = new Date(2026, 0, 14, 3, 0, 20);
    expect(isBackupDue("0 3 * * *", null, new Date(2026, 0, 14, 9, 0))).toBe(true);
    expect(isBackupDue("0 3 * * *", last, new Date(2026, 0, 14, 23, 0))).toBe(false);
    // Daemon was down at 03:00 on the 15th: caught up later that day.
    expect(isBackupDue("0 3 * * *", last, new Date(2026, 0, 15, 9, 0))).toBe(true);
    expect(isBackupDue("0 */6 * * *", last, new Date(2026, 0, 14, 5, 59))).toBe(false);
    expect(isBackupDue("0 */6 * * *", last, new Date(2026, 0, 14, 6, 0))).toBe(true);
  });

  it("writes scheduled backups to the configured destination folder", async () => {
    const destination = join(tmpDir, "synced-folder");
    mkdirSync(destination, { recursive: true });
    settingsManager.write({
      backup: {
        local: { destination_path: destination },
        schedule: { enabled: true, cron: "0 3 * * *", retention_count: 2 },
      },
    } as never);

    const task = createScheduledBackupTask({ db, dataDir });
    expect(await task()).toBe("created");
    expect(readdirSync(destination).length).toBe(1);
    expect(existsSync(join(dataDir, "backups"))).toBe(false);
    // The fresh backup satisfies the schedule until the next 03:00.
    expect(await task()).toBe("not_due");
  });

  it("does nothing when the schedule is disabled", async () => {
    settingsManager.write({ backup: { schedule: { enabled: false } } } as never);
    const task = createScheduledBackupTask({ db, dataDir });
    expect(await task()).toBe("disabled");
  });
});

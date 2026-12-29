/**
 * Devices sharing one synced backup destination: each device prunes only its
 * own scheduled snapshots, the due-check ignores other devices, and the device
 * identity file never travels with a backup or gets replaced by a restore.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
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
  latestBackupCreatedAt,
} from "../../routes/backup.js";
import { createEncryptedBackupPackage, extractEncryptedBackupPackage } from "../../backup/package.js";
import { createScheduledBackupTask } from "../../backup/scheduled.js";
import {
  DEVICE_FILE,
  clearDeviceIdentityCache,
  deviceFolderSuffix,
  loadDeviceIdentity,
  setHostInfoForTests,
  validateDeviceName,
} from "../../backup/device.js";
import { BookmarkRepository } from "../../db/bookmark-repository.js";
import { releaseBackupLock } from "../../backup/lock.js";
import { runMigrations } from "../../db/migrations.js";
import { settingsManager } from "../../settings.js";
import { log } from "../../logger.js";

const EMPTY_S3 = {
  endpoint: "",
  bucket: "",
  access_key: "",
  secret_key: "",
  region: "us-east-1",
  prefix: "little-imp-backups/",
};

type ListEntry = {
  name: string;
  device_id: string | null;
  device_name: string | null;
  is_this_device: boolean;
};

function makeFileDb(dir: string): { db: Database; dbPath: string } {
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "littleimp.db");
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  runMigrations(db);
  return { db, dbPath };
}

const HOST_A = { fingerprint: "a".repeat(64), platform: "macOS" };
const HOST_B = { fingerprint: "b".repeat(64), platform: "macOS" };
const canTestPermissions = typeof process.getuid !== "function" || process.getuid() !== 0;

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

function deviceFileOf(dataDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dataDir, DEVICE_FILE), "utf8")) as Record<string, unknown>;
}

function manifestOf(snapshotPath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(snapshotPath, "manifest.json"), "utf8")) as Record<string, unknown>;
}

describe("backups shared between devices", () => {
  const originalConfigHome = process.env.XDG_CONFIG_HOME;
  let tmpDir: string;
  let sharedDir: string;
  let dataA: string;
  let dataB: string;
  let a: { db: Database; dbPath: string };
  let b: { db: Database; dbPath: string };

  beforeEach(() => {
    setHostInfoForTests(HOST_A);
    tmpDir = mkdtempSync(join(tmpdir(), "littleimp-backup-device-"));
    process.env.XDG_CONFIG_HOME = join(tmpDir, "config-home");
    settingsManager.invalidate();
    sharedDir = join(tmpDir, "shared-backups");
    dataA = join(tmpDir, "device-a");
    dataB = join(tmpDir, "device-b");
    a = makeFileDb(dataA);
    b = makeFileDb(dataB);
  });

  afterEach(() => {
    setHostInfoForTests(null);
    releaseBackupLock();
    for (const handle of [a, b]) {
      try { handle.db.close(); } catch { /* ignore */ }
    }
    rmSync(tmpDir, { recursive: true, force: true });
    if (originalConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalConfigHome;
    settingsManager.invalidate();
  });

  it("creates a private device file once and keeps the same ID", () => {
    const first = loadDeviceIdentity(dataA);
    const path = join(dataA, DEVICE_FILE);
    const saved = JSON.parse(readFileSync(path, "utf8")) as { id: string; name: string; created_at: string };
    expect(saved.id).toBe(first.id);
    expect(Number.isFinite(Date.parse(saved.created_at))).toBeTrue();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    // A non-identifying default label, stored in the file.
    expect(first.name).toBe(`macOS device ${first.id.slice(0, 6)}`);
    expect(saved.name).toBe(first.name);
    expect(first.persisted).toBeTrue();
    expect(loadDeviceIdentity(dataA).id).toBe(first.id);
    expect(loadDeviceIdentity(dataB).id).not.toBe(first.id);
  });

  it("moves an invalid device file aside before replacing it", () => {
    const dir = join(tmpDir, "corrupt");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, DEVICE_FILE), "{not json");
    const warn = spyOn(log, "warn");
    try {
      const identity = loadDeviceIdentity(dir);
      expect(warn.mock.calls.some((call) => String(call[0]).includes("invalid"))).toBeTrue();
      expect(deviceFileOf(dir).id).toBe(identity.id);
      expect(identity.persisted).toBeTrue();
      const aside = readdirSync(dir).filter((name) => name.startsWith(`${DEVICE_FILE}.corrupt-`));
      expect(aside).toHaveLength(1);
      expect(readFileSync(join(dir, aside[0]), "utf8")).toBe("{not json");
    } finally {
      warn.mockRestore();
    }
  });

  it("treats a valid JSON file without a valid ID as invalid", () => {
    const dir = join(tmpDir, "bad-id");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, DEVICE_FILE), JSON.stringify({ id: "not-a-uuid" }));
    const identity = loadDeviceIdentity(dir);
    expect(deviceFileOf(dir).id).toBe(identity.id);
    expect(readdirSync(dir).some((name) => name.startsWith(`${DEVICE_FILE}.corrupt-`))).toBeTrue();
  });

  it.skipIf(!canTestPermissions)("never overwrites a device file it cannot read", () => {
    const dir = join(tmpDir, "eacces");
    mkdirSync(dir, { recursive: true });
    const original = "11111111-2222-4333-8444-555555555555";
    const path = join(dir, DEVICE_FILE);
    writeFileSync(path, JSON.stringify({ id: original, host_fingerprint: HOST_A.fingerprint }));
    chmodSync(path, 0o000);
    const error = spyOn(log, "error");
    try {
      const temporary = loadDeviceIdentity(dir);
      expect(temporary.id).not.toBe(original);
      expect(temporary.persisted).toBeFalse();
      expect(error.mock.calls.some((call) => String(call[0]).includes("could not be read"))).toBeTrue();
      // The same temporary ID while the file stays unreadable.
      expect(loadDeviceIdentity(dir).id).toBe(temporary.id);
      chmodSync(path, 0o600);
      expect(JSON.parse(readFileSync(path, "utf8")).id).toBe(original);
      expect(readdirSync(dir)).toEqual([DEVICE_FILE]);
      // Once readable again, the real ID is picked up.
      expect(loadDeviceIdentity(dir)).toMatchObject({ id: original, persisted: true });
    } finally {
      error.mockRestore();
      chmodSync(path, 0o600);
    }
  });

  it("treats an evicted iCloud placeholder as unreadable instead of creating a new ID", () => {
    const dir = join(tmpDir, "icloud");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `.${DEVICE_FILE}.icloud`), "placeholder");
    const identity = loadDeviceIdentity(dir);
    expect(identity.persisted).toBeFalse();
    expect(existsSync(join(dir, DEVICE_FILE))).toBeFalse();
  });

  it.skipIf(!canTestPermissions)("skips retention while the device ID is temporary", async () => {
    settingsManager.write({
      backup: { schedule: { enabled: true, cron: "0 3 * * *", retention_count: 1 } },
    } as never);
    const backups = join(dataA, "backups");
    const idA = loadDeviceIdentity(dataA).id;
    for (let i = 0; i < 2; i++) {
      await createBackupSnapshot(a.db, backups, { dataDir: dataA, trigger: "scheduled" });
      await Bun.sleep(5);
    }
    chmodSync(join(dataA, DEVICE_FILE), 0o000);
    clearDeviceIdentityCache();
    try {
      const task = createScheduledBackupTask({ db: a.db, dataDir: dataA, now: () => new Date() });
      expect(await task()).toBe("created");
      // Two of this device's scheduled snapshots plus the new temporary-ID one survive.
      expect(readdirSync(backups)).toHaveLength(3);
      chmodSync(join(dataA, DEVICE_FILE), 0o600);
      expect(loadDeviceIdentity(dataA).id).toBe(idA);
    } finally {
      chmodSync(join(dataA, DEVICE_FILE), 0o600);
    }
  });

  it("issues a new ID when the data directory moves to another machine", () => {
    const original = loadDeviceIdentity(dataA);
    expect(deviceFileOf(dataA).host_fingerprint).toBe(HOST_A.fingerprint);

    setHostInfoForTests(HOST_B);
    const warn = spyOn(log, "warn");
    try {
      const moved = loadDeviceIdentity(dataA);
      expect(moved.id).not.toBe(original.id);
      expect(warn.mock.calls.some((call) => String(call[0]).includes("copied from another machine"))).toBeTrue();
      expect(deviceFileOf(dataA)).toMatchObject({
        id: moved.id,
        host_fingerprint: HOST_B.fingerprint,
        previous_ids: [original.id],
      });
    } finally {
      warn.mockRestore();
    }
    // Stable on that machine afterwards.
    clearDeviceIdentityCache();
    expect(loadDeviceIdentity(dataA).id).toBe(deviceFileOf(dataA).id as string);
  });

  it("stores only a hash of the machine identifier", () => {
    setHostInfoForTests(null);
    clearDeviceIdentityCache();
    loadDeviceIdentity(dataA);
    const fingerprint = deviceFileOf(dataA).host_fingerprint;
    if (fingerprint !== undefined) expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("adopts the current fingerprint for device files written before fingerprints", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    mkdirSync(dataA, { recursive: true });
    writeFileSync(join(dataA, DEVICE_FILE), JSON.stringify({ id, created_at: "2026-01-01T00:00:00.000Z" }));
    expect(loadDeviceIdentity(dataA).id).toBe(id);
    expect(deviceFileOf(dataA)).toMatchObject({ id, host_fingerprint: HOST_A.fingerprint });
  });

  it("keeps the ID in containers, where the host fingerprint is not checked", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    writeFileSync(join(dataA, DEVICE_FILE), JSON.stringify({ id, host_fingerprint: HOST_A.fingerprint }));
    setHostInfoForTests({ fingerprint: null, platform: "Docker" });
    expect(loadDeviceIdentity(dataA).id).toBe(id);
    expect(deviceFileOf(dataA).host_fingerprint).toBe(HOST_A.fingerprint);

    const fresh = loadDeviceIdentity(dataB);
    expect(fresh.name).toBe(`Docker device ${fresh.id.slice(0, 6)}`);
    expect(deviceFileOf(dataB).host_fingerprint).toBeUndefined();
  });

  it("validates device names", () => {
    expect(validateDeviceName("  Office laptop ")).toEqual({ name: "Office laptop" });
    expect(validateDeviceName("x".repeat(64))).toEqual({ name: "x".repeat(64) });
    expect(validateDeviceName("x".repeat(65))).toHaveProperty("error");
    expect(validateDeviceName("   ")).toHaveProperty("error");
    expect(validateDeviceName("bad\nname")).toHaveProperty("error");
    expect(validateDeviceName("bad\u0085name")).toHaveProperty("error");
    expect(validateDeviceName(42)).toHaveProperty("error");
  });

  it("GET and PUT /backup/device read and rename this device", async () => {
    const app = createBackupRoute({ db: a.db, dbPath: a.dbPath, dataDir: dataA, s3Config: EMPTY_S3 });
    const device = loadDeviceIdentity(dataA);

    const get = await app.request("/backup/device");
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ data: { id: device.id, name: device.name } });

    const put = (body: unknown) =>
      app.request("/backup/device", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    expect((await put({ name: "\t" })).status).toBe(422);
    expect((await put({ name: "x".repeat(65) })).status).toBe(422);
    expect((await put({ name: "a\u0007b" })).status).toBe(422);
    expect((await put("not json")).status).toBe(400);
    expect((await put([])).status).toBe(400);

    const renamed = await put({ name: "  Office laptop  " });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ data: { id: device.id, name: "Office laptop" } });
    expect(deviceFileOf(dataA)).toMatchObject({ id: device.id, name: "Office laptop" });

    // Manifests record the label, never the host name.
    const snapshot = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA });
    expect(manifestOf(snapshot.path).device_name).toBe("Office laptop");
    clearDeviceIdentityCache();
    expect(loadDeviceIdentity(dataA).name).toBe("Office laptop");
  });

  it("warns when a snapshot with this device's ID carries another name", async () => {
    const snapshot = await createBackupSnapshot(a.db, join(dataA, "backups"), { dataDir: dataA });
    const manifest = manifestOf(snapshot.path);
    manifest.device_name = "Someone else's Mac";
    writeFileSync(join(snapshot.path, "manifest.json"), JSON.stringify(manifest));

    const app = createBackupRoute({ db: a.db, dbPath: a.dbPath, dataDir: dataA, s3Config: EMPTY_S3 });
    const warn = spyOn(log, "warn");
    try {
      expect((await app.request("/backup/list")).status).toBe(200);
      expect(warn.mock.calls.some((call) => String(call[0]).includes("another machine may share"))).toBeTrue();
    } finally {
      warn.mockRestore();
    }
  });

  it("records the device in manifests and suffixes folder names", async () => {
    const deviceA = loadDeviceIdentity(dataA);
    const manual = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA });
    const scheduled = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA, trigger: "scheduled" });
    for (const snapshot of [manual, scheduled]) {
      expect(manifestOf(snapshot.path)).toMatchObject({ device_id: deviceA.id, device_name: deviceA.name });
      expect(snapshot.path.endsWith(`-${deviceFolderSuffix(deviceA.id)}`)).toBeTrue();
    }
  });

  it("two devices backing up at the same moment get distinct folders", async () => {
    const [fromA, fromB] = await Promise.all([
      createBackupSnapshot(a.db, sharedDir, { dataDir: dataA }),
      createBackupSnapshot(b.db, sharedDir, { dataDir: dataB }),
    ]);
    expect(fromA.path).not.toBe(fromB.path);
    expect(readdirSync(sharedDir).sort()).toHaveLength(2);
    expect(manifestOf(fromA.path).device_id).toBe(loadDeviceIdentity(dataA).id);
    expect(manifestOf(fromB.path).device_id).toBe(loadDeviceIdentity(dataB).id);
  });

  it("each device prunes only its own scheduled snapshots", async () => {
    const idA = loadDeviceIdentity(dataA).id;
    const idB = loadDeviceIdentity(dataB).id;
    const fromA: string[] = [];
    const fromB: string[] = [];
    for (let i = 0; i < 3; i++) {
      fromA.push((await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA, trigger: "scheduled" })).path);
      await Bun.sleep(5);
      fromB.push((await createBackupSnapshot(b.db, sharedDir, { dataDir: dataB, trigger: "scheduled" })).path);
      await Bun.sleep(5);
    }
    const manualB = await createBackupSnapshot(b.db, sharedDir, { dataDir: dataB });

    expect(applyRetentionPolicy(sharedDir, 1, { deviceId: idA })).toBe(2);
    expect(fromA.map(existsSync)).toEqual([false, false, true]);
    expect(fromB.map(existsSync)).toEqual([true, true, true]);

    expect(applyRetentionPolicy(sharedDir, 1, { deviceId: idB })).toBe(2);
    expect(fromB.map(existsSync)).toEqual([false, false, true]);
    expect(existsSync(fromA[2])).toBeTrue();
    expect(existsSync(manualB.path)).toBeTrue();
  });

  it("claims untagged scheduled snapshots in the default folder only", async () => {
    const idA = loadDeviceIdentity(dataA).id;
    const untag = async (dir: string) => {
      const snapshot = await createBackupSnapshot(a.db, dir, { dataDir: dataA, trigger: "scheduled" });
      const manifest = manifestOf(snapshot.path);
      delete manifest.device_id;
      delete manifest.device_name;
      writeFileSync(join(snapshot.path, "manifest.json"), JSON.stringify(manifest));
      await Bun.sleep(5);
      return snapshot.path;
    };

    // Default <dataDir>/backups: snapshots from before the upgrade count as this device's.
    const defaultDir = join(dataA, "backups");
    const legacy = [await untag(defaultDir), await untag(defaultDir), await untag(defaultDir)];
    settingsManager.write({
      backup: { schedule: { enabled: true, cron: "0 3 * * *", retention_count: 2 } },
    } as never);
    const now = new Date();
    const task = createScheduledBackupTask({ db: a.db, dataDir: dataA, now: () => now });
    // The fresh untagged snapshot counts for the due-check.
    expect(await task()).toBe("not_due");
    expect(latestBackupCreatedAt(defaultDir, { deviceId: idA })).toBeNull();
    expect(latestBackupCreatedAt(defaultDir, { deviceId: idA, claimUntagged: true })).not.toBeNull();
    // ...and for retention.
    expect(applyRetentionPolicy(defaultDir, 2, { deviceId: idA, claimUntagged: true })).toBe(1);
    expect(legacy.map(existsSync)).toEqual([false, true, true]);

    // A custom destination keeps them untouched.
    const custom = [await untag(sharedDir), await untag(sharedDir)];
    settingsManager.write({ backup: { local: { destination_path: sharedDir } } } as never);
    expect(await task()).toBe("created");
    expect(custom.every(existsSync)).toBeTrue();
  });

  it("dedups media against this device's newest snapshot, not another device's", async () => {
    const media = addMedia(a.db, dataA, "shot.png", "same-bytes");
    const first = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA });
    await Bun.sleep(5);
    // A newer snapshot from another device with the same file (separate copy).
    const otherPath = join(sharedDir, "2099-01-01T00-00-00-000Z-bbbbbbbb");
    cpSync(first.path, otherPath, { recursive: true });
    const otherManifest = manifestOf(otherPath);
    otherManifest.device_id = loadDeviceIdentity(dataB).id;
    otherManifest.created_at = "2099-01-01T00:00:00.000Z";
    writeFileSync(join(otherPath, "manifest.json"), JSON.stringify(otherManifest));

    const second = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA });
    expect(statSync(join(second.path, media)).ino).toBe(statSync(join(first.path, media)).ino);
    expect(statSync(join(second.path, media)).ino).not.toBe(statSync(join(otherPath, media)).ino);
  });

  it("never prunes snapshots without a device_id", async () => {
    const idA = loadDeviceIdentity(dataA).id;
    const legacy: string[] = [];
    for (let i = 0; i < 3; i++) {
      const snapshot = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA, trigger: "scheduled" });
      const manifest = manifestOf(snapshot.path);
      delete manifest.device_id;
      delete manifest.device_name;
      writeFileSync(join(snapshot.path, "manifest.json"), JSON.stringify(manifest));
      legacy.push(snapshot.path);
      await Bun.sleep(5);
    }

    expect(applyRetentionPolicy(sharedDir, 1, { deviceId: idA })).toBe(0);
    expect(legacy.every(existsSync)).toBeTrue();
  });

  it("the due-check ignores snapshots made by another device", async () => {
    settingsManager.write({
      backup: {
        local: { destination_path: sharedDir },
        schedule: { enabled: true, cron: "0 3 * * *", retention_count: 1 },
      },
    } as never);
    const idA = loadDeviceIdentity(dataA).id;

    // Device B has a fresh backup; device A has none of its own.
    await createBackupSnapshot(b.db, sharedDir, { dataDir: dataB, trigger: "scheduled" });
    expect(latestBackupCreatedAt(sharedDir, { deviceId: idA })).toBeNull();
    expect(latestBackupCreatedAt(sharedDir, { deviceId: loadDeviceIdentity(dataB).id })).not.toBeNull();

    const now = new Date();
    const taskA = createScheduledBackupTask({ db: a.db, dataDir: dataA, now: () => now });
    expect(await taskA()).toBe("created");
    expect(latestBackupCreatedAt(sharedDir, { deviceId: idA })).not.toBeNull();
    // A's own backup now counts; B's snapshot is still there.
    expect(await taskA()).toBe("not_due");
    expect(readdirSync(sharedDir)).toHaveLength(2);
  });

  it("GET /backup/list labels this device, other devices and older snapshots", async () => {
    // The route reads from <dataDir>/backups when dataDir is injected.
    sharedDir = join(dataA, "backups");
    const own = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA });
    const other = await createBackupSnapshot(b.db, sharedDir, { dataDir: dataB });
    const legacy = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA });
    const manifest = manifestOf(legacy.path);
    delete manifest.device_id;
    delete manifest.device_name;
    writeFileSync(join(legacy.path, "manifest.json"), JSON.stringify(manifest));
    // Folder names from before device suffixes still list and verify.
    const oldName = "2026-01-01T03-00-00-000Z";
    renameSync(legacy.path, join(sharedDir, oldName));

    const app = createBackupRoute({ db: a.db, dbPath: a.dbPath, dataDir: dataA, s3Config: EMPTY_S3 });

    const res = await app.request("/backup/list");
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: ListEntry[] };
    const byName = new Map(data.map((entry) => [entry.name, entry]));
    const deviceA = loadDeviceIdentity(dataA);
    const deviceB = loadDeviceIdentity(dataB);

    expect(byName.get(own.path.split("/").at(-1)!)).toMatchObject({
      device_id: deviceA.id,
      device_name: deviceA.name,
      is_this_device: true,
    });
    expect(byName.get(other.path.split("/").at(-1)!)).toMatchObject({
      device_id: deviceB.id,
      device_name: deviceB.name,
      is_this_device: false,
    });
    expect(byName.get(oldName)).toMatchObject({ device_id: null, device_name: null, is_this_device: false });

    const verify = await app.request("/backup/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: oldName }),
    });
    expect(verify.status).toBe(200);
  });

  it("keeps the device file out of snapshots and packages", async () => {
    loadDeviceIdentity(dataA);
    const snapshot = await createBackupSnapshot(a.db, sharedDir, { dataDir: dataA });
    const files = readdirSync(snapshot.path, { recursive: true }).map(String);
    expect(files.some((file) => file.endsWith(DEVICE_FILE))).toBeFalse();
    expect(readFileSync(join(snapshot.path, "checksums.sha256"), "utf8")).not.toContain(DEVICE_FILE);

    const pkg = join(tmpDir, "a.littleimp-backup.enc");
    await createEncryptedBackupPackage({ sourceDir: snapshot.path, outputPath: pkg, password: "pw" });
    const extracted = join(tmpDir, "extracted");
    mkdirSync(extracted);
    await extractEncryptedBackupPackage({ packagePath: pkg, outputDir: extracted, password: "pw" });
    const extractedFiles = readdirSync(extracted, { recursive: true }).map(String);
    expect(extractedFiles.some((file) => file.endsWith(DEVICE_FILE))).toBeFalse();
  });

  it("restoring another device's snapshot keeps this device's identity", async () => {
    loadDeviceIdentity(dataA);
    const deviceFileA = readFileSync(join(dataA, DEVICE_FILE), "utf8");
    const fromB = await createBackupSnapshot(b.db, join(dataA, "backups"), { dataDir: dataB });

    const app = createBackupRoute({ db: a.db, dbPath: a.dbPath, dataDir: dataA, s3Config: EMPTY_S3 });
    const res = await app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: fromB.path.split("/").at(-1) }),
    });
    expect(res.status).toBe(200);
    const { rollback_path } = (await res.json()) as { rollback_path: string };

    expect(readFileSync(join(dataA, DEVICE_FILE), "utf8")).toBe(deviceFileA);
    expect(readdirSync(rollback_path).includes(DEVICE_FILE)).toBeFalse();
  });
});

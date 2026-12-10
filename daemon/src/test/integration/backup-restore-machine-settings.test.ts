import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { createHash } from "crypto";
import { createBackupRoute } from "../../routes/backup.js";
import { runMigrations } from "../../db/migrations.js";
import { settingsManager } from "../../settings.js";

const EMPTY_S3_CONFIG = {
  endpoint: "",
  bucket: "",
  access_key: "",
  secret_key: "",
  region: "us-east-1",
  prefix: "little-imp-backups/",
};

describe("Restore keeps this device's backup setup", () => {
  const originalConfigHome = process.env.XDG_CONFIG_HOME;
  let tmpDir: string;
  let dataDir: string;
  let db: Database;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "littleimp-restore-machine-"));
    process.env.XDG_CONFIG_HOME = join(tmpDir, "config-home");
    settingsManager.invalidate();
    dataDir = join(tmpDir, "data");
    mkdirSync(dataDir, { recursive: true });
    dbPath = join(dataDir, "littleimp.db");
    db = new Database(dbPath, { create: true });
    db.exec("PRAGMA journal_mode = WAL");
    runMigrations(db);
  });

  afterEach(() => {
    try { db.close(); } catch { /* ignore */ }
    rmSync(tmpDir, { recursive: true, force: true });
    if (originalConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalConfigHome;
    settingsManager.invalidate();
  });

  /** Creates a backup, then rewrites its settings file (and checksum) with `backupSection`. */
  async function makeBackup(backupSection: Record<string, unknown>): Promise<string> {
    const app = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const res = await app.request("/backup", { method: "POST" });
    expect(res.status).toBe(201);
    const { path: backupPath } = (await res.json()) as { path: string };
    const settingsFile = join(backupPath, "data", "settings.json");
    const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
    settings.backup = backupSection;
    const contents = JSON.stringify(settings, null, 2);
    writeFileSync(settingsFile, contents);
    const checksumFile = join(backupPath, "checksums.sha256");
    const digest = createHash("sha256").update(contents).digest("hex");
    const lines = readFileSync(checksumFile, "utf8")
      .split("\n")
      .map((line) => (line.endsWith("  data/settings.json") ? `${digest}  data/settings.json` : line));
    writeFileSync(checksumFile, lines.join("\n"));
    return backupPath.split("/").at(-1)!;
  }

  async function restore(name: string): Promise<Response> {
    const app = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    return app.request("/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
  }

  it("an older backup without S3 or a schedule does not switch them off", async () => {
    const localDestination = join(tmpDir, "local-destination");
    mkdirSync(localDestination);
    const name = await makeBackup({
      local: { destination_path: "/Users/alice/Dropbox/bk" },
      schedule: { enabled: false, cron: "0 3 * * *", retention_count: 7 },
      s3: { endpoint: "", bucket: "", region: "us-east-1", prefix: "little-imp-backups/" },
    });

    settingsManager.write({
      backup: {
        local: { destination_path: localDestination },
        schedule: { enabled: true, cron: "15 2 * * *", retention_count: 9 },
        s3: {
          endpoint: "https://s3.mine.example",
          bucket: "my-bucket",
          access_key: "ak",
          secret_key: "sk",
          region: "eu-central-1",
          prefix: "mine/",
        },
      },
    });

    const res = await restore(name);
    expect(res.status).toBe(200);

    const after = settingsManager.read();
    expect(after.backup.local.destination_path).toBe(localDestination);
    expect(after.backup.schedule).toEqual({ enabled: true, cron: "15 2 * * *", retention_count: 9 });
    expect(after.backup.s3).toEqual({
      endpoint: "https://s3.mine.example",
      bucket: "my-bucket",
      access_key: "ak",
      secret_key: "sk",
      region: "eu-central-1",
      prefix: "mine/",
    });
  });

  it("takes the backup's setup on a device where it is unset, but not an unusable folder", async () => {
    const name = await makeBackup({
      local: { destination_path: join(tmpDir, "does-not-exist") },
      schedule: { enabled: true, cron: "30 4 * * *", retention_count: 12 },
      s3: { endpoint: "", bucket: "backup-bucket", region: "eu-west-1", prefix: "b/" },
    });

    const res = await restore(name);
    expect(res.status).toBe(200);

    const after = settingsManager.read();
    expect(after.backup.local.destination_path).toBe("");
    expect(after.backup.schedule).toEqual({ enabled: true, cron: "30 4 * * *", retention_count: 12 });
    expect(after.backup.s3.bucket).toBe("backup-bucket");
    expect(after.backup.s3.region).toBe("eu-west-1");
    expect(after.backup.s3.prefix).toBe("b/");
  });

  it("drops invalid settings sub-trees with a warning and restores the library anyway", async () => {
    const app = createBackupRoute({ db, dbPath, dataDir, s3Config: EMPTY_S3_CONFIG });
    const res = await app.request("/backup", { method: "POST" });
    const { path: backupPath } = (await res.json()) as { path: string };
    const settingsFile = join(backupPath, "data", "settings.json");
    const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as {
      ai: { provider: string };
      app: { theme: string };
    };
    settings.ai.provider = "not-a-provider";
    settings.app.theme = "dark";
    const contents = JSON.stringify(settings);
    writeFileSync(settingsFile, contents);
    const checksumFile = join(backupPath, "checksums.sha256");
    const digest = createHash("sha256").update(contents).digest("hex");
    writeFileSync(
      checksumFile,
      readFileSync(checksumFile, "utf8")
        .split("\n")
        .map((line) => (line.endsWith("  data/settings.json") ? `${digest}  data/settings.json` : line))
        .join("\n")
    );

    const restoreRes = await restore(backupPath.split("/").at(-1)!);
    expect(restoreRes.status).toBe(200);
    const json = (await restoreRes.json()) as { warnings?: string[] };
    expect(json.warnings?.join(" ")).toContain("ai.provider");
    settingsManager.invalidate();
    const after = settingsManager.read();
    expect(after.ai.provider).not.toBe("not-a-provider");
    expect(after.app.theme).toBe("dark");
  });
});

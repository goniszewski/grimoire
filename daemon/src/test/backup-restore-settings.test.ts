import { describe, it, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { planRestoredSettings } from "../backup/restore-settings.js";
import type { Settings } from "../settings.js";

const tmp = mkdtempSync(join(tmpdir(), "littleimp-restore-settings-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function current(backup: {
  destination_path?: string;
  schedule?: Partial<Settings["backup"]["schedule"]>;
  s3?: Partial<Settings["backup"]["s3"]>;
}): Settings {
  return {
    backup: {
      local: { destination_path: backup.destination_path ?? "" },
      schedule: { enabled: false, cron: "0 3 * * *", retention_count: 7, ...backup.schedule },
      s3: {
        endpoint: "",
        bucket: "",
        access_key: "",
        secret_key: "",
        region: "us-east-1",
        prefix: "little-imp-backups/",
        ...backup.s3,
      },
    },
  } as unknown as Settings;
}

function backupFile(backup: Record<string, unknown>): Record<string, unknown> {
  return { ai: { provider: "ollama" }, app: { theme: "dark" }, backup };
}

const NO_ENV = {};

describe("planRestoredSettings", () => {
  it("keeps this device's destination, schedule and S3 when they are set", () => {
    const plan = planRestoredSettings(
      backupFile({
        local: { destination_path: tmp },
        schedule: { enabled: true, cron: "30 4 * * *", retention_count: 12 },
        s3: { endpoint: "https://s3.backup.example", bucket: "backup-bucket", region: "eu-west-1", prefix: "b/" },
      }),
      current({ destination_path: "/srv/local-backups", schedule: { enabled: true }, s3: { bucket: "mine" } }),
      {},
      NO_ENV
    );
    expect(plan.error).toBeNull();
    expect(plan.patch).toEqual({ ai: { provider: "ollama" }, app: { theme: "dark" } });
    expect(plan.notes.length).toBe(3);
  });

  it("never lets empty strings or false from an older backup clear set values", () => {
    const plan = planRestoredSettings(
      backupFile({
        local: { destination_path: "" },
        schedule: { enabled: false, cron: "0 3 * * *", retention_count: 7 },
        s3: { endpoint: "", bucket: "", region: "us-east-1", prefix: "little-imp-backups/" },
      }),
      current({ destination_path: "/srv/local-backups", schedule: { enabled: true }, s3: { bucket: "mine" } }),
      { backup: { schedule: { enabled: true } } },
      NO_ENV
    );
    expect(plan.error).toBeNull();
    expect(plan.patch?.backup).toBeUndefined();
  });

  it("treats an explicitly saved schedule as set even when disabled", () => {
    const plan = planRestoredSettings(
      backupFile({ schedule: { enabled: true, cron: "30 4 * * *", retention_count: 12 } }),
      current({}),
      { backup: { schedule: { enabled: false } } },
      NO_ENV
    );
    expect(plan.patch?.backup).toBeUndefined();
  });

  it("treats schedule environment variables as set", () => {
    const plan = planRestoredSettings(
      backupFile({ schedule: { enabled: true, cron: "30 4 * * *", retention_count: 12 } }),
      current({}),
      {},
      { BACKUP_SCHEDULE_CRON: "0 5 * * *" }
    );
    expect(plan.patch?.backup).toBeUndefined();
  });

  it("takes the backup's values when unset here, skipping empty strings and false", () => {
    const plan = planRestoredSettings(
      backupFile({
        local: { destination_path: tmp },
        schedule: { enabled: true, cron: "30 4 * * *", retention_count: 12 },
        s3: { endpoint: "", bucket: "backup-bucket", region: "eu-west-1", prefix: "" },
      }),
      current({}),
      {},
      NO_ENV
    );
    expect(plan.error).toBeNull();
    expect(plan.patch?.backup).toEqual({
      local: { destination_path: tmp },
      schedule: { enabled: true, cron: "30 4 * * *", retention_count: 12 },
      s3: { bucket: "backup-bucket", region: "eu-west-1" },
    });
  });

  it("does not take a disabled schedule from the backup", () => {
    const plan = planRestoredSettings(
      backupFile({ schedule: { enabled: false, cron: "", retention_count: 3 } }),
      current({}),
      {},
      NO_ENV
    );
    expect(plan.patch?.backup).toEqual({ schedule: { retention_count: 3 } });
  });

  it("skips a destination folder that does not exist on this device", () => {
    const plan = planRestoredSettings(
      backupFile({ local: { destination_path: join(tmp, "missing", "Dropbox") } }),
      current({}),
      {},
      NO_ENV
    );
    expect(plan.error).toBeNull();
    expect(plan.patch?.backup).toBeUndefined();
    expect(plan.notes.join(" ")).toContain("destination folder");
  });

  it("skips invalid machine-local values instead of applying them unchecked", () => {
    const plan = planRestoredSettings(
      backupFile({
        local: { destination_path: "relative/path" },
        schedule: { enabled: true, cron: "not a cron", retention_count: 2 },
        s3: { endpoint: "not a url", bucket: "b" },
      }),
      current({}),
      {},
      NO_ENV
    );
    expect(plan.error).toBeNull();
    expect(plan.patch?.backup).toBeUndefined();
    expect(plan.notes.length).toBe(3);
  });

  it("drops only invalid portable sub-trees, with a warning for each", () => {
    const plan = planRestoredSettings(
      {
        ai: { provider: "not-a-provider", ollama: { base_url: "http://localhost:11434", model: "llama3" } },
        app: { theme: "neon", autostart: true },
      },
      current({}),
      {},
      NO_ENV
    );
    expect(plan.error).toBeNull();
    expect(plan.patch).toEqual({
      ai: { ollama: { base_url: "http://localhost:11434", model: "llama3" } },
      app: { autostart: true },
    });
    expect(plan.warnings).toHaveLength(2);
    expect(plan.warnings.join(" ")).toContain("ai.provider");
    expect(plan.warnings.join(" ")).toContain("app.theme");
  });

  it("drops a portable section that is not an object", () => {
    const plan = planRestoredSettings({ ai: "broken", app: { theme: "dark" } }, current({}), {}, NO_ENV);
    expect(plan.error).toBeNull();
    expect(plan.patch).toEqual({ app: { theme: "dark" } });
    expect(plan.warnings.join(" ")).toContain("`ai`");
  });

  it("rejects a settings file that is not an object", () => {
    expect(planRestoredSettings([1, 2], current({}), {}, NO_ENV).error).not.toBeNull();
  });
});

/**
 * Reading a v0.5 db.sqlite whose header says WAL but whose -wal/-shm files are
 * missing must not create sidecars next to the user's file.
 *
 * Whether an in-place read-only open creates them depends on the SQLite build:
 * the macOS system library refuses to open, Homebrew SQLite (which the daemon
 * loads for sqlite-vec) creates -wal/-shm. bun:sqlite can switch libraries only
 * once per process, so the outcome of an in-process test depended on which
 * test file opened a database first. Each library is exercised here in its own
 * subprocess so the result no longer depends on suite order.
 */
import { describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const READER_MODULE = resolve(import.meta.dir, "../migrate/legacy-migrate.ts");

const CUSTOM_SQLITE_CANDIDATES = [
  process.env.LITTLEIMP_SQLITE_LIBRARY,
  "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib",
  "/usr/local/opt/sqlite/lib/libsqlite3.dylib",
  "/usr/local/opt/sqlite3/lib/libsqlite3.dylib",
].filter((path): path is string => Boolean(path) && existsSync(path!));

const libraries: Array<string | null> = [null, ...CUSTOM_SQLITE_CANDIDATES.slice(0, 1)];

const SCRIPT = `
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, rmSync } from "fs";
const [lib, dbPath, readerModule] = process.argv.slice(2);
if (lib) Database.setCustomSQLite(lib);
const db = new Database(dbPath);
db.exec("PRAGMA journal_mode=WAL;");
db.exec("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);");
db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
db.close();
rmSync(dbPath + "-wal", { force: true });
rmSync(dbPath + "-shm", { force: true });
chmodSync(dbPath, 0o444);
const { inspectLegacyV05Source } = await import(readerModule);
let error = null;
try {
  inspectLegacyV05Source({ dbPath });
} catch (err) {
  // Not a v0.5 schema; only the file-system side effects matter here.
  error = err?.name ?? String(err);
}
chmodSync(dbPath, 0o644);
console.log(JSON.stringify({
  wal: existsSync(dbPath + "-wal"),
  shm: existsSync(dbPath + "-shm"),
  error,
}));
`;

describe("v0.5 reader with a WAL-mode db.sqlite missing its sidecars", () => {
  for (const lib of libraries) {
    it(`creates no -wal/-shm beside the source (${lib ?? "default SQLite"})`, () => {
      const dir = mkdtempSync(join(tmpdir(), "v05-wal-sidecars-"));
      try {
        const scriptPath = join(dir, "probe.ts");
        writeFileSync(scriptPath, SCRIPT);
        const dbPath = join(dir, "db.sqlite");
        const result = spawnSync(
          process.execPath,
          [scriptPath, lib ?? "", dbPath, READER_MODULE],
          { encoding: "utf8", env: { ...process.env, LOG_LEVEL: "error" } }
        );
        expect(result.status).toBe(0);
        const lastLine = result.stdout.trim().split("\n").at(-1) ?? "";
        const probe = JSON.parse(lastLine) as { wal: boolean; shm: boolean; error: string | null };
        expect(probe.wal).toBe(false);
        expect(probe.shm).toBe(false);
        // The snapshot opened; only the (missing) v0.5 schema may fail.
        expect(probe.error === null || probe.error === "LegacySourceError").toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 20_000);
  }
});

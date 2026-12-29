/**
 * A locked/busy v0.5 source is live: the reader must report it instead of
 * falling back to copying the main file and sidecars separately, which races
 * the writer and can produce a torn snapshot.
 */
import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { LegacySourceError, openLegacyV05Database } from "../migrate/legacy-reader.js";

describe("legacy reader — locked source", () => {
  it("refuses a database another connection holds an exclusive lock on", () => {
    const dir = mkdtempSync(join(tmpdir(), "v05-locked-"));
    const dbPath = join(dir, "db.sqlite");
    const writer = new Database(dbPath);
    try {
      writer.exec("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);");
      writer.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO t VALUES (2);");

      let caught: unknown;
      try {
        openLegacyV05Database({ dbPath });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(LegacySourceError);
      expect((caught as Error).message).toMatch(/locked|busy/i);
    } finally {
      try {
        writer.exec("ROLLBACK;");
      } catch {
        // already rolled back
      }
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

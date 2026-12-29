import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "fs";
import { join } from "path";
import { listMigrationFiles, runMigrations } from "../db/migrations.js";
import { BookmarkRepository } from "../db/bookmark-repository.js";
import { SearchRepository, replaceBookmarkFtsRow } from "../db/search-repository.js";
import { TagRepository } from "../db/tag-repository.js";
import {
  hasBookmarkFtsDrift,
  rebuildBookmarkFtsMapping,
  repairBookmarkFtsDrift,
} from "../db/fts-rowid-repair.js";
import { makeTestDb } from "./helpers/db.js";

const MIGRATIONS_DIR = join(import.meta.dir, "..", "db", "migrations");

/** A database migrated only up to (and including) `lastVersion`. */
function makeDbAt(lastVersion: string): Database {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    )
  `);
  for (const file of listMigrationFiles(MIGRATIONS_DIR)) {
    if (file.split("_")[0] > lastVersion) break;
    db.transaction(() => db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf-8")))();
  }
  return db;
}

function insertBookmark(db: Database, id: string, title: string, description: string | null = null): void {
  db.run(
    `INSERT INTO bookmarks (id, url, domain, title, description)
     VALUES (?, ?, 'example.com', ?, ?)`,
    [id, `https://example.com/${id}`, title, description]
  );
}

function ftsRow(db: Database, id: string) {
  return db
    .query<{ rowid: number; title: string; summary: string; tags: string; content: string }, [string]>(
      "SELECT rowid, title, summary, tags, content FROM bookmarks_fts WHERE bookmark_id = ?"
    )
    .all(id);
}

/** Every bookmark has exactly one FTS row, at the rowid its mapping names. */
function expectMappingConsistent(db: Database): void {
  const bookmarks = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM bookmarks").get()!.c;
  const fts = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM bookmarks_fts").get()!.c;
  const mapped = db
    .query<{ c: number }, []>(
      `SELECT COUNT(*) AS c
       FROM bookmarks b
       JOIN bookmark_fts_rowid m ON m.bookmark_id = b.id
       JOIN bookmarks_fts f ON f.rowid = m.fts_rowid AND f.bookmark_id = b.id`
    )
    .get()!.c;
  const mapRows = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM bookmark_fts_rowid").get()!.c;
  expect({ fts, mapped, mapRows }).toEqual({ fts: bookmarks, mapped: bookmarks, mapRows: bookmarks });
}

function plan(db: Database, sql: string): string {
  return db
    .query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${sql}`)
    .all()
    .map((row) => row.detail)
    .join(" | ");
}

describe("bookmarks_fts rowid mapping (0026)", () => {
  it("keeps one mapped FTS row per bookmark through every sync trigger", () => {
    const db = makeTestDb();
    const bookmarks = new BookmarkRepository(db);
    const tags = new TagRepository(db);

    const a = bookmarks.create("https://example.com/a", "Alpha page");
    const b = bookmarks.create("https://example.com/b", "Beta page");
    expectMappingConsistent(db);

    bookmarks.setTags(a.id, ["wombat", "numbat"]);
    bookmarks.setTags(b.id, ["wombat"]);
    expect(ftsRow(db, a.id)[0].tags.split(" ").sort()).toEqual(["numbat", "wombat"]);

    db.run("UPDATE bookmarks SET description = 'descword' WHERE id = ?", [a.id]);
    db.run("INSERT INTO bookmark_content (bookmark_id, summary, markdown) VALUES (?, 'sumword', 'bodyword')", [a.id]);
    expect(ftsRow(db, a.id)[0]).toMatchObject({ summary: "descword sumword", content: "bodyword" });
    db.run("UPDATE bookmark_content SET summary = NULL, markdown = 'otherbody' WHERE bookmark_id = ?", [a.id]);
    expect(ftsRow(db, a.id)[0]).toMatchObject({ summary: "descword", content: "otherbody" });
    db.run("DELETE FROM bookmark_content WHERE bookmark_id = ?", [a.id]);
    expect(ftsRow(db, a.id)[0]).toMatchObject({ summary: "", content: "" });

    bookmarks.update(a.id, { title: "Renamed alpha" });
    expect(ftsRow(db, a.id)[0].title).toBe("Renamed alpha");

    const wombat = db.query<{ id: string }, []>("SELECT id FROM tags WHERE name = 'wombat'").get()!;
    tags.rename(wombat.id, "quokka");
    expect(ftsRow(db, b.id)[0].tags).toBe("quokka");
    tags.delete(wombat.id);
    expect(ftsRow(db, a.id)[0].tags).toBe("numbat");
    expect(ftsRow(db, b.id)[0].tags).toBe("");

    db.run("DELETE FROM bookmarks WHERE id = ?", [b.id]);
    expect(ftsRow(db, b.id)).toEqual([]);
    expect(
      db.query("SELECT 1 FROM bookmark_fts_rowid WHERE bookmark_id = ?").get(b.id)
    ).toBeNull();
    expectMappingConsistent(db);
  });

  it("does not leave a stale FTS row behind INSERT OR REPLACE on bookmarks", () => {
    const db = makeTestDb();
    insertBookmark(db, "replaced", "First title");
    db.run(
      `INSERT OR REPLACE INTO bookmarks (id, url, domain, title)
       VALUES ('replaced', 'https://example.com/replaced', 'example.com', 'Second title')`
    );
    expect(ftsRow(db, "replaced").map((row) => row.title)).toEqual(["Second title"]);
    expectMappingConsistent(db);
  });

  it("replaceBookmarkFtsRow reuses the mapped rowid and skips deleted bookmarks", () => {
    const db = makeTestDb();
    insertBookmark(db, "kept", "Kept");
    const before = ftsRow(db, "kept")[0].rowid;
    expect(replaceBookmarkFtsRow(db, "kept", { title: "T", summary: "S", tags: "g", content: "C" })).toBe(true);
    expect(ftsRow(db, "kept")).toEqual([{ rowid: before, title: "T", summary: "S", tags: "g", content: "C" }]);

    expect(replaceBookmarkFtsRow(db, "missing", { title: "T", summary: "", tags: "", content: "" })).toBe(false);
    expect(ftsRow(db, "missing")).toEqual([]);
    expectMappingConsistent(db);
  });

  it("locates FTS rows by rowid instead of scanning the FTS table", () => {
    const db = makeTestDb();
    const triggers = db
      .query<{ name: string; sql: string }, []>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%bookmarks_fts%'"
      )
      .all();
    expect(triggers.map((t) => t.name).sort()).toEqual([
      "trg_bookmark_content_fts_delete",
      "trg_bookmark_content_fts_insert",
      "trg_bookmark_content_fts_update",
      "trg_bookmark_tags_fts_delete",
      "trg_bookmark_tags_fts_insert",
      "trg_bookmarks_fts_delete",
      "trg_bookmarks_fts_insert",
      "trg_bookmarks_fts_update",
    ]);
    for (const trigger of triggers) {
      // The only bookmark_id filters left are index seeks on the mapping table.
      const withoutMappingLookups = trigger.sql.replace(
        /FROM bookmark_fts_rowid WHERE bookmark_id = (NEW|OLD)\.\w+/g,
        ""
      );
      expect(withoutMappingLookups).not.toMatch(/WHERE\s+bookmark_id\s*=/);
    }

    // FTS5 reports a rowid equality lookup as "INDEX 0:=" and a full scan as "INDEX 0:".
    const lookup = "(SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = 'x')";
    const statements = [
      `DELETE FROM bookmarks_fts WHERE rowid = ${lookup}`,
      `UPDATE bookmarks_fts SET title = 'x' WHERE rowid = ${lookup}`,
      `UPDATE bookmarks_fts SET tags = (SELECT GROUP_CONCAT(name, ' ') FROM tags) WHERE rowid = ${lookup}`,
      `UPDATE bookmarks_fts SET tags = '' WHERE rowid IN (
         SELECT m.fts_rowid FROM bookmark_tags bt
         JOIN bookmark_fts_rowid m ON m.bookmark_id = bt.bookmark_id
         WHERE bt.tag_id = 'x')`,
    ];
    for (const sql of statements) {
      const detail = plan(db, sql);
      expect(detail).toContain("VIRTUAL TABLE INDEX 0:=");
      expect(detail).toContain("bookmark_fts_rowid");
    }
    expect(plan(db, "UPDATE bookmarks_fts SET title = 'x' WHERE bookmark_id = 'x'")).toMatch(
      /VIRTUAL TABLE INDEX 0:(?!=)/
    );
  });

  it("migrates existing FTS rows verbatim, drops orphans and duplicates, and fills gaps", async () => {
    const db = makeDbAt("0025");
    insertBookmark(db, "plain", "Plain wombat", "plaindesc");
    insertBookmark(db, "drifted", "Drifted title");
    insertBookmark(db, "duplicated", "Duplicated title");
    insertBookmark(db, "missing", "Missing numbat", "missingdesc");
    db.run("INSERT INTO tags (id, name) VALUES ('t1', 'quokka')");
    db.run("INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES ('plain', 't1'), ('missing', 't1')");
    db.run("INSERT INTO bookmark_content (bookmark_id, summary, markdown) VALUES ('plain', 'plainsum', 'plainbody')");
    db.run("INSERT INTO bookmark_content (bookmark_id, summary, markdown) VALUES ('missing', 'missingsum', 'missingbody')");
    // FTS text that no longer matches the source rows (e.g. migrate-indexed
    // description) must survive the migration unchanged.
    db.run("UPDATE bookmarks_fts SET summary = 'legacydrifttoken' WHERE bookmark_id = 'drifted'");
    db.run(
      `INSERT INTO bookmarks_fts (bookmark_id, title, summary, tags, content)
       VALUES ('duplicated', 'Duplicated title', 'newestcopy', '', '')`
    );
    db.run("DELETE FROM bookmarks_fts WHERE bookmark_id = 'missing'");
    db.run(
      `INSERT INTO bookmarks_fts (bookmark_id, title, summary, tags, content)
       VALUES ('ghost', 'Ghost', 'ghostword', '', '')`
    );
    const plainBefore = ftsRow(db, "plain");
    const driftedBefore = ftsRow(db, "drifted");
    const searchBefore = await new SearchRepository(db).search({ q: "wombat", mode: "keyword", limit: 10, offset: 0 });

    runMigrations(db);

    expect(db.query("SELECT 1 FROM schema_migrations WHERE version = '0026'").get()).not.toBeNull();
    expectMappingConsistent(db);
    expect(ftsRow(db, "plain")).toEqual(plainBefore);
    expect(ftsRow(db, "drifted")).toEqual(driftedBefore);
    // Several rows for one bookmark: none is trusted, the row is rebuilt from source.
    expect(ftsRow(db, "duplicated")).toEqual([
      expect.objectContaining({ title: "Duplicated title", summary: "", tags: "", content: "Duplicated title" }),
    ]);
    expect(ftsRow(db, "ghost")).toEqual([]);
    expect(ftsRow(db, "missing")[0]).toMatchObject({
      title: "Missing numbat",
      summary: "missingdesc missingsum",
      tags: "quokka",
      content: "missingbody",
    });
    const searchAfter = await new SearchRepository(db).search({ q: "wombat", mode: "keyword", limit: 10, offset: 0 });
    expect(searchAfter.items.map((item) => [item.id, item.snippet])).toEqual(
      searchBefore.items.map((item) => [item.id, item.snippet])
    );

    // Triggers created by the migration work against the backfilled mapping.
    db.run("DELETE FROM bookmark_tags WHERE bookmark_id = 'missing'");
    expect(ftsRow(db, "missing")[0].tags).toBe("");
    db.run("UPDATE bookmarks SET title = 'Drifted renamed' WHERE id = 'drifted'");
    expect(ftsRow(db, "drifted")[0]).toMatchObject({ title: "Drifted renamed", summary: "legacydrifttoken" });
    insertBookmark(db, "fresh", "Fresh page");
    db.run("DELETE FROM bookmarks WHERE id = 'duplicated'");
    expectMappingConsistent(db);
  });

  it("indexes untitled bookmarks under their url in triggers, like the rebuild", () => {
    const db = makeTestDb();
    db.run(
      `INSERT INTO bookmarks (id, url, domain, title) VALUES ('u', 'https://example.com/first', 'example.com', NULL)`
    );
    expect(ftsRow(db, "u")[0].title).toBe("https://example.com/first");

    // A url change re-indexes the title only while the title is NULL.
    db.run("UPDATE bookmarks SET url = 'https://example.com/moved' WHERE id = 'u'");
    expect(ftsRow(db, "u")[0].title).toBe("https://example.com/moved");
    db.run("UPDATE bookmarks SET title = 'Named' WHERE id = 'u'");
    expect(ftsRow(db, "u")[0].title).toBe("Named");
    db.run("UPDATE bookmarks SET url = 'https://example.com/again' WHERE id = 'u'");
    expect(ftsRow(db, "u")[0].title).toBe("Named");
    db.run("UPDATE bookmarks SET title = NULL WHERE id = 'u'");
    expect(ftsRow(db, "u")[0].title).toBe("https://example.com/again");

    // The startup drift repair builds the same title for the row.
    const viaTrigger = ftsRow(db, "u")[0].title;
    db.run("DELETE FROM bookmarks_fts");
    expect(repairBookmarkFtsDrift(db)).toBe(true);
    expect(ftsRow(db, "u")[0].title).toBe(viaTrigger);
    expect(hasBookmarkFtsDrift(db)).toBe(false);
    expectMappingConsistent(db);
  });

  it("rebuilds rows like the pipeline: JS-style trim and url fallback for title and content", () => {
    const db = makeDbAt("0025");
    insertBookmark(db, "ws", "Whitespace", "\tdesc\r\n");
    db.run("INSERT INTO bookmark_content (bookmark_id, summary, markdown) VALUES ('ws', ' desc\n', NULL)");
    insertBookmark(db, "untitled", "");
    db.run("UPDATE bookmarks SET title = NULL WHERE id = 'untitled'");
    insertBookmark(db, "combined", "Combined", "\ralpha ");
    db.run("INSERT INTO bookmark_content (bookmark_id, summary, markdown) VALUES ('combined', '\tbeta\n', 'body')");
    db.run("DELETE FROM bookmarks_fts");

    runMigrations(db);

    // trim(' desc\n') and trim('\tdesc\r\n') are both 'desc', so the summary is not doubled.
    expect(ftsRow(db, "ws")[0]).toMatchObject({ summary: "desc", content: "Whitespace" });
    // An untitled bookmark is indexed under its URL, as the pipeline does (existingTitle ?? url).
    expect(ftsRow(db, "untitled")[0]).toMatchObject({
      title: "https://example.com/untitled",
      content: "https://example.com/untitled",
    });
    expect(ftsRow(db, "combined")[0]).toMatchObject({ summary: "alpha beta", content: "body" });
    expectMappingConsistent(db);
  });

  describe("after a rollback to a release that writes FTS rows without the mapping", () => {
    /** The previous release's pipeline/legacy FTS write: DELETE by bookmark_id + INSERT without rowid. */
    function oldBinaryReindex(db: Database, id: string, content: string): void {
      const title = db.query<{ title: string }, [string]>("SELECT title FROM bookmarks WHERE id = ?").get(id)!.title;
      db.run("DELETE FROM bookmarks_fts WHERE bookmark_id = ?", [id]);
      db.run(
        "INSERT INTO bookmarks_fts (bookmark_id, title, summary, tags, content) VALUES (?, ?, '', '', ?)",
        [id, title, content]
      );
    }

    it("still inserts bookmarks when an unmapped FTS row sits above the mapping", () => {
      const db = makeTestDb();
      insertBookmark(db, "a", "Alpha");
      insertBookmark(db, "b", "Beta");
      oldBinaryReindex(db, "a", "aardvark body");
      expect(hasBookmarkFtsDrift(db)).toBe(true);

      // Without allocating above MAX(bookmarks_fts.rowid) these collide with the unmapped row.
      insertBookmark(db, "c", "Gamma");
      expect(ftsRow(db, "c")).toHaveLength(1);
      expect(replaceBookmarkFtsRow(db, "c", { title: "Gamma", summary: "", tags: "", content: "x" })).toBe(true);
      insertBookmark(db, "d", "Delta");
      expect(ftsRow(db, "d")).toHaveLength(1);
    });

    it("startup repair re-maps the re-indexed row and keeps it searchable", async () => {
      const db = makeTestDb();
      insertBookmark(db, "a", "Alpha");
      insertBookmark(db, "b", "Beta");
      oldBinaryReindex(db, "a", "aardvark body");
      insertBookmark(db, "c", "Gamma");

      expect(repairBookmarkFtsDrift(db)).toBe(true);
      expectMappingConsistent(db);
      expect(hasBookmarkFtsDrift(db)).toBe(false);
      expect(repairBookmarkFtsDrift(db)).toBe(false);

      const search = new SearchRepository(db);
      const found = await search.search({ q: "aardvark", mode: "keyword", limit: 10, offset: 0 });
      expect(found.items.map((item) => item.id)).toEqual(["a"]);
      // Triggers reach the re-mapped row again.
      db.run("UPDATE bookmarks SET title = 'Alpha renamed' WHERE id = 'a'");
      expect(ftsRow(db, "a")).toEqual([expect.objectContaining({ title: "Alpha renamed", content: "aardvark body" })]);
      insertBookmark(db, "e", "Epsilon");
      expectMappingConsistent(db);
    });

    it("detects each kind of drift", () => {
      const db = makeTestDb();
      insertBookmark(db, "a", "Alpha");
      insertBookmark(db, "b", "Beta");
      expect(hasBookmarkFtsDrift(db)).toBe(false);

      // Mapping row pointing at a missing FTS row, with equal counts.
      oldBinaryReindex(db, "a", "body");
      expect(hasBookmarkFtsDrift(db)).toBe(true);
      rebuildBookmarkFtsMapping(db);
      expect(hasBookmarkFtsDrift(db)).toBe(false);

      // Extra unmapped FTS row (duplicate for an existing bookmark).
      db.run("INSERT INTO bookmarks_fts (bookmark_id, title, summary, tags, content) VALUES ('b', 'Beta', '', '', '')");
      expect(hasBookmarkFtsDrift(db)).toBe(true);
      rebuildBookmarkFtsMapping(db);
      expect(ftsRow(db, "b")).toHaveLength(1);
      expect(hasBookmarkFtsDrift(db)).toBe(false);

      // Bookmark without a mapping or FTS row.
      db.run("DELETE FROM bookmarks_fts WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = 'b')");
      db.run("DELETE FROM bookmark_fts_rowid WHERE bookmark_id = 'b'");
      expect(hasBookmarkFtsDrift(db)).toBe(true);
      rebuildBookmarkFtsMapping(db);
      expectMappingConsistent(db);
    });

    it("repair gives the same result as the 0026 backfill", () => {
      const build = (): Database => {
        const db = makeDbAt("0025");
        insertBookmark(db, "one", "One", "onedesc");
        insertBookmark(db, "dup", "Dup", " dupdesc\n");
        insertBookmark(db, "none", "None");
        db.run("INSERT INTO tags (id, name) VALUES ('t1', 'quokka')");
        db.run("INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES ('dup', 't1')");
        db.run("INSERT INTO bookmark_content (bookmark_id, summary, markdown) VALUES ('dup', 'dupsum', 'dupbody')");
        db.run("UPDATE bookmarks_fts SET summary = 'keptverbatim' WHERE bookmark_id = 'one'");
        db.run("INSERT INTO bookmarks_fts (bookmark_id, title, summary, tags, content) VALUES ('dup', 'x', 'y', '', '')");
        db.run("DELETE FROM bookmarks_fts WHERE bookmark_id = 'none'");
        db.run("INSERT INTO bookmarks_fts (bookmark_id, title, summary, tags, content) VALUES ('ghost', 'g', '', '', '')");
        return db;
      };
      const snapshot = (db: Database) =>
        db.query("SELECT f.bookmark_id, f.title, f.summary, f.tags, f.content FROM bookmarks_fts f ORDER BY f.bookmark_id").all();

      const migrated = build();
      runMigrations(migrated);
      const repaired = build();
      runMigrations(repaired);
      // Re-create the pre-migration FTS state on the migrated schema, then repair.
      repaired.exec("DELETE FROM bookmarks_fts; DELETE FROM bookmark_fts_rowid;");
      const source = build();
      for (const row of source.query<Record<string, string>, []>("SELECT bookmark_id, title, summary, tags, content FROM bookmarks_fts ORDER BY rowid").all()) {
        repaired.run(
          "INSERT INTO bookmarks_fts (bookmark_id, title, summary, tags, content) VALUES (?, ?, ?, ?, ?)",
          [row.bookmark_id, row.title, row.summary, row.tags, row.content]
        );
      }
      expect(repairBookmarkFtsDrift(repaired)).toBe(true);

      expect(snapshot(repaired)).toEqual(snapshot(migrated));
      expect(snapshot(migrated)).toContainEqual(
        expect.objectContaining({ bookmark_id: "dup", summary: "dupdesc dupsum", tags: "quokka", content: "dupbody" })
      );
      expect(snapshot(migrated)).toContainEqual(expect.objectContaining({ bookmark_id: "one", summary: "keptverbatim" }));
      expectMappingConsistent(migrated);
      expectMappingConsistent(repaired);
    });
  });
});

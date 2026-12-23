import { describe, it, expect, beforeEach } from "bun:test";
import { Database } from "bun:sqlite";
import { recoverStrandedBookmarks } from "../../pipeline/recover-stranded.js";
import { JobQueue } from "../../queue.js";
import { makeTestDb } from "../helpers/db.js";

function insertBookmark(db: Database, status = "saved"): string {
  const id = crypto.randomUUID();
  db.run("INSERT INTO bookmarks (id, url, domain, status) VALUES (?, ?, ?, ?)", [
    id,
    `https://example.com/${id}`,
    "example.com",
    status,
  ]);
  return id;
}

function payloads(db: Database): Array<{ bookmarkId: string; preserveExistingContent?: boolean }> {
  return db
    .query<{ payload: string }, []>("SELECT payload FROM jobs WHERE status = 'pending'")
    .all()
    .map((row) => JSON.parse(row.payload));
}

describe("recoverStrandedBookmarks", () => {
  let db: Database;
  let queue: JobQueue;

  beforeEach(() => {
    db = makeTestDb();
    queue = new JobQueue(db);
  });

  it("enqueues a saved bookmark that never got a job", () => {
    const id = insertBookmark(db);
    expect(recoverStrandedBookmarks(db, queue)).toBe(1);
    expect(payloads(db)).toEqual([{ bookmarkId: id, url: `https://example.com/${id}` }] as never);
  });

  it.each(["pending", "running", "done", "failed"])("leaves a bookmark with a %s job alone", (status) => {
    const id = insertBookmark(db);
    const job = queue.enqueue("ingest", { bookmarkId: id, url: "https://example.com" });
    db.run("UPDATE jobs SET status = ? WHERE id = ?", [status, job.id]);

    expect(recoverStrandedBookmarks(db, queue)).toBe(0);
    expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(1);
  });

  it("ignores bookmarks that are past the saved stage", () => {
    insertBookmark(db, "indexed");
    expect(recoverStrandedBookmarks(db, queue)).toBe(0);
  });

  it("keeps the migrated content of a bookmark from v0.5", () => {
    const id = insertBookmark(db);
    db.run("INSERT INTO bookmark_provenance (bookmark_id, source) VALUES (?, 'legacy-v05')", [id]);

    expect(recoverStrandedBookmarks(db, queue)).toBe(1);
    expect(payloads(db)[0]?.preserveExistingContent).toBe(true);
  });
});

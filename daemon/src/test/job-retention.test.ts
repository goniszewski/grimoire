import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "bun:sqlite";
import { JOB_RETENTION_DELETE_SQL, pruneFinishedJobs } from "../db/job-retention.js";
import { BookmarkRepository } from "../db/bookmark-repository.js";
import { makeTestDb } from "./helpers/db.js";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const DAY = 24 * 60 * 60_000;
const daysAgo = (d: number, extraMs = 0): string =>
  new Date(NOW.getTime() - d * DAY + extraMs).toISOString();

let db: Database;
let seq = 0;

function addBookmark(id: string): void {
  db.run(
    `INSERT INTO bookmarks (id, url, title, domain) VALUES (?, ?, ?, ?)`,
    [id, `https://example.com/${id}`, id, "example.com"]
  );
}

function addJob(opts: {
  status: string;
  createdDaysAgo: number;
  finishedDaysAgo?: number | null;
  bookmarkId?: string;
  type?: string;
  extraMs?: number;
}): string {
  const id = `job-${++seq}`;
  const payload = opts.bookmarkId ? { bookmarkId: opts.bookmarkId, url: "https://x" } : {};
  const finished =
    opts.finishedDaysAgo === null
      ? null
      : daysAgo(opts.finishedDaysAgo ?? opts.createdDaysAgo, opts.extraMs ?? 0);
  db.run(
    `INSERT INTO jobs (id, type, status, payload, created_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      id,
      opts.type ?? "ingest",
      opts.status,
      JSON.stringify(payload),
      daysAgo(opts.createdDaysAgo, opts.extraMs ?? 0),
      finished,
    ]
  );
  return id;
}

const ids = (): string[] =>
  db.query<{ id: string }, []>("SELECT id FROM jobs ORDER BY id").all().map((r) => r.id).sort();

const prune = (batchSize = 1000) =>
  pruneFinishedJobs(db, { now: () => NOW, batchSize, yieldBetweenBatches: async () => {} });

describe("pruneFinishedJobs", () => {
  beforeEach(() => {
    db = makeTestDb();
    seq = 0;
  });
  afterEach(() => db.close());

  it("prunes old done/failed jobs but keeps the newest job per bookmark", async () => {
    addBookmark("b1");
    const old1 = addJob({ status: "done", createdDaysAgo: 90, bookmarkId: "b1" });
    const old2 = addJob({ status: "failed", createdDaysAgo: 60, bookmarkId: "b1" });
    const newest = addJob({ status: "failed", createdDaysAgo: 45, bookmarkId: "b1" });

    const result = await prune();

    expect(result.deleted).toBe(2);
    expect(ids()).toEqual([newest]);
    expect(ids()).not.toContain(old1);
    expect(ids()).not.toContain(old2);
    // Reader contract: status endpoint still sees the same latest job.
    expect(new BookmarkRepository(db).getPipelineStatus("b1")?.id).toBe(newest);
  });

  it("keeps jobs inside the retention window", async () => {
    addBookmark("b1");
    const a = addJob({ status: "done", createdDaysAgo: 20, bookmarkId: "b1" });
    const b = addJob({ status: "done", createdDaysAgo: 10, bookmarkId: "b1" });
    // Created long ago but finished recently: age counts from finished_at.
    const c = addJob({ status: "done", createdDaysAgo: 90, finishedDaysAgo: 5 });
    expect((await prune()).deleted).toBe(0);
    expect(ids()).toEqual([a, b, c].sort());
  });

  it("never deletes pending or running jobs", async () => {
    addBookmark("b1");
    const pending = addJob({ status: "pending", createdDaysAgo: 100, finishedDaysAgo: 99, bookmarkId: "b1" });
    const running = addJob({ status: "running", createdDaysAgo: 90, finishedDaysAgo: null, bookmarkId: "b1" });
    const orphanPending = addJob({ status: "pending", createdDaysAgo: 100 });
    addJob({ status: "done", createdDaysAgo: 80, bookmarkId: "b1" });
    const latest = addJob({ status: "done", createdDaysAgo: 70, bookmarkId: "b1" });

    await prune();
    expect(ids()).toEqual([pending, running, orphanPending, latest].sort());
  });

  it("an older done job is pruned when a newer pending job exists", async () => {
    addBookmark("b1");
    addJob({ status: "done", createdDaysAgo: 60, bookmarkId: "b1" });
    const pending = addJob({ status: "pending", createdDaysAgo: 1, finishedDaysAgo: null, bookmarkId: "b1" });
    await prune();
    expect(ids()).toEqual([pending]);
  });

  it("keeps the newest ingest/reprocess job even if a newer other-type job exists", async () => {
    addBookmark("b1");
    addJob({ status: "done", createdDaysAgo: 90, bookmarkId: "b1", type: "ingest" });
    const latestPipeline = addJob({ status: "failed", createdDaysAgo: 80, bookmarkId: "b1", type: "reprocess" });
    const latestAny = addJob({ status: "done", createdDaysAgo: 70, bookmarkId: "b1", type: "other" });
    await prune();
    expect(ids()).toEqual([latestPipeline, latestAny].sort());
  });

  it("keeps all jobs tied on the latest created_at", async () => {
    addBookmark("b1");
    addJob({ status: "done", createdDaysAgo: 90, bookmarkId: "b1" });
    const t1 = addJob({ status: "done", createdDaysAgo: 60, bookmarkId: "b1" });
    const t2 = addJob({ status: "failed", createdDaysAgo: 60, bookmarkId: "b1" });
    await prune();
    expect(ids()).toEqual([t1, t2].sort());
  });

  it("prunes old jobs without a bookmark and jobs of deleted bookmarks", async () => {
    addJob({ status: "done", createdDaysAgo: 90, type: "ping" });
    addJob({ status: "failed", createdDaysAgo: 90, bookmarkId: "gone" });
    const recent = addJob({ status: "done", createdDaysAgo: 3, type: "ping" });
    await prune();
    expect(ids()).toEqual([recent]);
  });

  it("processes the table in batches and keeps per-bookmark newest across batch boundaries", async () => {
    const keep: string[] = [];
    for (let b = 0; b < 25; b++) {
      addBookmark(`b${b}`);
      // Interleave bookmarks so the newest job of a bookmark lands in a later batch.
      for (let k = 0; k < 4; k++) {
        const id = addJob({
          status: k % 2 ? "failed" : "done",
          createdDaysAgo: 100 - k * 10,
          bookmarkId: `b${b}`,
        });
        if (k === 3) keep.push(id);
      }
    }
    const before = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM jobs").get()!.c;
    expect(before).toBe(100);

    let pauses = 0;
    const result = await pruneFinishedJobs(db, {
      now: () => NOW,
      batchSize: 7,
      yieldBetweenBatches: async () => { pauses++; },
    });
    expect(result.batches).toBe(Math.ceil(100 / 7));
    expect(pauses).toBe(result.batches - 1);
    expect(result.deleted).toBe(75);
    expect(ids()).toEqual(keep.sort());
  });

  it("gives the same result regardless of batch size", async () => {
    for (let b = 0; b < 10; b++) addBookmark(`b${b}`);
    // Newest job for each bookmark inserted first so it sits in an earlier batch.
    for (let b = 0; b < 10; b++) addJob({ status: "done", createdDaysAgo: 40, bookmarkId: `b${b}` });
    for (let b = 0; b < 10; b++) addJob({ status: "done", createdDaysAgo: 80, bookmarkId: `b${b}` });
    const expected = ids().slice();
    await pruneFinishedJobs(db, { now: () => NOW, batchSize: 3, yieldBetweenBatches: async () => {} });
    const kept = ids();
    expect(kept).toHaveLength(10);
    for (const id of kept) expect(expected).toContain(id);
    for (let b = 0; b < 10; b++) {
      const latest = new BookmarkRepository(db).getPipelineStatus(`b${b}`);
      expect(latest?.created_at).toBe(daysAgo(40));
    }
  });

  it("is a no-op on an empty table and is idempotent", async () => {
    expect(await prune()).toEqual({ deleted: 0, batches: 0, stopped: false });
    addBookmark("b1");
    addJob({ status: "done", createdDaysAgo: 90, bookmarkId: "b1" });
    addJob({ status: "done", createdDaysAgo: 80, bookmarkId: "b1" });
    expect((await prune()).deleted).toBe(1);
    expect((await prune()).deleted).toBe(0);
  });

  it("rejects a retention window under one day", async () => {
    await expect(pruneFinishedJobs(db, { retentionDays: 0 })).rejects.toThrow();
  });

  it("uses the bookmark index for the newer-job probe", () => {
    const plan = db
      .query<{ detail: string }, [number, number, string]>(`EXPLAIN QUERY PLAN ${JOB_RETENTION_DELETE_SQL}`)
      .all(0, 1, NOW.toISOString())
      .map((r) => r.detail)
      .join("\n");
    expect(plan).toContain("idx_jobs_bookmark_created");
    // Each batch is bounded by its rowid range, never a full-table scan.
    expect(plan).toMatch(/SEARCH j USING .*rowid>\? AND rowid<\?/);
  });

  it("stops between batches once the signal aborts and keeps what it deleted", async () => {
    for (let b = 0; b < 10; b++) {
      addBookmark(`b${b}`);
      addJob({ status: "done", createdDaysAgo: 80, bookmarkId: `b${b}` });
      addJob({ status: "done", createdDaysAgo: 40, bookmarkId: `b${b}` });
    }
    const controller = new AbortController();
    let pauses = 0;
    const result = await pruneFinishedJobs(db, {
      now: () => NOW,
      batchSize: 4,
      signal: controller.signal,
      yieldBetweenBatches: async () => {
        if (++pauses === 2) controller.abort();
      },
    });
    expect(result).toEqual({ deleted: expect.any(Number), batches: 2, stopped: true });
    expect(db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM jobs").get()!.c).toBe(20 - result.deleted);

    expect(await pruneFinishedJobs(db, { now: () => NOW, signal: controller.signal })).toEqual({
      deleted: 0,
      batches: 0,
      stopped: true,
    });
  });

  it("stops cleanly when a restore closes the database between batches", async () => {
    for (let b = 0; b < 10; b++) {
      addBookmark(`b${b}`);
      addJob({ status: "done", createdDaysAgo: 80, bookmarkId: `b${b}` });
    }
    const controller = new AbortController();
    // What the restore route does via onDatabaseClose -> scheduler.stop(): abort, then close.
    const restore = () => {
      controller.abort();
      db.close();
    };
    const result = await pruneFinishedJobs(db, {
      now: () => NOW,
      batchSize: 3,
      signal: controller.signal,
      yieldBetweenBatches: async () => restore(),
    });
    expect(result).toMatchObject({ batches: 1, stopped: true });
    db = makeTestDb(); // afterEach closes it
  });
});

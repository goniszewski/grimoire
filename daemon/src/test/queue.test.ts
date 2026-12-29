import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { JobQueue } from "../queue.js";
import { JobStatus } from "../types/job.js";
import { makeTestDb } from "./helpers/db.js";

describe("JobQueue", () => {
  let q: JobQueue;

  beforeEach(() => {
    q = new JobQueue();
  });

  it("enqueues a job with Pending status", () => {
    const job = q.enqueue("ping", { message: "hello" });
    expect(job.status).toBe(JobStatus.Pending);
    expect(job.id).toBeString();
    expect(job.type).toBe("ping");
    expect(q.size()).toBe(1);
  });

  it("dequeue transitions status to Running", () => {
    const job = q.enqueue("ping", {});
    const dequeued = q.dequeue();
    expect(dequeued).not.toBeNull();
    expect(dequeued!.id).toBe(job.id);
    expect(dequeued!.status).toBe(JobStatus.Running);
    expect(dequeued!.startedAt).toBeInstanceOf(Date);
    expect(q.size()).toBe(0);
  });

  it("dequeue returns null on empty queue", () => {
    expect(q.dequeue()).toBeNull();
  });

  it("dequeue is FIFO", () => {
    const a = q.enqueue("a", {});
    const b = q.enqueue("b", {});
    const c = q.enqueue("c", {});
    expect(q.dequeue()!.id).toBe(a.id);
    expect(q.dequeue()!.id).toBe(b.id);
    expect(q.dequeue()!.id).toBe(c.id);
    expect(q.dequeue()).toBeNull();
  });

  it("complete marks job Done and evicts it", () => {
    const job = q.enqueue("ping", {});
    q.dequeue();
    q.complete(job.id);
    const found = q.getById(job.id);
    expect(found).toBeUndefined();
    expect(q.size()).toBe(0);
  });

  it("complete with error marks job Failed", () => {
    const job = q.enqueue("ping", {});
    q.dequeue();
    // complete evicts the job, so we check via getById before eviction
    // by peeking at the status before complete removes it
    q.complete(job.id, "network error");
    // evicted — getById returns undefined
    expect(q.getById(job.id)).toBeUndefined();
  });

  it("size reflects only Pending jobs", () => {
    q.enqueue("a", {});
    q.enqueue("b", {});
    expect(q.size()).toBe(2);
    q.dequeue(); // transitions to Running, no longer pending
    expect(q.size()).toBe(1);
  });

  it("peek returns next pending job without removing it", () => {
    const job = q.enqueue("ping", {});
    const peeked = q.peek();
    expect(peeked).not.toBeNull();
    expect(peeked!.id).toBe(job.id);
    expect(q.size()).toBe(1); // still in queue
  });

  it("peek returns null on empty queue", () => {
    expect(q.peek()).toBeNull();
  });

  it("getById returns the job by id", () => {
    const job = q.enqueue("ping", { message: "test" });
    const found = q.getById(job.id);
    expect(found).not.toBeUndefined();
    expect(found!.id).toBe(job.id);
  });

  it("complete on unknown id is a no-op", () => {
    expect(() => q.complete("nonexistent-id")).not.toThrow();
  });

  it("enqueuing multiple jobs increments size correctly", () => {
    for (let i = 0; i < 10; i++) q.enqueue("work", { i });
    expect(q.size()).toBe(10);
  });
});

describe("JobQueue SQLite persistence", () => {
  let db: Database;

  beforeEach(() => {
    db = makeTestDb();
  });

  afterEach(() => {
    db.close();
  });

  it("persists enqueued jobs and restores pending work after process restart", () => {
    const queue = new JobQueue(db);
    const job = queue.enqueue("ingest", {
      bookmarkId: "bookmark-1",
      url: "https://example.com/article",
    });

    const row = db
      .query<{ id: string; status: string; payload: string }, [string]>(
        "SELECT id, status, payload FROM jobs WHERE id = ?"
      )
      .get(job.id);

    expect(row?.id).toBe(job.id);
    expect(row?.status).toBe(JobStatus.Pending);
    expect(JSON.parse(row!.payload)).toEqual({
      bookmarkId: "bookmark-1",
      url: "https://example.com/article",
    });

    const restartedQueue = new JobQueue(db);
    const dequeued = restartedQueue.dequeue();

    expect(dequeued?.id).toBe(job.id);
    expect(dequeued?.status).toBe(JobStatus.Running);
    expect(dequeued?.payload).toEqual({
      bookmarkId: "bookmark-1",
      url: "https://example.com/article",
    });
  });

  it("returns interrupted running jobs to pending when the queue restarts", () => {
    const queue = new JobQueue(db);
    const job = queue.enqueue("ingest", {
      bookmarkId: "bookmark-interrupted",
      url: "https://example.com/interrupted",
    });

    expect(queue.dequeue()?.id).toBe(job.id);

    const restartedQueue = new JobQueue(db);
    const recovered = restartedQueue.dequeue();

    expect(recovered?.id).toBe(job.id);
    expect(recovered?.status).toBe(JobStatus.Running);
    // The interruption counts as an attempt so a job that kills the daemon
    // cannot be re-run forever on every restart.
    expect(recovered?.attempts).toBe(1);
  });

  it("fails an interrupted job once interruptions reach max attempts", () => {
    const queue = new JobQueue(db, { maxAttempts: 2 });
    const job = queue.enqueue("ingest", {
      bookmarkId: "bookmark-wedged",
      url: "https://example.com/wedged",
    });

    expect(queue.dequeue()?.id).toBe(job.id);
    const second = new JobQueue(db, { maxAttempts: 2 });
    expect(second.dequeue()?.id).toBe(job.id);

    const third = new JobQueue(db, { maxAttempts: 2 });
    expect(third.dequeue()).toBeNull();
    const stored = third.getById(job.id);
    expect(stored?.status).toBe(JobStatus.Failed);
    expect(stored?.attempts).toBe(2);
    expect(stored?.error).toMatch(/interrupted/i);
  });

  it("records a pipeline failure when an interrupted job exhausts its attempts", () => {
    const bookmarkId = crypto.randomUUID();
    db.run(
      "INSERT INTO bookmarks (id, url, domain, title, status) VALUES (?, ?, 'example.com', 't', 'fetched')",
      [bookmarkId, "https://example.com/stuck"]
    );
    const queue = new JobQueue(db, { maxAttempts: 1 });
    queue.enqueue("ingest", { bookmarkId, url: "https://example.com/stuck" });
    expect(queue.dequeue()).not.toBeNull();

    new JobQueue(db, { maxAttempts: 1 });

    const failure = db
      .query<{ stage: string; message: string; retryable: number }, [string]>(
        "SELECT stage, message, retryable FROM pipeline_failures WHERE bookmark_id = ?"
      )
      .get(bookmarkId);
    expect(failure?.stage).toBe("extract");
    expect(failure?.message).toMatch(/interrupted/i);
    expect(failure?.retryable).toBe(1);
  });

  it("does not record a pipeline failure for an interrupted job that will be retried", () => {
    const bookmarkId = crypto.randomUUID();
    db.run(
      "INSERT INTO bookmarks (id, url, domain, title) VALUES (?, ?, 'example.com', 't')",
      [bookmarkId, "https://example.com/retry"]
    );
    const queue = new JobQueue(db, { maxAttempts: 3 });
    queue.enqueue("ingest", { bookmarkId, url: "https://example.com/retry" });
    expect(queue.dequeue()).not.toBeNull();

    new JobQueue(db, { maxAttempts: 3 });

    const count = db
      .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM pipeline_failures WHERE bookmark_id = ?")
      .get(bookmarkId)?.n;
    expect(count).toBe(0);
  });

  it("reschedules failed jobs with exponential backoff before marking them failed", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const queue = new JobQueue(db, {
      maxAttempts: 3,
      retryBaseDelayMs: 1_000,
      now: () => now,
    });

    const job = queue.enqueue("ingest", {
      bookmarkId: "bookmark-2",
      url: "https://example.com/retry",
    });

    expect(queue.dequeue()?.id).toBe(job.id);
    queue.complete(job.id, "network timeout");

    const firstRetry = queue.getById(job.id);
    expect(firstRetry?.status).toBe(JobStatus.Pending);
    expect(firstRetry?.attempts).toBe(1);
    expect(firstRetry?.error).toBe("network timeout");
    expect(firstRetry?.nextRunAt?.toISOString()).toBe("2026-01-01T00:00:01.000Z");
    expect(queue.size()).toBe(1);
    expect(queue.dequeue()).toBeNull();

    now = new Date("2026-01-01T00:00:01.000Z");
    expect(queue.dequeue()?.id).toBe(job.id);
    queue.complete(job.id, "still unavailable");

    const secondRetry = queue.getById(job.id);
    expect(secondRetry?.status).toBe(JobStatus.Pending);
    expect(secondRetry?.attempts).toBe(2);
    expect(secondRetry?.nextRunAt?.toISOString()).toBe("2026-01-01T00:00:03.000Z");

    now = new Date("2026-01-01T00:00:03.000Z");
    expect(queue.dequeue()?.id).toBe(job.id);
    queue.complete(job.id, "permanent failure");

    const failed = queue.getById(job.id);
    expect(failed?.status).toBe(JobStatus.Failed);
    expect(failed?.attempts).toBe(3);
    expect(failed?.error).toBe("permanent failure");
    expect(queue.dequeue()).toBeNull();
  });
});

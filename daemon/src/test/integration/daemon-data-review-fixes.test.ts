import { describe, it, expect, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "../../server.js";
import { JobQueue } from "../../queue.js";
import { makeTestDb } from "../helpers/db.js";
import { CategoryRepository } from "../../db/category-repository.js";
import { RevisitRepository } from "../../db/revisit-repository.js";
import { normalizeDateBound } from "../../db/bookmark-filters.js";
import { parseNetscapeBookmarks } from "../../import/netscape-parser.js";

type Json = Record<string, unknown>;

describe("full-review regressions (daemon data)", () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = makeTestDb();
    app = createApp({ db, queue: new JobQueue(db), startTime: new Date(), version: "0.0.0-test", staticDir: false });
  });

  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    return app.request(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  async function createBookmark(url: string): Promise<{ id: string; url: string }> {
    const res = await send("POST", "/bookmarks", { url });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { id: string; url: string } }).data;
  }

  // ── Category delete with a colliding child name ──────────────────────────
  it("DELETE /categories/:id renames a child whose name collides at the destination level", async () => {
    const repo = new CategoryRepository(db);
    const parent = repo.create("A");
    const child = repo.create("News", parent.id);
    const rootNews = repo.create("News");
    repo.create("News (2)");

    const res = await send("DELETE", `/categories/${parent.id}`);
    expect(res.status).toBe(204);

    expect(repo.findById(parent.id)).toBeNull();
    expect(repo.findById(rootNews.id)?.name).toBe("News");
    const moved = repo.findById(child.id);
    expect(moved?.parent_id).toBeNull();
    expect(moved?.name).toBe("News (3)");
  });

  it("CategoryRepository.delete keeps child names that do not collide", () => {
    const repo = new CategoryRepository(db);
    const top = repo.create("Top");
    const mid = repo.create("Mid", top.id);
    const leaf = repo.create("Leaf", mid.id);
    expect(repo.delete(mid.id)).toBe(true);
    const moved = repo.findById(leaf.id);
    expect(moved?.parent_id).toBe(top.id);
    expect(moved?.name).toBe("Leaf");
  });

  // ── Revisit undo ─────────────────────────────────────────────────────────
  it("Revisit undo of 'done' does not restore a bookmark trashed afterwards", async () => {
    const bm = await createBookmark("https://example.com/revisit-undo");
    db.run("UPDATE bookmarks SET read_later = 1 WHERE id = ?", [bm.id]);
    db.run("INSERT INTO revisit_bookmarks (bookmark_id) VALUES (?)", [bm.id]);
    const revisit = new RevisitRepository(db);
    revisit.start(5);
    expect(revisit.act(bm.id, "done")).not.toBeNull();

    expect((await send("DELETE", `/bookmarks/${bm.id}`)).status).toBe(204);
    expect(revisit.undo()).not.toBeNull();

    const row = db
      .query<{ is_trashed: number; read_later: number }, [string]>(
        "SELECT is_trashed, read_later FROM bookmarks WHERE id = ?"
      )
      .get(bm.id);
    expect(row?.is_trashed).toBe(1);
    expect(row?.read_later).toBe(1);
  });

  it("Revisit undo of 'skipped' keeps a read_at set afterwards, and undo of 'trashed' restores", async () => {
    const a = await createBookmark("https://example.com/revisit-a");
    const b = await createBookmark("https://example.com/revisit-b");
    for (const id of [a.id, b.id]) {
      db.run("UPDATE bookmarks SET read_later = 1 WHERE id = ?", [id]);
      db.run("INSERT INTO revisit_bookmarks (bookmark_id) VALUES (?)", [id]);
    }
    const revisit = new RevisitRepository(db);
    const state = revisit.start(5);
    const first = state.round!.current!.id;
    const second = first === a.id ? b.id : a.id;

    revisit.act(first, "skipped");
    db.run("UPDATE bookmarks SET read_at = '2026-01-01T00:00:00Z' WHERE id = ?", [first]);
    revisit.undo();
    expect(
      db.query<{ read_at: string | null }, [string]>("SELECT read_at FROM bookmarks WHERE id = ?").get(first)?.read_at
    ).toBe("2026-01-01T00:00:00Z");

    revisit.act(first, "skipped");
    revisit.act(second, "trashed");
    expect(
      db.query<{ is_trashed: number }, [string]>("SELECT is_trashed FROM bookmarks WHERE id = ?").get(second)?.is_trashed
    ).toBe(1);
    revisit.undo();
    expect(
      db.query<{ is_trashed: number }, [string]>("SELECT is_trashed FROM bookmarks WHERE id = ?").get(second)?.is_trashed
    ).toBe(0);
  });

  // ── Bookmark routes ──────────────────────────────────────────────────────
  it("PUT /bookmarks/:id with an unknown category_id returns 422", async () => {
    const bm = await createBookmark("https://example.com/unknown-category");
    const res = await send("PUT", `/bookmarks/${bm.id}`, { category_id: "nope" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as Json).detail).toBe("Category not found");
  });

  it("POST /bookmarks stores the trimmed URL and dedupes against it", async () => {
    const first = await createBookmark("https://example.com/a");
    const res = await send("POST", "/bookmarks", { url: "https://example.com/a \n" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { id: string } }).data.id).toBe(first.id);

    const spaced = await send("POST", "/bookmarks", { url: "  https://example.com/b  " });
    expect(spaced.status).toBe(201);
    expect(((await spaced.json()) as { data: { url: string } }).data.url).toBe("https://example.com/b");
  });

  it("POST /bookmarks accepts notes up to the documented 100000 characters", async () => {
    const res = await send("POST", "/bookmarks", { url: "https://example.com/long-notes", notes: "n".repeat(100_000) });
    expect(res.status).toBe(201);
  });

  it("PUT /bookmarks/:id accepts 100000 multi-byte characters of notes", async () => {
    const bm = await createBookmark("https://example.com/cjk-notes");
    const res = await send("PUT", `/bookmarks/${bm.id}`, { notes: "書".repeat(100_000) });
    expect(res.status).toBe(200);
  });

  it("PUT /bookmarks/:id drops empty and whitespace-only tag names and trims the rest", async () => {
    const bm = await createBookmark("https://example.com/blank-tags");
    const res = await send("PUT", `/bookmarks/${bm.id}`, { tags: ["", "  ", " Rag "] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { tags: string[] } }).data.tags).toEqual(["rag"]);
    const tags = (await (await send("GET", "/tags")).json()) as { data: Array<{ name: string }> };
    expect(tags.data.map((t) => t.name)).toEqual(["rag"]);
  });

  it("POST /tags and POST /bookmarks/:id/tags return 422 for a JSON null body", async () => {
    const bm = await createBookmark("https://example.com/null-tag-body");
    expect((await send("POST", "/tags", "null")).status).toBe(422);
    expect((await send("POST", `/bookmarks/${bm.id}/tags`, "null")).status).toBe(422);
  });

  // ── Date filters ─────────────────────────────────────────────────────────
  it("rejects invalid date_from/date_to and non-ISO forms with 422", async () => {
    for (const query of [
      "date_from=garbage",
      "date_to=garbage",
      "date_from=March%205%202026",
      "date_to=2026-02-30",
      "last_opened_from=2026-13-01",
    ]) {
      expect((await send("GET", `/bookmarks?${query}`)).status).toBe(422);
      expect((await send("GET", `/search?q=x&${query}`)).status).toBe(422);
    }
  });

  it("compares date-time filters with offsets as UTC instants", async () => {
    const bm = await createBookmark("https://example.com/opened");
    db.run(
      "UPDATE bookmarks SET last_opened_at = '2026-12-10T02:32:00Z', opened_count = 1, created_at = '2026-12-10T02:32:00Z' WHERE id = ?",
      [bm.id]
    );
    const ids = async (query: string): Promise<string[]> => {
      const res = await send("GET", `/bookmarks?${query}`);
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: Array<{ id: string }> }).data.map((row) => row.id);
    };
    // 22:32:57-05:00 is 03:32:57Z, an hour after the open.
    expect(await ids(`last_opened_to=${encodeURIComponent("2026-12-09T22:32:57-05:00")}`)).toEqual([bm.id]);
    expect(await ids(`last_opened_from=${encodeURIComponent("2026-12-09T22:32:57-05:00")}`)).toEqual([]);
    // Local-day boundaries for Europe/Warsaw (UTC+1) sent as instants.
    expect(
      await ids(
        `date_from=${encodeURIComponent("2026-12-09T23:00:00.000Z")}&date_to=${encodeURIComponent("2026-12-10T22:59:59.999Z")}`
      )
    ).toEqual([bm.id]);
    expect(await ids("date_from=2026-12-10&date_to=2026-12-10")).toEqual([bm.id]);
    expect(await ids("date_to=2026-12-09")).toEqual([]);
  });

  it("normalizeDateBound keeps date-only values and converts date-times to UTC seconds", () => {
    expect(normalizeDateBound("2026-01-15", "lower")).toBe("2026-01-15");
    expect(normalizeDateBound("2026-01-15", "upper")).toBe("2026-01-15T23:59:59Z");
    expect(normalizeDateBound("2026-01-15T00:00:00+01:00", "lower")).toBe("2026-01-14T23:00:00Z");
    expect(normalizeDateBound("2026-01-15T10:20:30.999Z", "upper")).toBe("2026-01-15T10:20:30Z");
    expect(normalizeDateBound("2026-01-15T10:20Z", "lower")).toBe("2026-01-15T10:20:00Z");
    // An offset-less date-time is ambiguous; the contract requires Z or an offset.
    expect(normalizeDateBound("2026-01-15T10:20", "lower")).toBeNull();
    expect(normalizeDateBound("2026-01-15T10:20:30", "upper")).toBeNull();
    expect(normalizeDateBound("2026-01-15T10:20:30+0530", "lower")).toBe("2026-01-15T04:50:30Z");
    expect(normalizeDateBound("2026-01-15 10:20", "lower")).toBeNull();
    expect(normalizeDateBound("2026-01-15T25:00Z", "lower")).toBeNull();
  });

  // ── Reprocess / jobs ─────────────────────────────────────────────────────
  it("reprocess failed_only uses the jobs bookmark index and skips bookmarks with active jobs", async () => {
    const failed = await createBookmark("https://example.com/failed");
    const busy = await createBookmark("https://example.com/busy");
    db.run("UPDATE jobs SET status = 'failed' WHERE json_extract(payload, '$.bookmarkId') = ?", [failed.id]);

    const plan = db
      .query<{ detail: string }, [string]>(
        "EXPLAIN QUERY PLAN SELECT * FROM jobs WHERE json_extract(payload, '$.bookmarkId') = ? ORDER BY created_at DESC LIMIT 1"
      )
      .all("x")
      .map((row) => row.detail)
      .join(" ");
    expect(plan).toContain("idx_jobs_bookmark_created");

    const failedRes = await send("POST", "/bookmarks/reprocess", { mode: "failed_only" });
    expect(failedRes.status).toBe(202);
    const failedBody = ((await failedRes.json()) as { data: { requested: number; enqueued: number } }).data;
    expect(failedBody).toMatchObject({ requested: 1, enqueued: 1 });

    const allRes = await send("POST", "/bookmarks/reprocess", { mode: "all" });
    const allBody = ((await allRes.json()) as { data: { requested: number; enqueued: number; skipped: number } }).data;
    // `busy` still has its pending ingest job; `failed` now has a pending reprocess job.
    expect(allBody).toMatchObject({ requested: 2, enqueued: 0, skipped: 2 });
    expect(busy.id).toBeTruthy();
  });

  it("FTS title sync only fires when the title changes", async () => {
    const bm = await createBookmark("https://example.com/fts-title");
    db.run("UPDATE bookmarks SET title = 'Fresh Title' WHERE id = ?", [bm.id]);
    db.run("UPDATE bookmarks_fts SET title = 'sentinel' WHERE bookmark_id = ?", [bm.id]);
    db.run("UPDATE bookmarks SET is_pinned = 1 WHERE id = ?", [bm.id]);
    const title = () =>
      db.query<{ title: string }, [string]>("SELECT title FROM bookmarks_fts WHERE bookmark_id = ?").get(bm.id)?.title;
    expect(title()).toBe("sentinel");
    db.run("UPDATE bookmarks SET title = 'Renamed' WHERE id = ?", [bm.id]);
    expect(title()).toBe("Renamed");
  });

  // ── Import parser ────────────────────────────────────────────────────────
  it("netscape parser does not let an unclosed anchor swallow the next one", () => {
    const html = `<DL><p><DT><A HREF="https://example.com/broken">broken
<DT><A HREF="https://example.com/ok">OK</A>
<DD>note text
</DL>`;
    const parsed = parseNetscapeBookmarks(html);
    expect(parsed.bookmarks.map((b) => b.url)).toEqual(["https://example.com/ok"]);
    expect(parsed.bookmarks[0].title).toBe("OK");
    expect(parsed.bookmarks[0].notes).toBe("note text");
  });

  it("netscape parser handles many unclosed anchors in linear time", () => {
    const html = "<A x>".repeat(40_000);
    const started = performance.now();
    parseNetscapeBookmarks(html);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

import { describe, it, expect, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "../../server.js";
import { JobQueue } from "../../queue.js";
import { makeTestDb } from "../helpers/db.js";
import { BookmarkRepository } from "../../db/bookmark-repository.js";

type Aggregates = {
  total: number;
  tags: Array<{ name: string; count: number }>;
  tags_total: number;
  tags_truncated: boolean;
  domains: Array<{ domain: string; count: number }>;
  domains_total: number;
  domains_truncated: boolean;
};

type TrashPage = {
  data: Array<{ id: string }>;
  pagination: { total: number; limit: number; offset: number; has_more: boolean };
};

/** Inserts `count` bookmarks on `count` distinct domains, bookmark i carrying tags tag-0..tag-i. */
function seedSkewed(db: Database, count: number): string[] {
  const ids: string[] = [];
  const tagIds: string[] = [];
  for (let i = 0; i < count; i += 1) {
    tagIds.push(db.query<{ id: string }, [string]>("INSERT INTO tags (name) VALUES (?) RETURNING id").get(`tag-${i}`)!.id);
  }
  for (let i = 0; i < count; i += 1) {
    const id = db
      .query<{ id: string }, [string, string]>("INSERT INTO bookmarks (url, domain) VALUES (?, ?) RETURNING id")
      .get(`https://d${i}.example.com/p`, `d${i}.example.com`)!.id;
    ids.push(id);
    for (let t = 0; t <= i; t += 1) {
      db.run("INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES (?, ?)", [id, tagIds[t]]);
    }
  }
  return ids;
}

describe("aggregate list caps", () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = makeTestDb();
    app = createApp({ db, queue: new JobQueue(), startTime: new Date(), version: "0.0.0-test" });
  });

  it("returns complete tag and domain lists by default, even when `limit` is forwarded", async () => {
    // 250 bookmarks: tag-k is on 250-k bookmarks, so tags sort strictly by count.
    seedSkewed(db, 250);

    for (const path of ["/bookmarks/aggregates", "/bookmarks/aggregates?limit=20&offset=40"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      const { data } = await res.json() as { data: Aggregates };

      expect(data.total).toBe(250);
      expect(data.tags).toHaveLength(250);
      expect(data.tags_total).toBe(250);
      expect(data.tags_truncated).toBe(false);
      expect(data.tags[0]).toEqual({ name: "tag-0", count: 250 });
      expect(data.tags[249]).toEqual({ name: "tag-249", count: 1 });
      expect(data.domains).toHaveLength(250);
      expect(data.domains_total).toBe(250);
      expect(data.domains_truncated).toBe(false);
      // Equal counts fall back to name order.
      expect(data.domains.slice(0, 3).map((d) => d.domain)).toEqual([
        "d0.example.com",
        "d1.example.com",
        "d10.example.com",
      ]);
    }
  });

  it("caps the lists at list_limit and reports totals and truncation", async () => {
    seedSkewed(db, 250);
    const { data } = await (await app.request("/bookmarks/aggregates?list_limit=200&limit=5")).json() as {
      data: Aggregates;
    };
    expect(data.tags).toHaveLength(200);
    expect(data.tags_total).toBe(250);
    expect(data.tags_truncated).toBe(true);
    expect(data.tags[199]).toEqual({ name: "tag-199", count: 51 });
    expect(data.domains).toHaveLength(200);
    expect(data.domains_total).toBe(250);
    expect(data.domains_truncated).toBe(true);
  });

  it("honours a small list_limit and reports untruncated lists", async () => {
    seedSkewed(db, 5);

    const capped = await (await app.request("/bookmarks/aggregates?list_limit=2")).json() as { data: Aggregates };
    expect(capped.data.tags.map((t) => t.name)).toEqual(["tag-0", "tag-1"]);
    expect(capped.data.tags_total).toBe(5);
    expect(capped.data.tags_truncated).toBe(true);
    expect(capped.data.domains).toHaveLength(2);
    expect(capped.data.domains_truncated).toBe(true);

    const full = await (await app.request("/bookmarks/aggregates?list_limit=100000")).json() as { data: Aggregates };
    expect(full.data.tags).toHaveLength(5);
    expect(full.data.tags_truncated).toBe(false);
    expect(full.data.domains_total).toBe(5);
    expect(full.data.domains_truncated).toBe(false);
  });

  it("keeps totals scoped to the filter context and zero on an empty library", async () => {
    seedSkewed(db, 5);
    const filtered = await (await app.request("/bookmarks/aggregates?tag=tag-3")).json() as { data: Aggregates };
    // tag-3 is on bookmarks 3 and 4, which carry tag-0..tag-4.
    expect(filtered.data.total).toBe(2);
    expect(filtered.data.tags_total).toBe(5);
    expect(filtered.data.domains_total).toBe(2);
    expect(filtered.data.tags.find((t) => t.name === "tag-4")).toEqual({ name: "tag-4", count: 1 });

    const empty = new BookmarkRepository(makeTestDb()).aggregates();
    expect(empty).toMatchObject({ tags: [], tags_total: 0, tags_truncated: false, domains: [], domains_total: 0 });
  });

  it("matches the uncapped COUNT-based tag counts", () => {
    seedSkewed(db, 30);
    const repo = new BookmarkRepository(db);
    db.run("UPDATE bookmarks SET is_archived = 1 WHERE domain = 'd29.example.com'");
    const expected = db
      .query<{ name: string; count: number }, []>(
        `SELECT t.name, COUNT(DISTINCT b.id) AS count FROM bookmarks b
         JOIN bookmark_tags bt ON bt.bookmark_id = b.id JOIN tags t ON t.id = bt.tag_id
         WHERE b.is_trashed = 0 AND b.is_archived = 0
         GROUP BY t.id ORDER BY count DESC, t.name ASC`
      )
      .all();
    expect(repo.aggregates({}).tags).toEqual(expected);
  });
});

describe("GET /trash totals", () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = makeTestDb();
    app = createApp({ db, queue: new JobQueue(), startTime: new Date(), version: "0.0.0-test" });
  });

  function trash(count: number): void {
    const insert = db.prepare(
      "INSERT INTO bookmarks (url, domain, is_trashed, trashed_at) VALUES (?, 'trash.example.com', 1, ?)"
    );
    db.transaction(() => {
      for (let i = 0; i < count; i += 1) {
        insert.run(`https://trash.example.com/${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
      }
    })();
  }

  it("reports the exact total beyond the 500-row page", async () => {
    trash(620);
    db.run("INSERT INTO bookmarks (url, domain) VALUES ('https://live.example.com', 'live.example.com')");

    const first = await (await app.request("/trash")).json() as TrashPage;
    expect(first.data).toHaveLength(500);
    expect(first.pagination).toEqual({ total: 620, limit: 500, offset: 0, has_more: true });

    const second = await (await app.request("/trash?offset=500")).json() as TrashPage;
    expect(second.data).toHaveLength(120);
    expect(second.pagination).toEqual({ total: 620, limit: 500, offset: 500, has_more: false });
    const seen = new Set([...first.data, ...second.data].map((b) => b.id));
    expect(seen.size).toBe(620);
  });

  it("clamps the page size to 500 and returns an empty page with total 0", async () => {
    const empty = await (await app.request("/trash?limit=9999")).json() as TrashPage;
    expect(empty).toEqual({ data: [], pagination: { total: 0, limit: 500, offset: 0, has_more: false } });

    trash(3);
    const small = await (await app.request("/trash?limit=2")).json() as TrashPage;
    expect(small.data).toHaveLength(2);
    expect(small.pagination).toEqual({ total: 3, limit: 2, offset: 0, has_more: true });
  });
});

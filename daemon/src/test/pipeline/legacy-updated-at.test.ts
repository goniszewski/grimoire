/**
 * A v0.5 migration carries each bookmark's original updated_at. The follow-up
 * preserve-content ingest must keep it, while normal bookmarks still get
 * updated_at bumped by the pipeline. Also covers the 0025 trigger WHEN clause.
 */

import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { runPipeline } from "../../pipeline/pipeline.js";
import * as runtimeSettings from "../../runtime-settings.js";
import * as bookmarkMedia from "../../media/bookmark-media.js";
import { ensureBookmarksUpdatedAtTrigger } from "../../db/bookmarks-updated-at-trigger.js";
import { makeTestDb } from "../helpers/db.js";
import { mockFetch } from "../helpers/fetch.js";

const LLM_CONFIG = { baseUrl: "https://llm.example.com/v1", apiKey: "k", model: "m" };
const OLD = "2019-03-04T05:06:07Z";

type Effective = ReturnType<typeof runtimeSettings.resolveRuntimeSettings>;

function settingsWith(llm: boolean): Effective {
  return {
    llmConfig: llm ? LLM_CONFIG : null,
    llmFallbackConfigs: [],
    embeddingConfig: null,
    runtime: { llm: { provider: "test" }, embeddings: { provider: "test" } },
  } as unknown as Effective;
}

function htmlResponse(html: string, url: string): Response {
  const res = new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  return new Proxy(res, {
    get(target, prop) {
      if (prop === "url") return url;
      const val = (target as unknown as Record<string | symbol, unknown>)[prop];
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}

function llmResponse(content: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const PAGE = `<html><head><title>Extracted Title</title></head>
  <body><article><p>raw body text of the page that is long enough to excerpt.</p></article></body></html>`;

function insertBookmark(db: Database, url: string, opts: { legacy: boolean }): string {
  const id = crypto.randomUUID();
  db.run(
    `INSERT INTO bookmarks (id, url, domain, title, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'saved', ?, ?)`,
    [id, url, new URL(url).hostname, url, OLD, OLD]
  );
  if (opts.legacy) {
    db.run("INSERT INTO bookmark_provenance (bookmark_id, source) VALUES (?, 'legacy-v05')", [id]);
  }
  return id;
}

function updatedAt(db: Database, id: string): string | undefined {
  return db
    .query<{ updated_at: string }, [string]>("SELECT updated_at FROM bookmarks WHERE id = ?")
    .get(id)?.updated_at;
}

describe("bookmarks updated_at trigger", () => {
  it("honors an explicit updated_at and bumps it otherwise (migration 0025)", () => {
    const db = makeTestDb();
    const id = insertBookmark(db, "https://example.com/t", { legacy: false });
    db.run("UPDATE bookmarks SET title = 'x', updated_at = ? WHERE id = ?", ["2020-01-01T00:00:00Z", id]);
    expect(updatedAt(db, id)).toBe("2020-01-01T00:00:00Z");
    db.run("UPDATE bookmarks SET title = 'y' WHERE id = ?", [id]);
    expect(updatedAt(db, id)).not.toBe("2020-01-01T00:00:00Z");
  });

  it("ensureBookmarksUpdatedAtTrigger recreates the same definition", () => {
    const db = makeTestDb();
    const fromMigration = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_bookmarks_updated_at'"
      )
      .get()?.sql;
    ensureBookmarksUpdatedAtTrigger(db);
    const fromHelper = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_bookmarks_updated_at'"
      )
      .get()?.sql;
    const normalize = (sql: string | undefined) => sql?.replace(/\s+/g, " ").replace("IF NOT EXISTS ", "").trim();
    expect(normalize(fromHelper)).toBe(normalize(fromMigration));
    expect(fromHelper).toContain("WHEN NEW.updated_at IS OLD.updated_at");
  });
});

describe("pipeline updated_at for legacy-migrated bookmarks", () => {
  let db: Database;
  let originalFetch: typeof globalThis.fetch;
  let mediaSpy: ReturnType<typeof spyOn>;
  let settingsSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    db = makeTestDb();
    originalFetch = globalThis.fetch;
    mediaSpy = spyOn(bookmarkMedia, "cacheBookmarkMedia").mockResolvedValue({
      favicon: null,
      screenshot: null,
      images: [],
    } as never);
    settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(settingsWith(true));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mediaSpy.mockRestore();
    settingsSpy.mockRestore();
  });

  function mockPage(url: string): void {
    globalThis.fetch = mockFetch(async (input) =>
      String(input).startsWith(LLM_CONFIG.baseUrl)
        ? llmResponse({ summary: "AI summary", tags: ["x"], category: "Article", confidence: 0.9 })
        : htmlResponse(PAGE, url)
    );
  }

  it("keeps the migrated updated_at through a preserve-content ingest", async () => {
    const url = "https://example.com/legacy";
    const id = insertBookmark(db, url, { legacy: true });
    mockPage(url);

    await runPipeline(db, { bookmarkId: id, url }, { preserveExistingContent: true });

    const row = db
      .query<{ status: string; title: string; category_id: string | null }, [string]>(
        "SELECT status, title, category_id FROM bookmarks WHERE id = ?"
      )
      .get(id);
    expect(row?.status).toBe("indexed");
    // The pipeline did write the row (title upgrade, LLM category)...
    expect(row?.title).toBe("Extracted Title");
    expect(row?.category_id).not.toBeNull();
    // ...but the migrated timestamp survives.
    expect(updatedAt(db, id)).toBe(OLD);
  });

  it("bumps updated_at for a normal bookmark even with preserveExistingContent", async () => {
    const url = "https://example.com/normal";
    const id = insertBookmark(db, url, { legacy: false });
    mockPage(url);

    await runPipeline(db, { bookmarkId: id, url }, { preserveExistingContent: true });

    expect(updatedAt(db, id)).not.toBe(OLD);
  });

  it("bumps updated_at for a legacy bookmark on a non-preserving run", async () => {
    const url = "https://example.com/legacy-replace";
    const id = insertBookmark(db, url, { legacy: true });
    mockPage(url);

    await runPipeline(db, { bookmarkId: id, url }, { replaceAiFields: true });

    expect(updatedAt(db, id)).not.toBe(OLD);
  });

  it("keeps a user edit made while the page was being fetched", async () => {
    const url = "https://example.com/legacy-edit-during-fetch";
    const id = insertBookmark(db, url, { legacy: true });
    const USER = "2030-01-02T03:04:05Z";
    globalThis.fetch = mockFetch(async (input) => {
      if (String(input).startsWith(LLM_CONFIG.baseUrl)) {
        return llmResponse({ summary: "AI summary", tags: ["x"], category: "Article", confidence: 0.9 });
      }
      db.run("UPDATE bookmarks SET is_pinned = 1, updated_at = ? WHERE id = ?", [USER, id]);
      return htmlResponse(PAGE, url);
    });

    await runPipeline(db, { bookmarkId: id, url }, { preserveExistingContent: true });

    // Preservation stopped at the first mismatch; later stages bump normally.
    const after = updatedAt(db, id);
    expect(after).not.toBe(OLD);
    expect(after).not.toBe(USER);
  });

  it("keeps a user edit made while enrichment awaited the LLM", async () => {
    const url = "https://example.com/legacy-edit-during-llm";
    const id = insertBookmark(db, url, { legacy: true });
    globalThis.fetch = mockFetch(async (input) => {
      if (String(input).startsWith(LLM_CONFIG.baseUrl)) {
        db.run("UPDATE bookmarks SET notes = 'user note' WHERE id = ?", [id]);
        return llmResponse({ summary: "AI summary", tags: ["x"], category: "Article", confidence: 0.9 });
      }
      return htmlResponse(PAGE, url);
    });

    await runPipeline(db, { bookmarkId: id, url }, { preserveExistingContent: true });

    expect(updatedAt(db, id)).not.toBe(OLD);
  });
});

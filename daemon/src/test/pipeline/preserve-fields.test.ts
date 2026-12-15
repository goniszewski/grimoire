/**
 * Regression tests: the pipeline must not destroy user- or AI-supplied fields
 * on ingest, retry, or reprocess (category, summary, description, FTS title,
 * stale embed failures).
 */

import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { runEmbeddingRefresh, runPipeline } from "../../pipeline/pipeline.js";
import * as extractor from "../../pipeline/extractor.js";
import * as runtimeSettings from "../../runtime-settings.js";
import * as bookmarkMedia from "../../media/bookmark-media.js";
import { CategoryRepository } from "../../db/category-repository.js";
import { recordPipelineFailure } from "../../pipeline/failures.js";
import { makeTestDb } from "../helpers/db.js";
import { mockFetch } from "../helpers/fetch.js";

const LLM_CONFIG = {
  baseUrl: "https://llm.example.com/v1",
  apiKey: "test-key",
  model: "test-model",
};
const EMBEDDING_CONFIG = {
  baseUrl: "https://embed.example.com/v1",
  apiKey: "test-key",
  model: "test-embed",
  dimensions: 3,
};

type Effective = ReturnType<typeof runtimeSettings.resolveRuntimeSettings>;

function settingsWith(opts: { llm?: boolean; embeddings?: boolean }): Effective {
  return {
    llmConfig: opts.llm ? LLM_CONFIG : null,
    llmFallbackConfigs: [],
    embeddingConfig: opts.embeddings ? EMBEDDING_CONFIG : null,
    runtime: { llm: { provider: "test" }, embeddings: { provider: "test" } },
  } as unknown as Effective;
}

function withUrl(res: Response, url: string): Response {
  return new Proxy(res, {
    get(target, prop) {
      if (prop === "url") return url;
      const val = (target as unknown as Record<string | symbol, unknown>)[prop];
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}

function htmlResponse(html: string, url: string): Response {
  return withUrl(
    new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
    url
  );
}

function llmResponse(content: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const PAGE = `<html><head><title>Extracted Title</title></head>
  <body><article><p>raw body text of the page that is long enough to excerpt.</p></article></body></html>`;

function insertBookmark(db: Database, url: string, title: string): string {
  const id = crypto.randomUUID();
  db.run(
    `INSERT INTO bookmarks (id, url, domain, title, status) VALUES (?, ?, ?, ?, 'saved')`,
    [id, url, new URL(url).hostname, title]
  );
  return id;
}

describe("pipeline field preservation", () => {
  let db: Database;
  let originalFetch: typeof globalThis.fetch;
  let mediaSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    db = makeTestDb();
    originalFetch = globalThis.fetch;
    mediaSpy = spyOn(bookmarkMedia, "cacheBookmarkMedia").mockResolvedValue({
      favicon: null,
      screenshot: null,
      images: [],
    } as never);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mediaSpy.mockRestore();
  });

  it("first ingest keeps a category assigned by import/capture", async () => {
    const url = "https://example.com/filed";
    const id = insertBookmark(db, url, url);
    const folder = new CategoryRepository(db).create("My Folder");
    db.run("UPDATE bookmarks SET category_id = ? WHERE id = ?", [folder.id, id]);

    const settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(
      settingsWith({ llm: true })
    );
    globalThis.fetch = mockFetch(async (input) =>
      String(input).startsWith(LLM_CONFIG.baseUrl)
        ? llmResponse({ summary: "AI summary", tags: ["x"], category: "Article", confidence: 0.9 })
        : htmlResponse(PAGE, url)
    );
    try {
      await runPipeline(db, { bookmarkId: id, url });
    } finally {
      settingsSpy.mockRestore();
    }

    const row = db
      .query<{ category_id: string | null }, [string]>("SELECT category_id FROM bookmarks WHERE id = ?")
      .get(id);
    expect(row?.category_id).toBe(folder.id);
  });

  it("first ingest still fills a missing category from the LLM", async () => {
    const url = "https://example.com/unfiled";
    const id = insertBookmark(db, url, url);
    const settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(
      settingsWith({ llm: true })
    );
    globalThis.fetch = mockFetch(async (input) =>
      String(input).startsWith(LLM_CONFIG.baseUrl)
        ? llmResponse({ summary: "AI summary", tags: [], category: "Article", confidence: 0.9 })
        : htmlResponse(PAGE, url)
    );
    try {
      await runPipeline(db, { bookmarkId: id, url });
    } finally {
      settingsSpy.mockRestore();
    }
    const row = db
      .query<{ name: string | null }, [string]>(
        "SELECT c.name AS name FROM bookmarks b JOIN categories c ON c.id = b.category_id WHERE b.id = ?"
      )
      .get(id);
    expect(row?.name).toBe("Article");
  });

  it("retry without replace_ai_fields keeps summary and description when the LLM is off", async () => {
    const url = "https://example.com/retry";
    const id = insertBookmark(db, url, "Manual Title");
    db.run("UPDATE bookmarks SET description = 'AI description' WHERE id = ?", [id]);
    db.run(
      "INSERT INTO bookmark_content (bookmark_id, markdown, summary) VALUES (?, 'old markdown', 'AI summary')",
      [id]
    );
    const settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(
      settingsWith({})
    );
    globalThis.fetch = mockFetch(async () => htmlResponse(PAGE, url));
    try {
      await runPipeline(db, { bookmarkId: id, url }, { replaceAiFields: false });
    } finally {
      settingsSpy.mockRestore();
    }

    const bm = db
      .query<{ description: string | null }, [string]>("SELECT description FROM bookmarks WHERE id = ?")
      .get(id);
    const content = db
      .query<{ summary: string | null; markdown: string | null }, [string]>(
        "SELECT summary, markdown FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(id);
    expect(bm?.description).toBe("AI description");
    expect(content?.summary).toBe("AI summary");
    // Fresh markdown is still stored.
    expect(content?.markdown).toContain("raw body text");
  });

  it("reprocess with replace_ai_fields drops the old summary", async () => {
    const url = "https://example.com/replace";
    const id = insertBookmark(db, url, "Manual Title");
    db.run(
      "INSERT INTO bookmark_content (bookmark_id, markdown, summary) VALUES (?, 'old markdown', 'stale AI summary')",
      [id]
    );
    const settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(
      settingsWith({})
    );
    globalThis.fetch = mockFetch(async () => htmlResponse(PAGE, url));
    try {
      await runPipeline(db, { bookmarkId: id, url }, { replaceAiFields: true });
    } finally {
      settingsSpy.mockRestore();
    }
    const content = db
      .query<{ summary: string | null }, [string]>(
        "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(id);
    expect(content?.summary).toBeNull();
  });

  it("extraction failure never replaces stored markdown or summary", async () => {
    const url = "https://example.com/extract-fails";
    const id = insertBookmark(db, url, "Title");
    db.run(
      "INSERT INTO bookmark_content (bookmark_id, markdown, summary) VALUES (?, 'good markdown', 'good summary')",
      [id]
    );
    const extractSpy = spyOn(extractor, "extractContent").mockImplementation(async () => {
      throw new Error("injected extract failure");
    });
    globalThis.fetch = mockFetch(async () => htmlResponse("<html><body>x</body></html>", url));
    try {
      await runPipeline(db, { bookmarkId: id, url }, { replaceAiFields: false });
    } finally {
      extractSpy.mockRestore();
    }
    const content = db
      .query<{ summary: string | null; markdown: string | null }, [string]>(
        "SELECT summary, markdown FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(id);
    expect(content?.markdown).toBe("good markdown");
    expect(content?.summary).toBe("good summary");
  });

  it("index stage keeps a title renamed while the job was running", async () => {
    const url = "https://example.com/rename-race";
    const id = insertBookmark(db, url, "Original");
    mediaSpy.mockImplementation((async () => {
      // Simulates a PUT /bookmarks/:id landing during the long awaits.
      db.run("UPDATE bookmarks SET title = 'Renamed By User' WHERE id = ?", [id]);
      return { favicon: null, screenshot: null, images: [] };
    }) as never);
    const settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(
      settingsWith({})
    );
    globalThis.fetch = mockFetch(async () => htmlResponse(PAGE, url));
    try {
      await runPipeline(db, { bookmarkId: id, url });
    } finally {
      settingsSpy.mockRestore();
    }
    const fts = db
      .query<{ title: string }, [string]>("SELECT title FROM bookmarks_fts WHERE bookmark_id = ?")
      .get(id);
    expect(fts?.title).toBe("Renamed By User");
  });

  it("a successful embedding refresh clears a stale embed failure", async () => {
    const url = "https://example.com/reembed";
    const id = insertBookmark(db, url, "Embed Me");
    recordPipelineFailure(db, { bookmarkId: id, stage: "embed", message: "bad key" });
    const settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(
      settingsWith({ embeddings: true })
    );
    globalThis.fetch = mockFetch(async () =>
      new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    try {
      await runEmbeddingRefresh(db, { bookmarkId: id });
    } finally {
      settingsSpy.mockRestore();
    }
    const failure = db
      .query<{ c: number }, [string]>("SELECT COUNT(*) AS c FROM pipeline_failures WHERE bookmark_id = ?")
      .get(id);
    expect(failure?.c).toBe(0);
  });

  it("a successful embedding refresh keeps a non-embed failure", async () => {
    const url = "https://example.com/reembed-fetch-failure";
    const id = insertBookmark(db, url, "Embed Me");
    recordPipelineFailure(db, { bookmarkId: id, stage: "fetch", message: "HTTP 500" });
    const settingsSpy = spyOn(runtimeSettings, "resolveRuntimeSettings").mockReturnValue(
      settingsWith({ embeddings: true })
    );
    globalThis.fetch = mockFetch(async () =>
      new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    try {
      await runEmbeddingRefresh(db, { bookmarkId: id });
    } finally {
      settingsSpy.mockRestore();
    }
    const failure = db
      .query<{ stage: string }, [string]>("SELECT stage FROM pipeline_failures WHERE bookmark_id = ?")
      .get(id);
    expect(failure?.stage).toBe("fetch");
  });
});

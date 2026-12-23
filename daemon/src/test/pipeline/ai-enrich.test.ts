/**
 * Unit tests for the AI enrichment stage (ai/enrichment.ts).
 *
 * The LLM HTTP call is mocked via globalThis.fetch — no real network traffic.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { enrichBookmark, EnrichmentPersistError } from "../../ai/enrichment.js";
import { runWithLlmFallback } from "../../ai/fallback.js";
import type { ProviderLlmConfig } from "../../ai/llm-provider.js";
import { makeTestDb } from "../helpers/db.js";
import { mockFetch } from "../helpers/fetch.js";

// ─── Helpers ─────────────────────────────────────────────────────────────────

const LLM_CONFIG = {
  baseUrl: "https://api.example.com/v1",
  apiKey: "test-key",
  model: "test-model",
};

function makeLlmResponse(body: string): Response {
  const payload = JSON.stringify({
    choices: [{ message: { content: body } }],
  });
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function insertBookmark(db: Database): string {
  const id = crypto.randomUUID();
  db.run(
    `INSERT INTO bookmarks (id, url, domain, status) VALUES (?, ?, ?, 'extracted')`,
    [id, "https://example.com", "example.com"]
  );
  return id;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("enrichBookmark", () => {
  let db: Database;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    db = makeTestDb();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // ── Happy path ──────────────────────────────────────────────────────────

  it("parses valid LLM JSON and persists summary, tags, category", async () => {
    const bookmarkId = insertBookmark(db);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(
        JSON.stringify({
          summary: "A great article about TypeScript.",
          tags: ["typescript", "web-dev"],
          category: "Article",
          confidence: 0.9,
        })
      ));

    await enrichBookmark(db, LLM_CONFIG, {
      bookmarkId,
      title: "TypeScript Tips",
      content: "Some content about TypeScript.",
    });

    // Status should be advanced
    const bm = db.query<{ status: string }, [string]>(
      "SELECT status FROM bookmarks WHERE id = ?"
    ).get(bookmarkId);
    expect(bm?.status).toBe("ai_enriched");

    // Summary should be stored in bookmark_content
    const content = db.query<{ summary: string }, [string]>(
      "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
    ).get(bookmarkId);
    expect(content?.summary).toBe("A great article about TypeScript.");

    // Tags should be linked
    const tags = db.query<{ name: string }, [string]>(
      `SELECT t.name FROM tags t JOIN bookmark_tags bt ON bt.tag_id = t.id WHERE bt.bookmark_id = ?`
    ).all(bookmarkId);
    const tagNames = tags.map((t) => t.name).sort();
    expect(tagNames).toContain("typescript");
    expect(tagNames).toContain("web-dev");

    // Category should be linked
    const cat = db.query<{ name: string }, [string]>(
      `SELECT c.name FROM categories c JOIN bookmarks b ON b.category_id = c.id WHERE b.id = ?`
    ).get(bookmarkId);
    expect(cat?.name).toBe("Article");
  });

  it("sanitises tags to lowercase hyphenated format", async () => {
    const bookmarkId = insertBookmark(db);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(
        JSON.stringify({
          summary: "Summary.",
          tags: ["TypeScript!", "Web Dev", "node.js"],
          category: "Tutorial",
          confidence: 0.8,
        })
      ));

    await enrichBookmark(db, LLM_CONFIG, {
      bookmarkId,
      title: "Title",
      content: "Content",
    });

    const tags = db.query<{ name: string }, [string]>(
      `SELECT t.name FROM tags t JOIN bookmark_tags bt ON bt.tag_id = t.id WHERE bt.bookmark_id = ?`
    ).all(bookmarkId);
    const tagNames = tags.map((t) => t.name);
    // All tags should be lowercase and contain only letters/digits/hyphens
    for (const name of tagNames) {
      expect(name).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("uses 'Other' category for unknown category strings", async () => {
    const bookmarkId = insertBookmark(db);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(
        JSON.stringify({
          summary: "S.",
          tags: [],
          category: "CompletelyUnknownCategory",
          confidence: 0.1,
        })
      ));

    await enrichBookmark(db, LLM_CONFIG, {
      bookmarkId,
      title: "Title",
      content: "Content",
    });

    const cat = db.query<{ name: string }, [string]>(
      `SELECT c.name FROM categories c JOIN bookmarks b ON b.category_id = c.id WHERE b.id = ?`
    ).get(bookmarkId);
    expect(cat?.name).toBe("Other");
  });

  // ── Invalid JSON from LLM ───────────────────────────────────────────────

  it("throws when LLM returns invalid JSON", async () => {
    const bookmarkId = insertBookmark(db);

    const invalidResponse = "not json at all }{";
    globalThis.fetch = mockFetch(async () => makeLlmResponse(invalidResponse));

    const error = await enrichBookmark(db, LLM_CONFIG, {
      bookmarkId,
      title: "Title",
      content: "Content",
    }).then(
      () => undefined,
      (err: unknown) => err
    );

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toBe("LLM returned incomplete or invalid enrichment response");
    expect(message).not.toContain(invalidResponse);
  });

  it("throws when LLM returns markdown-fenced invalid JSON", async () => {
    const bookmarkId = insertBookmark(db);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse("```json\nnot valid json\n```")
    );

    await expect(
      enrichBookmark(db, LLM_CONFIG, {
        bookmarkId,
        title: "Title",
        content: "Content",
      })
    ).rejects.toThrow();
  });

  it("strips markdown code fences and parses valid JSON", async () => {
    const bookmarkId = insertBookmark(db);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(
        "```json\n" +
          JSON.stringify({
            summary: "Fenced summary.",
            tags: ["foo"],
            category: "Article",
            confidence: 0.7,
          }) +
          "\n```"
      ));

    await expect(
      enrichBookmark(db, LLM_CONFIG, {
        bookmarkId,
        title: "Title",
        content: "Content",
      })
    ).resolves.toBeUndefined();

    const content = db.query<{ summary: string }, [string]>(
      "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
    ).get(bookmarkId);
    expect(content?.summary).toBe("Fenced summary.");
  });

  it("retries a provider's empty JSON object before persisting enrichment", async () => {
    const bookmarkId = insertBookmark(db);
    let calls = 0;

    globalThis.fetch = mockFetch(async () => {
      calls++;
      return calls === 1
        ? makeLlmResponse("{}")
        : makeLlmResponse(
            JSON.stringify({
              summary: "A recovered summary.",
              tags: ["recovered"],
              category: "Article",
              confidence: 0.8,
            })
          );
    });

    await enrichBookmark(db, LLM_CONFIG, {
      bookmarkId,
      title: "Title",
      content: "Content",
    });

    expect(calls).toBe(2);
    const content = db
      .query<{ summary: string | null }, [string]>(
        "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(bookmarkId);
    expect(content?.summary).toBe("A recovered summary.");
  });

  it("retries a provider's malformed JSON before persisting enrichment", async () => {
    const bookmarkId = insertBookmark(db);
    let calls = 0;

    globalThis.fetch = mockFetch(async () => {
      calls++;
      return calls === 1
        ? makeLlmResponse('{")} { ":") { "}')
        : makeLlmResponse(
            JSON.stringify({
              summary: "Another recovered summary.",
              tags: ["recovered"],
              category: "Tutorial",
              confidence: 0.8,
            })
          );
    });

    await enrichBookmark(db, LLM_CONFIG, {
      bookmarkId,
      title: "Title",
      content: "Content",
    });

    expect(calls).toBe(2);
    const content = db
      .query<{ summary: string | null }, [string]>(
        "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(bookmarkId);
    expect(content?.summary).toBe("Another recovered summary.");
  });

  it("can refresh summary while preserving existing category and tags", async () => {
    const bookmarkId = insertBookmark(db);
    db.run("INSERT INTO categories (id, name) VALUES ('manual-category', 'Manual')");
    db.run("UPDATE bookmarks SET category_id = 'manual-category' WHERE id = ?", [bookmarkId]);
    db.run("INSERT INTO tags (id, name) VALUES ('manual-tag', 'manual')");
    db.run("INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES (?, 'manual-tag')", [bookmarkId]);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(
        JSON.stringify({
          summary: "Updated summary.",
          tags: ["ai-generated"],
          category: "Article",
          confidence: 0.9,
        })
      ));

    await enrichBookmark(
      db,
      LLM_CONFIG,
      {
        bookmarkId,
        title: "Title",
        content: "Content",
      },
      { preserveCategory: true, preserveTags: true }
    );

    const content = db.query<{ summary: string }, [string]>(
      "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
    ).get(bookmarkId);
    expect(content?.summary).toBe("Updated summary.");

    const category = db.query<{ name: string }, [string]>(
      `SELECT c.name FROM categories c JOIN bookmarks b ON b.category_id = c.id WHERE b.id = ?`
    ).get(bookmarkId);
    expect(category?.name).toBe("Manual");

    const tags = db.query<{ name: string }, [string]>(
      `SELECT t.name FROM tags t JOIN bookmark_tags bt ON bt.tag_id = t.id WHERE bt.bookmark_id = ? ORDER BY t.name`
    ).all(bookmarkId);
    expect(tags.map((t) => t.name)).toEqual(["manual"]);
  });

  it("can fill missing category and tags while preserving existing fields", async () => {
    const bookmarkId = insertBookmark(db);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(
        JSON.stringify({
          summary: "Updated summary.",
          tags: ["ai-generated"],
          category: "Article",
          confidence: 0.9,
        })
      ));

    await enrichBookmark(
      db,
      LLM_CONFIG,
      {
        bookmarkId,
        title: "Title",
        content: "Content",
      },
      { preserveCategory: true, preserveTags: true }
    );

    const category = db.query<{ name: string }, [string]>(
      `SELECT c.name FROM categories c JOIN bookmarks b ON b.category_id = c.id WHERE b.id = ?`
    ).get(bookmarkId);
    expect(category?.name).toBe("Article");

    const tags = db.query<{ name: string }, [string]>(
      `SELECT t.name FROM tags t JOIN bookmark_tags bt ON bt.tag_id = t.id WHERE bt.bookmark_id = ?`
    ).all(bookmarkId);
    expect(tags.map((t) => t.name)).toEqual(["ai-generated"]);
  });

  it("preserves non-blank description when preserveDescription is set", async () => {
    const bookmarkId = insertBookmark(db);
    db.run("UPDATE bookmarks SET description = ? WHERE id = ?", [
      "Migrated legacy description",
      bookmarkId,
    ]);

    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(
        JSON.stringify({
          summary: "LLM summary that must not clobber description.",
          tags: ["ai"],
          category: "Article",
          confidence: 0.9,
        })
      ));

    await enrichBookmark(
      db,
      LLM_CONFIG,
      { bookmarkId, title: "Title", content: "Content" },
      { preserveDescription: true }
    );

    const bm = db
      .query<{ description: string | null }, [string]>(
        "SELECT description FROM bookmarks WHERE id = ?"
      )
      .get(bookmarkId);
    expect(bm?.description).toBe("Migrated legacy description");

    const content = db
      .query<{ summary: string | null }, [string]>(
        "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(bookmarkId);
    expect(content?.summary).toBe("LLM summary that must not clobber description.");
  });

  // ── HTTP error from LLM ─────────────────────────────────────────────────

  it("tags a local database failure so it is never retried against a fallback", async () => {
    const bookmarkId = insertBookmark(db);
    globalThis.fetch = mockFetch(async () =>
      makeLlmResponse(JSON.stringify({ summary: "S", tags: ["a"], category: "Article", confidence: 0.9 }))
    );
    db.run("DROP TABLE bookmark_tags");

    await expect(
      enrichBookmark(db, LLM_CONFIG, { bookmarkId, title: "T", content: "C" })
    ).rejects.toBeInstanceOf(EnrichmentPersistError);
  });

  it("falls back to the next provider when the first LLM request fails, without double-writing", async () => {
    const bookmarkId = insertBookmark(db);
    const chain = [
      { ...LLM_CONFIG, kind: "openai-compatible", provider: "openai", baseUrl: "https://primary.test/v1" },
      { ...LLM_CONFIG, kind: "openai-compatible", provider: "ollama", baseUrl: "https://secondary.test/v1" },
    ] as unknown as ProviderLlmConfig[];
    const hosts: string[] = [];
    globalThis.fetch = mockFetch(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      hosts.push(new URL(url).host);
      if (url.includes("primary.test")) return new Response("unauthorized", { status: 401 });
      return makeLlmResponse(
        JSON.stringify({ summary: "From fallback", tags: ["x"], category: "Article", confidence: 0.8 })
      );
    });

    await runWithLlmFallback(chain, (config) =>
      enrichBookmark(db, config, { bookmarkId, title: "T", content: "C" })
    );

    expect(hosts).toContain("primary.test");
    expect(hosts[hosts.length - 1]).toBe("secondary.test");
    const row = db
      .query<{ summary: string | null }, [string]>("SELECT summary FROM bookmark_content WHERE bookmark_id = ?")
      .get(bookmarkId);
    expect(row?.summary).toBe("From fallback");
  });

  it("saves nothing when the answer arrives after the chain deadline", async () => {
    const bookmarkId = insertBookmark(db);
    const chain = [{ ...LLM_CONFIG, kind: "openai-compatible", provider: "openai" }] as unknown as ProviderLlmConfig[];
    let answered: Promise<unknown> = Promise.resolve();
    // Ignores the abort signal, like a response that is already on its way.
    globalThis.fetch = mockFetch(() => {
      const late = new Promise<Response>((resolve) =>
        setTimeout(() => resolve(makeLlmResponse(
          JSON.stringify({ summary: "Too late", tags: ["x"], category: "Article", confidence: 0.8 })
        )), 60)
      );
      answered = late;
      return late;
    });

    await expect(
      runWithLlmFallback(
        chain,
        (config, signal) => enrichBookmark(db, config, { bookmarkId, title: "T", content: "C" }, { signal }),
        {},
        () => true,
        { deadlineMs: 15 }
      )
    ).rejects.toThrow("deadline");
    await answered;
    await new Promise((resolve) => setTimeout(resolve, 20));

    const summary = db
      .query<{ summary: string | null }, [string]>("SELECT summary FROM bookmark_content WHERE bookmark_id = ?")
      .get(bookmarkId);
    const bookmark = db
      .query<{ status: string }, [string]>("SELECT status FROM bookmarks WHERE id = ?")
      .get(bookmarkId);
    expect(summary).toBeNull();
    expect(bookmark?.status).toBe("extracted");
  });

  it("cancels the in-flight request at the deadline and does not retry it", async () => {
    const bookmarkId = insertBookmark(db);
    const chain = [{ ...LLM_CONFIG, kind: "openai-compatible", provider: "openai" }] as unknown as ProviderLlmConfig[];
    const signals: AbortSignal[] = [];
    globalThis.fetch = mockFetch((_input, init) => {
      const signal = init!.signal!;
      signals.push(signal);
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });

    await expect(
      runWithLlmFallback(
        chain,
        (config, signal) => enrichBookmark(db, config, { bookmarkId, title: "T", content: "C" }, { signal }),
        {},
        () => true,
        { deadlineMs: 15 }
      )
    ).rejects.toThrow("deadline");
    expect(signals[0]?.aborted).toBe(true);
    // Longer than the client's first retry backoff (1 s).
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(signals).toHaveLength(1);
  });

  it("throws on LLM HTTP 400 (non-retryable) error", async () => {
    const bookmarkId = insertBookmark(db);

    // HTTP 400 is non-retryable in llm-client, so it fails fast.
    globalThis.fetch = mockFetch(async () =>
      new Response("Bad Request", { status: 400 })
    );

    await expect(
      enrichBookmark(db, LLM_CONFIG, {
        bookmarkId,
        title: "Title",
        content: "Content",
      })
    ).rejects.toThrow("HTTP 400");
  });

  it("throws on LLM HTTP 401 auth error", async () => {
    const bookmarkId = insertBookmark(db);

    globalThis.fetch = mockFetch(async () =>
      new Response("Unauthorized", { status: 401 })
    );

    await expect(
      enrichBookmark(db, LLM_CONFIG, {
        bookmarkId,
        title: "Title",
        content: "Content",
      })
    ).rejects.toThrow();
  });
});

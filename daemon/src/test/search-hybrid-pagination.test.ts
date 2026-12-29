/**
 * Hybrid search must rank one fixed candidate set: its `total` and the page
 * contents may not depend on `offset`, or results reshuffle between pages.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { SearchRepository } from "../db/search-repository.js";
import { BookmarkRepository } from "../db/bookmark-repository.js";
import { EmbeddingRepository } from "../db/embedding-repository.js";
import { makeTestDb } from "./helpers/db.js";

const originalFetch = globalThis.fetch;
const EMBEDDING_CONFIG = { baseUrl: "https://embed.example.test", apiKey: "test", model: "test-model" };

describe("SearchRepository — hybrid pagination", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("reports the same total and a stable ranking for every offset", async () => {
    const db = makeTestDb();
    const searchRepo = new SearchRepository(db);
    const bookmarkRepo = new BookmarkRepository(db);
    const embeddingRepo = new EmbeddingRepository(db);
    for (let index = 0; index < 320; index++) {
      const bm = bookmarkRepo.create(`https://doc-${index}.example.com`, `Doc ${index}`);
      const angle = (index / 320) * (Math.PI / 2);
      embeddingRepo.upsert(bm.id, "test-model", [Math.cos(angle), Math.sin(angle)]);
    }
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: [{ embedding: [1, 0] }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const search = (offset: number) =>
      searchRepo.search({ q: "unmatched", mode: "hybrid", limit: 20, offset, embeddingConfig: EMBEDDING_CONFIG });

    const first = await search(0);
    const deep = await search(300);
    expect(deep.total).toBe(first.total);

    const wide = await searchRepo.search({
      q: "unmatched",
      mode: "hybrid",
      limit: 100,
      offset: 0,
      embeddingConfig: EMBEDDING_CONFIG,
    });
    const second = await search(20);
    expect(second.items.map((item) => item.id)).toEqual(wide.items.slice(20, 40).map((item) => item.id));
  });
});

/**
 * The media download deadline must cover the response body: a server that
 * sends headers and then stalls must not hang the single-job worker.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BookmarkRepository } from "../db/bookmark-repository.js";
import { cacheBookmarkMedia } from "../media/bookmark-media.js";
import { makeTestDb } from "./helpers/db.js";
import { mockFetch } from "./helpers/fetch.js";

const realSetTimeout = globalThis.setTimeout;

function stalledImageResponse(onCancel: () => void): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      // never closes
    },
    cancel() {
      onCancel();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "image/png" } });
}

describe("bookmark media body deadline", () => {
  let db: Database;
  let dataDir: string;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(async () => {
    db = makeTestDb();
    dataDir = await mkdtemp(join(tmpdir(), "little-imp-media-timeout-"));
    originalFetch = globalThis.fetch;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("gives up on a stalled media body and caches nothing", async () => {
    const repo = new BookmarkRepository(db, { dataDir });
    // Literal public IP so no DNS lookup is made.
    const bookmark = repo.create("https://93.184.216.34/article", "Example");
    let cancelled = 0;
    globalThis.fetch = mockFetch(async () => stalledImageResponse(() => (cancelled += 1)));

    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) =>
      realSetTimeout(fn, 5)) as typeof setTimeout);
    let media: Awaited<ReturnType<typeof cacheBookmarkMedia>>;
    try {
      media = await cacheBookmarkMedia(db, {
        bookmarkId: bookmark.id,
        dataDir,
        candidates: {
          favicon: null,
          screenshot: { kind: "screenshot", sourceUrl: "https://93.184.216.34/preview.png" },
          images: [],
        },
      });
    } finally {
      timers.mockRestore();
    }

    expect(media.screenshot).toBeNull();
    expect(cancelled).toBe(1);
    const count = db
      .query<{ count: number }, [string]>(
        "SELECT COUNT(*) AS count FROM bookmark_media WHERE bookmark_id = ?"
      )
      .get(bookmark.id)?.count;
    expect(count).toBe(0);
  }, 5_000);
});

import { describe, expect, it } from "bun:test";
import { BookmarkRepository } from "../db/bookmark-repository.js";
import { SuggestionRepository } from "../db/suggestion-repository.js";
import { createSuggestionsRoute } from "../routes/suggestions.js";
import { makeTestDb } from "./helpers/db.js";

function setup() {
  const db = makeTestDb();
  const bookmarks = new BookmarkRepository(db);
  const keep = bookmarks.create("https://example.com/keep", "Keep");
  const drop = bookmarks.create("https://example.com/drop", "Drop");
  const suggestion = new SuggestionRepository(db).insert(
    "duplicate_bookmark",
    "Possible duplicate",
    { bookmarkIdA: keep.id, bookmarkIdB: drop.id },
    1,
    keep.id
  );
  const accept = async () =>
    createSuggestionsRoute({ db }).request(`/suggestions/${suggestion.id}/accept`, { method: "POST" });
  return { bookmarks, keep, drop, accept };
}

describe("accepting a duplicate suggestion", () => {
  it("trashes the duplicate and keeps the other bookmark", async () => {
    const { bookmarks, keep, drop, accept } = setup();

    expect((await accept()).status).toBe(200);
    expect(bookmarks.findById(keep.id)).not.toBeNull();
    expect(bookmarks.findById(drop.id)).toBeNull();
  });

  it("is refused when the bookmark to keep is already trashed", async () => {
    const { bookmarks, keep, drop, accept } = setup();
    bookmarks.softDelete(keep.id);

    expect((await accept()).status).toBe(422);
    expect(bookmarks.findById(drop.id)).not.toBeNull();
  });
});

import { beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { BookmarkRepository } from "../db/bookmark-repository.js";
import { SearchRepository, replaceBookmarkFtsRow } from "../db/search-repository.js";
import { makeTestDb } from "./helpers/db.js";

describe("keyword search ranking", () => {
  let db: Database;
  let bookmarks: BookmarkRepository;

  beforeEach(() => {
    db = makeTestDb();
    bookmarks = new BookmarkRepository(db);
  });

  function add(name: string, fields: { title?: string; tags?: string; content?: string }) {
    const bookmark = bookmarks.create(`https://example.com/${name}`, fields.title ?? "Untitled page");
    replaceBookmarkFtsRow(db, bookmark.id, {
      title: fields.title ?? "Untitled page",
      summary: "",
      tags: fields.tags ?? "",
      content: fields.content ?? "",
    });
    return bookmark.id;
  }

  const search = (q: string) => new SearchRepository(db).keywordSearch({ q, limit: 10, offset: 0 }).items;

  it("ranks title above tags above body text", () => {
    const content = add("content", { content: "wombat wombat wombat" });
    const tags = add("tags", { tags: "wombat" });
    const title = add("title", { title: "wombat" });
    for (let i = 0; i < 20; i += 1) add(`filler-${i}`, { content: "nothing relevant" });

    expect(search("wombat").map((item) => item.id)).toEqual([title, tags, content]);
  });

  it("takes the snippet from the column that matched", () => {
    add("content", { content: "the quick wombat digs a burrow" });

    expect(search("wombat")[0].snippet).toContain("[[HL]]wombat[[/HL]]");
  });
});

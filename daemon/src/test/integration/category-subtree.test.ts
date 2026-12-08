import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "bun:sqlite";
import { BookmarkRepository } from "../../db/bookmark-repository.js";
import { CategoryRepository } from "../../db/category-repository.js";
import { SearchRepository } from "../../db/search-repository.js";
import { makeTestDb } from "../helpers/db.js";

describe("filtering by a parent category", () => {
  let db: Database;
  let bookmarks: BookmarkRepository;
  let parentId: string;
  let childId: string;
  let expected: string[];

  beforeEach(() => {
    db = makeTestDb();
    bookmarks = new BookmarkRepository(db);
    const categories = new CategoryRepository(db);
    parentId = categories.create("Engineering", null).id;
    childId = categories.create("Databases", parentId).id;
    const grandchildId = categories.create("SQLite", childId).id;
    const otherId = categories.create("Cooking", null).id;

    const file = (name: string, categoryId: string) => {
      const bookmark = bookmarks.create(`https://example.com/${name}`, `wombat ${name}`);
      db.run("UPDATE bookmarks SET category_id = ? WHERE id = ?", [categoryId, bookmark.id]);
      return bookmark.id;
    };
    expected = [file("parent", parentId), file("child", childId), file("grandchild", grandchildId)].sort();
    file("other", otherId);
  });

  afterEach(() => db.close());

  const ids = (items: Array<{ id: string }>) => items.map((item) => item.id).sort();

  it("includes subcategory bookmarks when listing by ID or name", () => {
    expect(ids(bookmarks.list({ category_id: parentId, limit: 20, offset: 0 }).items)).toEqual(expected);
    expect(ids(bookmarks.list({ category: "engineering", limit: 20, offset: 0 }).items)).toEqual(expected);
  });

  it("does not include the parent when filtering by a subcategory", () => {
    expect(bookmarks.list({ category_id: childId, limit: 20, offset: 0 }).items).toHaveLength(2);
  });

  it("includes subcategory bookmarks in keyword search", () => {
    const search = new SearchRepository(db);
    expect(ids(search.keywordSearch({ q: "wombat", category_id: parentId, limit: 20, offset: 0 }).items)).toEqual(expected);
    expect(ids(search.keywordSearch({ category: "Engineering", limit: 20, offset: 0 }).items)).toEqual(expected);
  });
});

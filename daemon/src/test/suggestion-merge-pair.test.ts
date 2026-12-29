import { describe, it, expect } from "bun:test";
import { SuggestionRepository } from "../db/suggestion-repository.js";
import { makeTestDb } from "./helpers/db.js";

describe("SuggestionRepository.hasCategoryMergePair", () => {
  it("matches a merge suggestion in any status and in either order", () => {
    const db = makeTestDb();
    const repo = new SuggestionRepository(db);
    expect(repo.hasCategoryMergePair("cat-a", "cat-b")).toBe(false);

    const suggestion = repo.insert(
      "merge_categories",
      'Consider merging "Rust" and "Go"',
      { categoryIdA: "cat-a", categoryIdB: "cat-b", similarity: 0.89 },
      0.1
    );
    expect(repo.hasCategoryMergePair("cat-a", "cat-b")).toBe(true);

    // A rejected review is final: the agent must not re-suggest or auto-merge it.
    repo.reject(suggestion!.id);
    expect(repo.hasCategoryMergePair("cat-a", "cat-b")).toBe(true);
    // Category names (and therefore pair order) may change between runs.
    expect(repo.hasCategoryMergePair("cat-b", "cat-a")).toBe(true);
    expect(repo.hasCategoryMergePair("cat-a", "cat-c")).toBe(false);
  });

  it("ignores duplicate-bookmark suggestions", () => {
    const db = makeTestDb();
    const repo = new SuggestionRepository(db);
    repo.insert(
      "duplicate_bookmark",
      "dup",
      { categoryIdA: "cat-a", categoryIdB: "cat-b" },
      0.5
    );
    expect(repo.hasCategoryMergePair("cat-a", "cat-b")).toBe(false);
  });
});

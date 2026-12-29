import { Database } from "bun:sqlite";
import { BookmarkRow } from "./types.js";
import { BookmarkWithTags } from "./bookmark-repository.js";
import { EmbeddingRepository } from "./embedding-repository.js";
import { NEXT_BOOKMARK_FTS_ROWID_SQL } from "./fts-rowid-repair.js";
import { getEmbedding, EmbeddingConfig } from "../ai/embeddings.js";
import {
  appendBookmarkParityFilterConditions,
  appendCategoryFilterCondition,
  appendTagFilterCondition,
  buildBookmarkOrderBy,
  compareBookmarksBySort,
  normalizeDateLowerBound,
  normalizeDateUpperBound,
} from "./bookmark-filters.js";
import type { BookmarkParityFilters, BookmarkSortOptions, BookmarkTagFilters } from "./bookmark-filters.js";

/**
 * Nearest vectors considered by hybrid relevance ranking. Fixed (like the FTS
 * candidate cap) so the candidate set, ranking and `total` are the same for
 * every page; deriving it from offset would reshuffle results across pages.
 */
const HYBRID_VECTOR_CANDIDATES = 200;
/** FTS matches considered by hybrid ranking. */
const HYBRID_FTS_CANDIDATES = 200;

// ─── Query option types ───────────────────────────────────────────────────────

export type SearchMode = "keyword" | "semantic" | "hybrid";

export interface SearchOptions extends BookmarkParityFilters, BookmarkSortOptions, BookmarkTagFilters {
  q?: string;
  mode?: SearchMode;
  domain?: string;
  category_id?: string;
  category?: string;
  date_from?: string;
  date_to?: string;
  read_later?: 0 | 1;
  limit: number;
  offset: number;
  /** Required for semantic/hybrid modes. */
  embeddingConfig?: EmbeddingConfig;
}

export interface SearchResultItem extends BookmarkWithTags {
  snippet: string | null; // highlighted excerpt from title/summary/content
  rank: number | null;    // BM25 score (negative; lower = more relevant)
}

export interface SearchResult {
  items: SearchResultItem[];
  total: number;
  limit: number;
  offset: number;
}

// ─── FTS5 query sanitisation ──────────────────────────────────────────────────

/**
 * Escape a raw user query string so it is safe to pass to the FTS5 MATCH
 * operator as a parameterised value.
 *
 * FTS5 treats a handful of characters as query operators when they appear in
 * certain positions. Rather than trying to replicate the full FTS5 grammar we
 * take a conservative approach:
 *   1. Strip control characters that have no meaning in a search term.
 *   2. Split on whitespace and wrap each token individually in double-quotes,
 *      escaping any embedded double-quotes by doubling them.
 *
 * Quoting per-token (rather than the whole string as a phrase) means that
 * multi-word queries like "typescript react" match documents containing both
 * words anywhere — not just as an adjacent phrase — while still preventing
 * FTS5 operator injection.
 *
 * Example:  hello "world" OR NOT foo
 *  tokens:  ["hello", '"world"', 'OR', 'NOT', 'foo']
 *  output:  "hello" """world""" "OR" "NOT" "foo"
 *
 * For more expressive power (operators, prefix search, etc.) callers can
 * switch to an "advanced" mode where the input is trusted — but that requires
 * explicit opt-in rather than being the default for arbitrary user text.
 */
function sanitizeFtsQuery(raw: string): string {
  const stripped = Array.from(raw, (char) => {
    const code = char.charCodeAt(0);
    return code <= 0x1f || code === 0x7f ? " " : char;
  }).join("").trim();
  if (!stripped) return '""';
  // Quote each whitespace-separated token individually so multi-word queries
  // match documents containing all tokens (AND semantics) rather than requiring
  // an exact phrase.
  return stripped
    .split(/\s+/)
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" ");
}

// ─── FTS row writes ───────────────────────────────────────────────────────────

export interface BookmarkFtsColumns {
  title: string;
  summary: string;
  tags: string;
  content: string;
}

/**
 * Replace a bookmark's bookmarks_fts row with the given column values.
 *
 * FTS rows are located by rowid through bookmark_fts_rowid (migration 0026),
 * because bookmarks_fts.bookmark_id is UNINDEXED and filtering on it scans the
 * whole FTS table. Every writer must go through the mapping: an FTS row
 * inserted without its mapped rowid is invisible to the sync triggers.
 *
 * Returns false (and writes nothing) when the bookmark no longer exists, so a
 * late pipeline run cannot leave an orphan FTS row behind.
 */
export function replaceBookmarkFtsRow(
  db: Database,
  bookmarkId: string,
  columns: BookmarkFtsColumns
): boolean {
  db.run(
    `INSERT OR IGNORE INTO bookmark_fts_rowid (fts_rowid, bookmark_id)
     SELECT ${NEXT_BOOKMARK_FTS_ROWID_SQL}, id FROM bookmarks WHERE id = ?`,
    [bookmarkId]
  );
  const mapped = db
    .query<{ fts_rowid: number }, [string]>(
      "SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = ?"
    )
    .get(bookmarkId);
  if (!mapped) return false;
  db.run("DELETE FROM bookmarks_fts WHERE rowid = ?", [mapped.fts_rowid]);
  db.run(
    `INSERT INTO bookmarks_fts (rowid, bookmark_id, title, summary, tags, content)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [mapped.fts_rowid, bookmarkId, columns.title, columns.summary, columns.tags, columns.content]
  );
  return true;
}

// ─── Repository ───────────────────────────────────────────────────────────────

export class SearchRepository {
  private embRepo: EmbeddingRepository;

  constructor(private db: Database) {
    this.embRepo = new EmbeddingRepository(db);
  }

  async search(opts: SearchOptions): Promise<SearchResult> {
    const mode = opts.mode ?? "keyword";
    if ((mode === "semantic" || mode === "hybrid") && opts.embeddingConfig && opts.q?.trim()) {
      return mode === "hybrid"
        ? this.hybridSearch(opts)
        : this.semanticSearch(opts);
    }
    return this.keywordSearch(opts);
  }

  // ─── Keyword (FTS5) search — synchronous ──────────────────────────────────

  keywordSearch(opts: SearchOptions): SearchResult {
    const { q, domain, category_id, category, date_from, date_to, limit, offset } = opts;
    const hasQuery = typeof q === "string" && q.trim().length > 0;

    // ── Build bookmark filter conditions ──────────────────────────────────────
    const conditions: string[] = ["b.is_archived = 0", "b.is_trashed = 0"];
    const filterParams: (string | number)[] = [];

    appendTagFilterCondition(conditions, filterParams, opts);
    if (domain) {
      conditions.push("b.domain = ?");
      filterParams.push(domain);
    }
    appendCategoryFilterCondition(conditions, filterParams, { category_id, category });
    if (date_from) {
      conditions.push("b.created_at >= ?");
      filterParams.push(normalizeDateLowerBound(date_from));
    }
    if (date_to) {
      conditions.push("b.created_at <= ?");
      // Normalize date-only strings to end-of-day to include all bookmarks on that day,
      // consistent with BookmarkRepository.list() behaviour.
      filterParams.push(normalizeDateUpperBound(date_to));
    }
    if (opts.read_later !== undefined) {
      conditions.push("b.read_later = ?");
      filterParams.push(opts.read_later);
    }
    appendBookmarkParityFilterConditions(conditions, filterParams, opts);

    const where = `WHERE ${conditions.join(" AND ")}`;
    const emptyOrderBy = buildBookmarkOrderBy(opts, "b.created_at DESC, b.id ASC");

    if (!hasQuery) {
      // ── Empty query: return all bookmarks sorted by date ──────────────────
      const total =
        this.db
          .query<{ count: number }, (string | number)[]>(
            `SELECT COUNT(*) AS count FROM bookmarks b ${where}`
          )
          .get(...filterParams)?.count ?? 0;

      const rows = this.db
        .query<BookmarkRow, (string | number)[]>(
          `SELECT b.* FROM bookmarks b ${where}
           ORDER BY ${emptyOrderBy}
           LIMIT ? OFFSET ?`
        )
        .all(...filterParams, limit, offset);

      const items = this.attachTagsAndSnippet(rows, null);
      return { items, total, limit, offset };
    }

    // ── FTS5 query ────────────────────────────────────────────────────────────
    // snippet() column -1 picks the column that best matches the query.
    // bm25() takes one weight per column, including the unindexed bookmark_id:
    // bookmark_id=0, title=10, summary=5, tags=5, content=1.
    const ftsQuery = sanitizeFtsQuery(q!);
    const searchOrderBy = buildBookmarkOrderBy(
      opts,
      "rank ASC, b.created_at DESC, b.id ASC",
      "b",
      ["rank ASC"]
    );

    const total =
      this.db
        .query<{ count: number }, (string | number)[]>(
          `SELECT COUNT(*) AS count
           FROM bookmarks_fts fts
           JOIN bookmarks b ON b.id = fts.bookmark_id
           ${where}
             AND fts.bookmarks_fts MATCH ?`
        )
        .get(...filterParams, ftsQuery)?.count ?? 0;

    interface FtsRow extends BookmarkRow {
      snippet: string;
      rank: number;
    }

    const rows = this.db
      .query<FtsRow, (string | number)[]>(
        `SELECT b.*,
                snippet(bookmarks_fts, -1, '[[HL]]', '[[/HL]]', '…', 16) AS snippet,
                bm25(bookmarks_fts, 0, 10, 5, 5, 1) AS rank
         FROM bookmarks_fts fts
         JOIN bookmarks b ON b.id = fts.bookmark_id
         ${where}
           AND fts.bookmarks_fts MATCH ?
         ORDER BY ${searchOrderBy}
         LIMIT ? OFFSET ?`
      )
      .all(...filterParams, ftsQuery, limit, offset);

    const items = this.attachTagsAndSnippet(
      rows.map((r) => ({ ...r })),
      rows
    );
    return { items, total, limit, offset };
  }

  // ─── Semantic (vector) search ─────────────────────────────────────────────

  private async semanticSearch(opts: SearchOptions): Promise<SearchResult> {
    const { q, limit, offset, embeddingConfig } = opts;
    const queryVec = await getEmbedding(embeddingConfig!, q!.trim()); // plain text; sanitization only needed for FTS5 MATCH

    const candidateCount = this.embRepo.countForModel(embeddingConfig!.model);
    if (candidateCount === 0) return { items: [], total: 0, limit, offset };

    // Build filter set (archived bookmarks excluded)
    const allowedIds = this.getFilteredBookmarkIds(opts);

    if (!opts.sort) {
      // Relevance order only needs the requested page, so ask the vector index
      // for a bounded k instead of ranking every embedding in JS. Every allowed
      // embedded bookmark still counts as a match for `total`.
      const total = this.countFilteredForModel(opts, embeddingConfig!.model);
      const page = this.embRepo
        .findNearest(embeddingConfig!.model, queryVec, {
          limit,
          offset,
          allowedIds,
          excludeBookmarkId: null,
        })
        .map((e) => ({ id: e.bookmarkId, score: e.score }));
      const pageScores = new Map(page.map((s) => [s.id, s.score]));
      const bookmarkRows = this.fetchBookmarksByIds(page.map((s) => s.id));
      const pageRows = page.map((s) => bookmarkRows.get(s.id)).filter(Boolean) as BookmarkRow[];
      const pageItems = this.attachTagsAndSnippet(pageRows, null).map((item) => ({
        ...item,
        rank: pageScores.get(item.id) ?? null,
      }));
      return { items: pageItems, total, limit, offset };
    }

    const scored = this.embRepo
      .findNearest(embeddingConfig!.model, queryVec, {
        limit: candidateCount,
        allowedIds,
        excludeBookmarkId: null,
      })
      .map((e) => ({ id: e.bookmarkId, score: e.score }));

    const total = this.countFilteredForModel(opts, embeddingConfig!.model);
    const scoreMap = new Map(scored.map((s) => [s.id, s.score]));
    const orderedRows = Array.from(this.fetchBookmarksByIds(scored.map((s) => s.id)).values()).sort(
      (a, b) => compareBookmarksBySort(a, b, opts, (left, right) => {
        const leftScore = scoreMap.get(left.id) ?? 0;
        const rightScore = scoreMap.get(right.id) ?? 0;
        return rightScore - leftScore;
      })
    ).slice(offset, offset + limit);

    const items = this.attachTagsAndSnippet(orderedRows, null).map((item) => ({
      ...item,
      rank: scoreMap.get(item.id) ?? null,
    }));

    return { items, total, limit, offset };
  }

  // ─── Hybrid search (FTS + vector + recency) ───────────────────────────────

  private async hybridSearch(opts: SearchOptions): Promise<SearchResult> {
    const { q, limit, offset, embeddingConfig } = opts;

    // Run FTS and embedding in parallel
    const [ftsResult, queryVec] = await Promise.all([
      Promise.resolve(
        this.keywordSearch({
          ...opts,
          sort: undefined,
          direction: undefined,
          limit: HYBRID_FTS_CANDIDATES,
          offset: 0,
        })
      ),
      getEmbedding(embeddingConfig!, q!.trim()),
    ]);

    const allowedIds = this.getFilteredBookmarkIds(opts);
    const candidateCount = this.embRepo.countForModel(embeddingConfig!.model);
    const vectorScores = new Map(
      this.embRepo
        .findNearest(embeddingConfig!.model, queryVec, {
          // Relevance order uses a fixed bounded k (served by the vector
          // index); an explicit sort still ranks every candidate.
          limit: opts.sort ? candidateCount : Math.min(candidateCount, HYBRID_VECTOR_CANDIDATES),
          allowedIds,
          excludeBookmarkId: null,
        })
        .map((embedding) => [embedding.bookmarkId, embedding.score])
    );
    const allBookmarkIds = new Set([
      ...ftsResult.items.map((i) => i.id),
      // Include embedding-only results that passed the filter
      ...vectorScores.keys(),
    ]);

    // BM25 scores from FTS (normalise: BM25 is negative, lower = better)
    const ftsScores = new Map<string, number>();
    if (ftsResult.items.length > 0) {
      const minRank = Math.min(...ftsResult.items.map((i) => i.rank ?? 0));
      const maxRank = Math.max(...ftsResult.items.map((i) => i.rank ?? 0));
      const range = maxRank - minRank || 1;
      for (const item of ftsResult.items) {
        // Normalise to 0-1, invert (lower BM25 rank = more relevant)
        ftsScores.set(item.id, 1 - ((item.rank ?? minRank) - minRank) / range);
      }
    }

    // Recency score: exponential decay over 365 days
    const now = Date.now();
    const bookmarkDates = this.getBookmarkDates(Array.from(allBookmarkIds));

    const scored: Array<{ id: string; hybridScore: number }> = [];
    for (const id of allBookmarkIds) {
      const keywordScore = ftsScores.get(id) ?? 0;
      const vectorScore = Math.max(0, vectorScores.get(id) ?? 0);
      const createdAt = bookmarkDates.get(id) ?? now;
      const ageMs = now - createdAt;
      const ageDays = ageMs / 86_400_000;
      const recencyScore = Math.exp(-ageDays / 365);

      const hybridScore = keywordScore * 0.6 + vectorScore * 0.3 + recencyScore * 0.1;
      scored.push({ id, hybridScore });
    }

    scored.sort((a, b) => b.hybridScore - a.hybridScore);

    const total = scored.length;
    const scoreMap = new Map(scored.map((s) => [s.id, s.hybridScore]));
    let orderedRows: BookmarkRow[];
    if (opts.sort) {
      orderedRows = Array.from(this.fetchBookmarksByIds(scored.map((s) => s.id)).values()).sort(
        (a, b) => compareBookmarksBySort(a, b, opts, (left, right) => {
          const leftScore = scoreMap.get(left.id) ?? 0;
          const rightScore = scoreMap.get(right.id) ?? 0;
          return rightScore - leftScore;
        })
      ).slice(offset, offset + limit);
    } else {
      const page = scored.slice(offset, offset + limit);
      const bookmarkRows = this.fetchBookmarksByIds(page.map((s) => s.id));
      orderedRows = page.map((s) => bookmarkRows.get(s.id)).filter(Boolean) as BookmarkRow[];
    }

    const items = this.attachTagsAndSnippet(orderedRows, null).map((item) => ({
      ...item,
      rank: scoreMap.get(item.id) ?? null,
    }));

    return { items, total, limit, offset };
  }

  // ─── Related bookmarks ────────────────────────────────────────────────────

  /**
   * Find bookmarks semantically similar to a given bookmark.
   * Requires the bookmark to have an embedding stored.
   */
  findRelated(
    bookmarkId: string,
    model: string,
    limit = 10
  ): BookmarkWithTags[] {
    const source = this.embRepo.getByBookmarkId(bookmarkId);
    if (!source || source.model !== model) return [];

    const scored = this.embRepo
      .findNearest(model, source.vector, { limit, excludeBookmarkId: bookmarkId })
      .map((embedding) => ({ id: embedding.bookmarkId, score: embedding.score }));

    const bookmarkRows = this.fetchBookmarksByIds(scored.map((s) => s.id));
    const results: BookmarkWithTags[] = [];

    for (const s of scored) {
      const bm = bookmarkRows.get(s.id);
      if (bm) results.push({ ...bm, tags: [] });
    }

    // Attach tags in bulk
    if (results.length > 0) {
      const ids = results.map((r) => r.id);
      const placeholders = ids.map(() => "?").join(",");
      const tagRows = this.db
        .query<{ bookmark_id: string; name: string }, string[]>(
          `SELECT bt.bookmark_id, t.name FROM tags t
           JOIN bookmark_tags bt ON bt.tag_id = t.id
           WHERE bt.bookmark_id IN (${placeholders}) ORDER BY t.name`
        )
        .all(...ids);
      const tagMap = new Map<string, string[]>();
      for (const tr of tagRows) {
        const list = tagMap.get(tr.bookmark_id) ?? [];
        list.push(tr.name);
        tagMap.set(tr.bookmark_id, list);
      }
      for (const item of results) {
        item.tags = tagMap.get(item.id) ?? [];
      }
    }

    return results;
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private attachTagsAndSnippet(
    rows: BookmarkRow[],
    ftsRows: Array<{ id: string; snippet: string; rank: number }> | null
  ): SearchResultItem[] {
    const items: SearchResultItem[] = rows.map((r) => ({
      ...r,
      tags: [],
      snippet: null,
      rank: null,
    }));

    if (ftsRows) {
      const snippetMap = new Map(ftsRows.map((r) => [r.id, { snippet: r.snippet, rank: r.rank }]));
      for (const item of items) {
        const s = snippetMap.get(item.id);
        if (s) {
          item.snippet = s.snippet;
          item.rank = s.rank;
        }
      }
    }

    if (rows.length === 0) return items;

    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => "?").join(",");
    const tagRows = this.db
      .query<{ bookmark_id: string; name: string }, string[]>(
        `SELECT bt.bookmark_id, t.name FROM tags t
         JOIN bookmark_tags bt ON bt.tag_id = t.id
         WHERE bt.bookmark_id IN (${placeholders})
         ORDER BY t.name`
      )
      .all(...ids);

    const tagMap = new Map<string, string[]>();
    for (const tr of tagRows) {
      const list = tagMap.get(tr.bookmark_id) ?? [];
      list.push(tr.name);
      tagMap.set(tr.bookmark_id, list);
    }
    for (const item of items) {
      item.tags = tagMap.get(item.id) ?? [];
    }

    return items;
  }

  /** Structural (non-FTS) filter conditions shared by id listing and counting. */
  private buildFilterConditions(opts: SearchOptions): { conditions: string[]; params: (string | number)[] } {
    const conditions: string[] = ["b.is_archived = 0", "b.is_trashed = 0"];
    const params: (string | number)[] = [];

    appendTagFilterCondition(conditions, params, opts);
    if (opts.domain) { conditions.push("b.domain = ?"); params.push(opts.domain); }
    appendCategoryFilterCondition(conditions, params, opts);
    if (opts.date_from) { conditions.push("b.created_at >= ?"); params.push(normalizeDateLowerBound(opts.date_from)); }
    if (opts.date_to)   { conditions.push("b.created_at <= ?"); params.push(normalizeDateUpperBound(opts.date_to)); }
    if (opts.read_later !== undefined) { conditions.push("b.read_later = ?"); params.push(opts.read_later); }
    appendBookmarkParityFilterConditions(conditions, params, opts);
    return { conditions, params };
  }

  /** Return a Set of bookmark IDs that pass the structural filters (not archived, tag, domain, etc). */
  private getFilteredBookmarkIds(opts: SearchOptions): Set<string> {
    const { conditions, params } = this.buildFilterConditions(opts);
    const rows = this.db
      .query<{ id: string }, (string | number)[]>(
        `SELECT b.id FROM bookmarks b WHERE ${conditions.join(" AND ")}`
      )
      .all(...params);

    return new Set(rows.map((r) => r.id));
  }

  /** COUNT of filtered bookmarks that have an embedding for `model` — a cheap total for semantic search. */
  private countFilteredForModel(opts: SearchOptions, model: string): number {
    const { conditions, params } = this.buildFilterConditions(opts);
    return (
      this.db
        .query<{ count: number }, (string | number)[]>(
          `SELECT COUNT(*) AS count FROM bookmarks b
           JOIN embeddings e ON e.bookmark_id = b.id
           WHERE e.model = ? AND ${conditions.join(" AND ")}`
        )
        .get(model, ...params)?.count ?? 0
    );
  }

  /** Fetch BookmarkRow by IDs as a Map for O(1) lookup. */
  private fetchBookmarksByIds(ids: string[]): Map<string, BookmarkRow> {
    if (ids.length === 0) return new Map();
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .query<BookmarkRow, string[]>(
        `SELECT * FROM bookmarks WHERE id IN (${placeholders})`
      )
      .all(...ids);
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Get created_at timestamps for a set of bookmark IDs (for recency scoring). */
  private getBookmarkDates(ids: string[]): Map<string, number> {
    if (ids.length === 0) return new Map();
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .query<{ id: string; created_at: string }, string[]>(
        `SELECT id, created_at FROM bookmarks WHERE id IN (${placeholders})`
      )
      .all(...ids);
    return new Map(rows.map((r) => [r.id, new Date(r.created_at).getTime()]));
  }
}

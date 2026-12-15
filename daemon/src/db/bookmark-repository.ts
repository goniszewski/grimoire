import { Database } from "bun:sqlite";
import { BookmarkRow, BookmarkContentRow, TagRow, JobRow } from "./types.js";
import { deleteBookmarkMediaCacheSync } from "../media/bookmark-media.js";
import {
  appendBookmarkParityFilterConditions,
  appendCategoryFilterCondition,
  appendTagFilterCondition,
  buildBookmarkOrderBy,
  normalizeDateLowerBound,
  normalizeDateUpperBound,
} from "./bookmark-filters.js";
import type { BookmarkParityFilters, BookmarkSortOptions, BookmarkTagFilters } from "./bookmark-filters.js";

// ─── Query result shapes ──────────────────────────────────────────────────────

export interface BookmarkWithTags extends BookmarkRow {
  tags: string[]; // tag names
}

export interface BookmarkWithContent extends BookmarkWithTags {
  content: BookmarkContentRow | null;
}

export interface ListBookmarksOptions extends BookmarkParityFilters, BookmarkSortOptions, BookmarkTagFilters {
  limit: number;
  offset: number;
  domain?: string;
  category_id?: string;
  category?: string;
  date_from?: string;
  date_to?: string;
  read_later?: 0 | 1;
  /** When true, return only archived (non-trashed) bookmarks instead of active ones. */
  archived?: boolean;
}

export interface ExportBookmarkRow {
  id: string;
  url: string;
  title: string | null;
  summary: string | null;
  tags: string[];
  category: string | null;
  domain: string;
  is_pinned: 0 | 1;
  read_later: 0 | 1;
  opened_count: number;
  last_opened_at: string | null;
  created_at: string;
  is_archived: 0 | 1;
  read_at: string | null;
  notes: string | null;
}

export interface FilterOptions extends BookmarkParityFilters, BookmarkTagFilters {
  domain?: string;
  category_id?: string;
  category?: string;
  date_from?: string;
  date_to?: string;
  read_later?: 0 | 1;
}

export interface AggregateOptions {
  /**
   * Maximum tag rows and domain rows to return, each list capped independently.
   * Omitted: both lists are complete.
   */
  listLimit?: number;
}

export interface BookmarkAggregates {
  total: number;
  categories: Array<{ id: string; name: string; count: number }>;
  tags: Array<{ name: string; count: number }>;
  /** Distinct tags matching the filter context, before listLimit. */
  tags_total: number;
  tags_truncated: boolean;
  domains: Array<{ domain: string; count: number }>;
  /** Distinct domains matching the filter context, before listLimit. */
  domains_total: number;
  domains_truncated: boolean;
  read: { read: number; unread: number };
  pinned: { pinned: number; unpinned: number };
  read_later: { yes: number; no: number };
}

export interface ListResult {
  items: BookmarkWithTags[];
  total: number;
  limit: number;
  offset: number;
}

// ─── Repository ───────────────────────────────────────────────────────────────

export class BookmarkRepository {
  constructor(
    private db: Database,
    private options: { dataDir?: string } = {}
  ) {}

  /** Create a new bookmark record. Returns the inserted row. */
  create(url: string, title?: string, categoryId?: string | null): BookmarkRow {
    const domain = new URL(url).hostname;

    const row = this.db
      .query<BookmarkRow, [string, string, string | null, string | null]>(
        `INSERT INTO bookmarks (url, domain, title, category_id)
         VALUES (?, ?, ?, ?)
         RETURNING *`
      )
      .get(url, domain, title ?? null, categoryId ?? null);

    if (!row) throw new Error("Failed to insert bookmark");
    return row;
  }

  /** Find bookmark by ID (without content). Excludes trashed bookmarks. */
  findById(id: string): BookmarkWithTags | null {
    const bookmark = this.db
      .query<BookmarkRow, [string]>("SELECT * FROM bookmarks WHERE id = ? AND is_trashed = 0")
      .get(id);
    if (!bookmark) return null;
    return { ...bookmark, tags: this.getTagNames(id) };
  }

  /** Find bookmark by URL. */
  findByUrl(url: string): BookmarkRow | null {
    return (
      this.db
        .query<BookmarkRow, [string]>("SELECT * FROM bookmarks WHERE url = ?")
        .get(url) ?? null
    );
  }

  /** Find bookmarks by URL, including archived and trashed rows. */
  findByUrls(urls: string[]): BookmarkRow[] {
    const uniqueUrls = [...new Set(urls)];
    if (uniqueUrls.length === 0) return [];

    const rows: BookmarkRow[] = [];
    const chunkSize = 900;
    for (let i = 0; i < uniqueUrls.length; i += chunkSize) {
      const chunk = uniqueUrls.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      rows.push(
        ...this.db
          .query<BookmarkRow, string[]>(`SELECT * FROM bookmarks WHERE url IN (${placeholders})`)
          .all(...chunk)
      );
    }
    return rows;
  }

  /** Find bookmark with full content. */
  findByIdWithContent(id: string): BookmarkWithContent | null {
    const bookmark = this.findById(id);
    if (!bookmark) return null;

    const content =
      this.db
        .query<BookmarkContentRow, [string]>(
          "SELECT * FROM bookmark_content WHERE bookmark_id = ?"
        )
        .get(id) ?? null;

    return { ...bookmark, content };
  }

  /** Paginated list with optional filters. */
  list(opts: ListBookmarksOptions): ListResult {
    const { where, params } = this.buildBookmarkWhere(opts);
    const orderBy = buildBookmarkOrderBy(
      opts,
      "b.is_pinned DESC, b.created_at DESC, b.id ASC"
    );

    const total =
      this.db
        .query<{ count: number }, (string | number)[]>(
          `SELECT COUNT(*) AS count FROM bookmarks b ${where}`
        )
        .get(...params)?.count ?? 0;

    const rows = this.db
      .query<BookmarkRow, (string | number)[]>(
        `SELECT b.* FROM bookmarks b ${where}
         ORDER BY ${orderBy}
         LIMIT ? OFFSET ?`
      )
      .all(...params, opts.limit, opts.offset);

    // Fetch all tags for this page in a single query to avoid N+1
    const items: BookmarkWithTags[] = rows.map((r) => ({ ...r, tags: [] }));
    if (rows.length > 0) {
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
    }

    return { items, total, limit: opts.limit, offset: opts.offset };
  }

  /** Export all active bookmarks (not archived, not trashed) with optional filters. */
  exportAll(filters: FilterOptions = {}): ExportBookmarkRow[] {
    const { where, params } = this.buildBookmarkWhere(filters);

    const rows = this.db
      .query<
        BookmarkRow & { category_name: string | null; summary: string | null },
        (string | number)[]
      >(
        `SELECT b.*, c.name AS category_name,
                (SELECT bc.summary FROM bookmark_content bc WHERE bc.bookmark_id = b.id) AS summary
         FROM bookmarks b
         LEFT JOIN categories c ON c.id = b.category_id
         ${where}
         ORDER BY b.created_at DESC`
      )
      .all(...params);

    if (rows.length === 0) return [];

    const ids = rows.map((r) => r.id);
    // Chunk the IN (...) list: SQLite caps bound variables (~32766), so one
    // giant placeholder list fails on large libraries (same cap as listTrashed).
    const tagRows: { bookmark_id: string; name: string }[] = [];
    for (let i = 0; i < ids.length; i += 900) {
      const chunk = ids.slice(i, i + 900);
      const placeholders = chunk.map(() => "?").join(",");
      tagRows.push(
        ...this.db
          .query<{ bookmark_id: string; name: string }, string[]>(
            `SELECT bt.bookmark_id, t.name FROM tags t
             JOIN bookmark_tags bt ON bt.tag_id = t.id
             WHERE bt.bookmark_id IN (${placeholders})
             ORDER BY t.name`
          )
          .all(...chunk)
      );
    }

    const tagMap = new Map<string, string[]>();
    for (const tr of tagRows) {
      const list = tagMap.get(tr.bookmark_id) ?? [];
      list.push(tr.name);
      tagMap.set(tr.bookmark_id, list);
    }

    return rows.map((r) => ({
      id: r.id,
      url: r.url,
      title: r.title,
      summary: r.summary,
      tags: tagMap.get(r.id) ?? [],
      category: r.category_name,
      domain: r.domain,
      is_pinned: r.is_pinned,
      read_later: r.read_later,
      opened_count: r.opened_count,
      last_opened_at: r.last_opened_at,
      created_at: r.created_at,
      is_archived: r.is_archived,
      read_at: r.read_at,
      notes: r.notes,
    }));
  }

  /** Aggregate active-library counts under the same filter context as bookmark listing. */
  aggregates(filters: FilterOptions = {}, options: AggregateOptions = {}): BookmarkAggregates {
    const { where, params } = this.buildBookmarkWhere(filters);
    // SQLite treats a negative LIMIT as no limit.
    const limit =
      options.listLimit !== undefined && Number.isFinite(options.listLimit)
        ? Math.max(Math.trunc(options.listLimit), 1)
        : -1;

    const summary = this.db
      .query<
        {
          total: number;
          read_count: number | null;
          unread_count: number | null;
          pinned_count: number | null;
          unpinned_count: number | null;
          read_later_yes_count: number | null;
          read_later_no_count: number | null;
        },
        (string | number)[]
      >(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN b.read_at IS NOT NULL THEN 1 ELSE 0 END) AS read_count,
           SUM(CASE WHEN b.read_at IS NULL THEN 1 ELSE 0 END) AS unread_count,
           SUM(CASE WHEN b.is_pinned = 1 THEN 1 ELSE 0 END) AS pinned_count,
           SUM(CASE WHEN b.is_pinned = 0 THEN 1 ELSE 0 END) AS unpinned_count,
           SUM(CASE WHEN b.read_later = 1 THEN 1 ELSE 0 END) AS read_later_yes_count,
           SUM(CASE WHEN b.read_later = 0 THEN 1 ELSE 0 END) AS read_later_no_count
         FROM bookmarks b ${where}`
      )
      .get(...params);

    const categories = this.db
      .query<{ id: string; name: string; count: number }, (string | number)[]>(
        `SELECT c.id, c.name, COUNT(b.id) AS count
         FROM bookmarks b
         JOIN categories c ON c.id = b.category_id
         ${where}
         GROUP BY c.id, c.name
         ORDER BY count DESC, c.name ASC`
      )
      .all(...params);

    // Drive from bookmarks into the (bookmark_id, tag_id) primary key: one covering
    // lookup per matching bookmark is ~3x cheaper than probing bookmarks by TEXT id
    // for every bookmark_tags row. COUNT(*) OVER () reports the uncapped list size.
    const tagRows = this.db
      .query<{ name: string; count: number; total: number }, (string | number)[]>(
        `SELECT t.name, x.count, COUNT(*) OVER () AS total
         FROM (
           SELECT bt.tag_id, COUNT(*) AS count
           FROM bookmarks b
           CROSS JOIN bookmark_tags bt ON bt.bookmark_id = b.id
           ${where}
           GROUP BY bt.tag_id
         ) x
         JOIN tags t ON t.id = x.tag_id
         ORDER BY x.count DESC, t.name ASC
         LIMIT ?`
      )
      .all(...params, limit);

    const domainRows = this.db
      .query<{ domain: string; count: number; total: number }, (string | number)[]>(
        `SELECT b.domain, COUNT(*) AS count, COUNT(*) OVER () AS total
         FROM bookmarks b
         ${where}
         GROUP BY b.domain
         ORDER BY count DESC, b.domain ASC
         LIMIT ?`
      )
      .all(...params, limit);

    const tagsTotal = tagRows[0]?.total ?? 0;
    const domainsTotal = domainRows[0]?.total ?? 0;

    return {
      total: summary?.total ?? 0,
      categories,
      tags: tagRows.map(({ name, count }) => ({ name, count })),
      tags_total: tagsTotal,
      tags_truncated: tagsTotal > tagRows.length,
      domains: domainRows.map(({ domain, count }) => ({ domain, count })),
      domains_total: domainsTotal,
      domains_truncated: domainsTotal > domainRows.length,
      read: {
        read: summary?.read_count ?? 0,
        unread: summary?.unread_count ?? 0,
      },
      pinned: {
        pinned: summary?.pinned_count ?? 0,
        unpinned: summary?.unpinned_count ?? 0,
      },
      read_later: {
        yes: summary?.read_later_yes_count ?? 0,
        no: summary?.read_later_no_count ?? 0,
      },
    };
  }

  /** Partial update: title, tags, category_id, is_pinned, read_later, is_archived, read_at, notes. */
  update(
    id: string,
    patch: {
      title?: string | null;
      category_id?: string | null;
      tags?: string[];
      is_pinned?: 0 | 1;
      read_later?: 0 | 1;
      is_archived?: 0 | 1;
      read_at?: string | null;
      notes?: string | null;
    }
  ): BookmarkWithTags | null {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];

    if ("title" in patch) {
      sets.push("title = ?");
      params.push(patch.title ?? null);
    }
    if ("category_id" in patch) {
      sets.push("category_id = ?");
      params.push(patch.category_id ?? null);
    }
    if ("is_pinned" in patch) {
      sets.push("is_pinned = ?");
      params.push(patch.is_pinned!);
    }
    if ("read_later" in patch) {
      sets.push("read_later = ?");
      params.push(patch.read_later!);
    }
    if ("is_archived" in patch) {
      sets.push("is_archived = ?");
      params.push(patch.is_archived!);
    }
    if ("read_at" in patch) {
      sets.push("read_at = ?");
      params.push(patch.read_at ?? null);
    }
    if ("notes" in patch) {
      sets.push("notes = ?");
      params.push(patch.notes ?? null);
    }

    this.db.transaction(() => {
      if (sets.length) {
        const info = this.db
          .query(`UPDATE bookmarks SET ${sets.join(", ")} WHERE id = ? AND is_trashed = 0`)
          .run(...params, id);
        // If no rows were updated the bookmark is trashed or missing — skip all writes.
        if (info.changes === 0) return;
      } else if (patch.tags !== undefined) {
        // Tags-only patch: verify the bookmark exists and isn't trashed before writing.
        const exists = this.db
          .query<{ id: string }, [string]>("SELECT id FROM bookmarks WHERE id = ? AND is_trashed = 0")
          .get(id);
        if (!exists) return;
      }

      if (patch.tags !== undefined) {
        this.setTags(id, patch.tags!);
      }
    })();

    return this.findById(id);
  }

  /** Merge an imported duplicate into an existing row, optionally restoring it first. */
  mergeImportDuplicate(
    id: string,
    patch: {
      tags?: string[];
      category_id?: string | null;
      notes?: string | null;
      /** Clear trash only — matches `restore()`. Does not change archive state. */
      restore?: boolean;
      /** Explicitly return an archived row to the active library (browser import). */
      unarchive?: boolean;
    }
  ): BookmarkWithTags | null {
    const existing = this.db
      .query<BookmarkRow, [string]>("SELECT * FROM bookmarks WHERE id = ?")
      .get(id);
    if (!existing) return null;

    this.db.transaction(() => {
      const sets: string[] = [];
      const params: (string | number | null)[] = [];

      if (patch.category_id !== undefined && patch.category_id !== null) {
        sets.push("category_id = ?");
        params.push(patch.category_id);
      }

      if (patch.restore) {
        sets.push("is_trashed = 0", "trashed_at = NULL");
      }
      if (patch.unarchive) {
        sets.push("is_archived = 0");
      }

      if (typeof patch.notes === "string" && patch.notes.trim()) {
        const importedNotes = patch.notes.trim();
        const existingNotes = existing.notes?.trim() ?? "";
        const mergedNotes = existingNotes
          ? existingNotes.includes(importedNotes)
            ? existingNotes
            : `${existingNotes}\n\n${importedNotes}`
          : importedNotes;
        sets.push("notes = ?");
        params.push(mergedNotes);
      }

      if (sets.length > 0) {
        this.db.query(`UPDATE bookmarks SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
      }

      if (patch.tags !== undefined) {
        const mergedTags = [...new Set([...this.getTagNames(id), ...patch.tags])];
        this.setTags(id, mergedTags);
      }
    })();

    return this.findById(id);
  }

  /** Record a user-triggered open. Includes archived and trashed bookmarks so every visible open action is counted. */
  recordOpen(id: string): BookmarkWithTags | null {
    const updated = this.db
      .query<BookmarkRow, [string]>(
        `UPDATE bookmarks
         SET opened_count = opened_count + 1,
             last_opened_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = ?
         RETURNING *`
      )
      .get(id);

    if (!updated) return null;
    return { ...updated, tags: this.getTagNames(id) };
  }

  /** Soft delete: mark as trashed (hidden from all views, including archive). */
  softDelete(id: string): boolean {
    const info = this.db.run(
      "UPDATE bookmarks SET is_trashed = 1, trashed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ? AND is_trashed = 0",
      [id]
    );
    return info.changes > 0;
  }

  /** Restore a trashed bookmark back to the active library. */
  restore(id: string): boolean {
    const info = this.db.run(
      "UPDATE bookmarks SET is_trashed = 0, trashed_at = NULL WHERE id = ? AND is_trashed = 1",
      [id]
    );
    return info.changes > 0;
  }

  /** Hard-delete a trashed bookmark immediately. Only operates on bookmarks already in trash. */
  permanentDelete(id: string): boolean {
    const trashed = this.db
      .query<{ id: string }, [string]>("SELECT id FROM bookmarks WHERE id = ? AND is_trashed = 1")
      .get(id);
    if (!trashed) return false;

    if (this.options.dataDir) {
      deleteBookmarkMediaCacheSync(this.db, this.options.dataDir, [id]);
    }
    const info = this.db.run("DELETE FROM bookmarks WHERE id = ? AND is_trashed = 1", [id]);
    return info.changes > 0;
  }

  /** Number of bookmarks currently in the trash. */
  countTrashed(): number {
    return (
      this.db
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM bookmarks WHERE is_trashed = 1")
        .get()?.count ?? 0
    );
  }

  /** List trashed bookmarks, ordered by trashed_at desc. Capped at 500 rows per call. */
  listTrashed(limit = 500, offset = 0): BookmarkWithTags[] {
    const rows = this.db
      .query<BookmarkRow, [number, number]>(
        "SELECT * FROM bookmarks WHERE is_trashed = 1 ORDER BY trashed_at DESC, created_at DESC, id ASC LIMIT ? OFFSET ?"
      )
      .all(limit, offset);

    if (rows.length === 0) return [];

    // Chunk IDs to avoid exceeding SQLite's SQLITE_LIMIT_VARIABLE_NUMBER (999 by default).
    const ids = rows.map((r) => r.id);
    const CHUNK = 900;
    const tagMap = new Map<string, string[]>();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => "?").join(",");
      const tagRows = this.db
        .query<{ bookmark_id: string; name: string }, string[]>(
          `SELECT bt.bookmark_id, t.name FROM tags t
           JOIN bookmark_tags bt ON bt.tag_id = t.id
           WHERE bt.bookmark_id IN (${placeholders})
           ORDER BY t.name`
        )
        .all(...chunk);
      for (const tr of tagRows) {
        const list = tagMap.get(tr.bookmark_id) ?? [];
        list.push(tr.name);
        tagMap.set(tr.bookmark_id, list);
      }
    }

    return rows.map((r) => ({ ...r, tags: tagMap.get(r.id) ?? [] }));
  }

  /** Hard-delete all trashed bookmarks older than the given number of days. Returns count deleted. */
  purgeExpired(days = 30): number {
    if (days < 1) throw new Error("days must be at least 1");
    const modifier = `-${days} days`;
    const expiredIds = this.options.dataDir
      ? this.db
          .query<{ id: string }, [string]>(
            `SELECT id FROM bookmarks
             WHERE is_trashed = 1
               AND trashed_at IS NOT NULL
               AND trashed_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)`
          )
          .all(modifier)
          .map((row) => row.id)
      : [];
    if (this.options.dataDir && expiredIds.length > 0) {
      deleteBookmarkMediaCacheSync(this.db, this.options.dataDir, expiredIds);
    }
    const info = this.db.run(
      `DELETE FROM bookmarks
       WHERE is_trashed = 1
         AND trashed_at IS NOT NULL
         AND trashed_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)`,
      [modifier]
    );
    return info.changes;
  }

  /**
   * Upsert a tag by name (case-insensitive) and link it to a bookmark.
   * Names are trimmed; blank names are ignored.
   */
  addTag(bookmarkId: string, tagName: string): void {
    const normalised = tagName.trim().toLowerCase();
    if (!normalised) return;
    // INSERT OR IGNORE ensures we never duplicate; RETURNING gives us the id
    // whether the row is new or already existed (SELECT fallback handles the
    // case where INSERT was a no-op and nothing is returned).
    const inserted = this.db
      .query<TagRow, [string]>(
        `INSERT OR IGNORE INTO tags (name) VALUES (?) RETURNING *`
      )
      .get(normalised);
    const tag =
      inserted ??
      this.db
        .query<TagRow, [string]>("SELECT * FROM tags WHERE name = ? COLLATE NOCASE")
        .get(normalised);
    if (!tag) return;
    this.db.run(
      `INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id) VALUES (?, ?)`,
      [bookmarkId, tag.id]
    );
  }

  /** Replace all tags for a bookmark. Runs in a transaction. */
  setTags(bookmarkId: string, tagNames: string[]): void {
    this.db.transaction(() => {
      this.db
        .query("DELETE FROM bookmark_tags WHERE bookmark_id = ?")
        .run(bookmarkId);
      for (const name of tagNames) {
        this.addTag(bookmarkId, name);
      }
    })();
  }

  /** Get pipeline job status for a bookmark (most recent job). */
  getPipelineStatus(bookmarkId: string): JobRow | null {
    return (
      this.db
        .query<JobRow, [string]>(
          `SELECT * FROM jobs WHERE json_extract(payload, '$.bookmarkId') = ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(bookmarkId) ?? null
    );
  }

  /** List all domains with bookmark counts, ordered by count desc. */
  listDomains(): { domain: string; count: number }[] {
    return this.db
      .query<{ domain: string; count: number }, []>(
        `SELECT domain, COUNT(*) AS count
         FROM bookmarks
         WHERE is_archived = 0 AND is_trashed = 0
         GROUP BY domain
         ORDER BY count DESC, domain ASC`
      )
      .all();
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private buildBookmarkWhere(filters: FilterOptions & { archived?: boolean } = {}): {
    where: string;
    params: (string | number)[];
  } {
    const conditions: string[] = [
      "b.is_trashed = 0",
      filters.archived ? "b.is_archived = 1" : "b.is_archived = 0",
    ];
    const params: (string | number)[] = [];

    appendTagFilterCondition(conditions, params, filters);
    if (filters.domain) {
      conditions.push("b.domain = ?");
      params.push(filters.domain);
    }
    appendCategoryFilterCondition(conditions, params, filters);
    if (filters.date_from) {
      conditions.push("b.created_at >= ?");
      params.push(normalizeDateLowerBound(filters.date_from));
    }
    if (filters.date_to) {
      conditions.push("b.created_at <= ?");
      params.push(normalizeDateUpperBound(filters.date_to));
    }
    if (filters.read_later !== undefined) {
      conditions.push("b.read_later = ?");
      params.push(filters.read_later);
    }
    appendBookmarkParityFilterConditions(conditions, params, filters);

    return {
      where: `WHERE ${conditions.join(" AND ")}`,
      params,
    };
  }

  private getTagNames(bookmarkId: string): string[] {
    return this.db
      .query<{ name: string }, [string]>(
        `SELECT t.name FROM tags t
         JOIN bookmark_tags bt ON bt.tag_id = t.id
         WHERE bt.bookmark_id = ?
         ORDER BY t.name`
      )
      .all(bookmarkId)
      .map((r) => r.name);
  }
}

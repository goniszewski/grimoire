import { Database } from "bun:sqlite";
import { AgentSuggestionRow, SuggestionStatus } from "./types.js";

// ─── Suggestion types ─────────────────────────────────────────────────────────

export type SuggestionType =
  | "new_subcategory"
  | "merge_categories"
  | "duplicate_bookmark";

export interface Suggestion {
  id: string;
  bookmarkId: string | null;
  type: SuggestionType;
  /** Human-readable description of the suggestion. */
  value: string;
  /** Structured context: affected bookmark/category IDs. */
  metadata: Record<string, unknown>;
  confidence: number | null;
  status: SuggestionStatus;
  created_at: string;
  resolved_at: string | null;
}

// ─── Repository ───────────────────────────────────────────────────────────────

function toSuggestion(row: AgentSuggestionRow): Suggestion {
  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(row.metadata) as Record<string, unknown>;
  } catch {
    // Keep malformed metadata from breaking suggestion listing.
  }

  return {
    id: row.id,
    bookmarkId: row.bookmark_id,
    type: row.type as SuggestionType,
    value: row.value,
    metadata,
    confidence: row.confidence,
    status: row.status,
    created_at: row.created_at,
    resolved_at: row.resolved_at,
  };
}

export class SuggestionRepository {
  constructor(private db: Database) {}

  /** List all pending suggestions, newest first. */
  listPending(): Suggestion[] {
    const rows = this.db
      .query<AgentSuggestionRow, []>(
        `SELECT * FROM agent_suggestions
         WHERE status = 'pending'
         ORDER BY created_at DESC`
      )
      .all();
    return rows.map(toSuggestion);
  }

  /** Count pending suggestions. */
  countPending(): number {
    return (
      this.db
        .query<{ count: number }, []>(
          "SELECT COUNT(*) AS count FROM agent_suggestions WHERE status = 'pending'"
        )
        .get()?.count ?? 0
    );
  }

  findById(id: string): Suggestion | null {
    const row = this.db
      .query<AgentSuggestionRow, [string]>(
        "SELECT * FROM agent_suggestions WHERE id = ?"
      )
      .get(id);
    return row ? toSuggestion(row) : null;
  }

  insert(
    type: SuggestionType,
    value: string,
    metadata: Record<string, unknown> = {},
    confidence: number | null = null,
    bookmarkId?: string | null
  ): Suggestion {
    const row = this.db
      .query<AgentSuggestionRow, [string, string | null, string, number | null, string]>(
        `INSERT INTO agent_suggestions (type, bookmark_id, value, confidence, metadata)
         VALUES (?, ?, ?, ?, ?)
         RETURNING *`
      )
      .get(type, bookmarkId ?? null, value, confidence, JSON.stringify(metadata));

    if (!row) throw new Error("Failed to insert suggestion");
    return toSuggestion(row);
  }

  /** Mark a suggestion accepted and record resolution time. */
  accept(id: string): Suggestion | null {
    this.db.run(
      `UPDATE agent_suggestions
       SET status = 'accepted', resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE id = ? AND status = 'pending'`,
      [id]
    );
    return this.findById(id);
  }

  /** Mark a suggestion rejected and record resolution time. */
  reject(id: string): Suggestion | null {
    this.db.run(
      `UPDATE agent_suggestions
       SET status = 'rejected', resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE id = ? AND status = 'pending'`,
      [id]
    );
    return this.findById(id);
  }

  /** Whether this bookmark pair was ever suggested as a duplicate, in any status. */
  hasDuplicatePair(idA: string, idB: string): boolean {
    const row = this.db
      .query<{ found: number }, [string, string, string, string]>(
        `SELECT 1 AS found
         FROM (
           SELECT CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END AS meta
           FROM agent_suggestions
           WHERE type = 'duplicate_bookmark'
         )
         WHERE (json_extract(meta, '$.bookmarkIdA') = ? AND json_extract(meta, '$.bookmarkIdB') = ?)
            OR (json_extract(meta, '$.bookmarkIdA') = ? AND json_extract(meta, '$.bookmarkIdB') = ?)
         LIMIT 1`
      )
      .get(idA, idB, idB, idA);
    return !!row;
  }

  /**
   * Whether this category pair was ever suggested for merging, in any status and
   * in either order. Accepted and rejected reviews are final, so a rejected pair
   * is neither re-suggested nor auto-merged on later agent runs.
   */
  hasCategoryMergePair(idA: string, idB: string): boolean {
    const row = this.db
      .query<{ found: number }, [string, string, string, string]>(
        `SELECT 1 AS found
         FROM (
           SELECT CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END AS meta
           FROM agent_suggestions
           WHERE type = 'merge_categories'
         )
         WHERE (json_extract(meta, '$.categoryIdA') = ? AND json_extract(meta, '$.categoryIdB') = ?)
            OR (json_extract(meta, '$.categoryIdA') = ? AND json_extract(meta, '$.categoryIdB') = ?)
         LIMIT 1`
      )
      .get(idA, idB, idB, idA);
    return !!row;
  }

  /**
   * Check whether an equivalent pending suggestion already exists.
   * Prevents the agent from flooding the queue with duplicates across runs.
   *
   * Falls back to exact `value` string comparison so callers that don't supply
   * `metadata` still work. When `metadata` is provided, the check uses the
   * structured JSON payload which is more robust against title changes.
   */
  hasPending(type: SuggestionType, value: string, metadata?: Record<string, unknown>): boolean {
    // If we have structured metadata, prefer matching by it over the human-readable value.
    if (metadata && Object.keys(metadata).length > 0) {
      const rows = this.db
        .query<{ metadata: string }, [string]>(
          `SELECT metadata FROM agent_suggestions
           WHERE type = ? AND status = 'pending'`
        )
        .all(type);

      let anyParseable = false;
      for (const row of rows) {
        try {
          const stored = JSON.parse(row.metadata) as Record<string, unknown>;
          anyParseable = true;
          // Check that every key in the provided metadata matches the stored value.
          const allMatch = Object.entries(metadata).every(
            ([k, v]) => JSON.stringify(stored[k]) === JSON.stringify(v)
          );
          if (allMatch) return true;
        } catch {
          // unparseable stored metadata — skip this row
        }
      }
      // If every stored row had corrupt metadata we couldn't compare, fall
      // through to the value-string check so we don't produce duplicates.
      if (!anyParseable && rows.length > 0) {
        const row = this.db
          .query<{ c: number }, [string, string]>(
            `SELECT COUNT(*) AS c FROM agent_suggestions
             WHERE type = ? AND value = ? AND status = 'pending'`
          )
          .get(type, value);
        return (row?.c ?? 0) > 0;
      }
      return false;
    }

    const row = this.db
      .query<{ c: number }, [string, string]>(
        `SELECT COUNT(*) AS c FROM agent_suggestions
         WHERE type = ? AND value = ? AND status = 'pending'`
      )
      .get(type, value);
    return (row?.c ?? 0) > 0;
  }
}

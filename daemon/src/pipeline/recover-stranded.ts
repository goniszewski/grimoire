import { Database } from "bun:sqlite";
import type { JobQueue } from "../queue.js";

/**
 * Recover bookmarks stranded by a crash between create and job enqueue: still
 * 'saved' with no ingest/reprocess job at all.
 *
 * A finished or failed job counts. Re-queuing those on every start would hand
 * an exhausted or crashing job a new retry budget. Job retention keeps each
 * bookmark's newest ingest/reprocess job, so pruning does not bring one back.
 */
export function recoverStrandedBookmarks(db: Database, queue: JobQueue): number {
  const stranded = db
    .query<{ id: string; url: string; migrated: number }, []>(
      `SELECT b.id, b.url,
              EXISTS (
                SELECT 1 FROM bookmark_provenance p
                WHERE p.bookmark_id = b.id AND p.source = 'legacy-v05'
              ) AS migrated
       FROM bookmarks b
       WHERE b.status = 'saved'
         AND NOT EXISTS (
           SELECT 1 FROM jobs j
           WHERE json_extract(j.payload, '$.bookmarkId') = b.id
             AND j.type IN ('ingest', 'reprocess')
         )`
    )
    .all();
  for (const row of stranded) {
    queue.enqueue("ingest", {
      bookmarkId: row.id,
      url: row.url,
      // As the v0.5 migration enqueues it: fetching may only fill blanks.
      ...(row.migrated ? { preserveExistingContent: true } : {}),
    });
  }
  return stranded.length;
}

import type { Database } from "bun:sqlite";

/** Finished jobs older than this are pruned by the daily retention task. */
export const JOB_RETENTION_DAYS = 30;

/** Rows examined (by rowid range) per delete transaction. */
export const JOB_RETENTION_BATCH_SIZE = 1_000;

export interface PruneFinishedJobsOptions {
  retentionDays?: number;
  batchSize?: number;
  now?: () => Date;
  /** Awaited between batches so a large prune does not monopolise the event loop. */
  yieldBetweenBatches?: () => Promise<void>;
  /**
   * Checked before every batch. Once aborted the prune stops and returns what
   * it deleted so far, so shutdown does not wait for a large backlog and a
   * restore that closes the database handle is not met by another batch.
   */
  signal?: AbortSignal;
}

export interface PruneFinishedJobsResult {
  deleted: number;
  batches: number;
  /** True when the signal stopped the prune before the whole table was walked. */
  stopped: boolean;
}

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/*
 * A job may be deleted when it is terminal (done/failed), finished before the
 * cutoff and, if it belongs to a still-existing bookmark, it is not that
 * bookmark's latest job. "Latest" is kept in two senses because readers differ:
 * the status endpoint takes the newest job of any type, the reprocess
 * "failed only" scan the newest ingest/reprocess job. Ties on created_at are
 * all kept, so ORDER BY created_at DESC LIMIT 1 can never pick another row.
 * Pending and running jobs are never touched.
 *
 * The json_extract expressions match idx_jobs_bookmark_created (0023) so the
 * "newer job" probe is an index seek. Unary + strips column affinity the same
 * way the reprocess query does.
 */
export const JOB_RETENTION_DELETE_SQL = `
  DELETE FROM jobs
  WHERE rowid IN (
    SELECT j.rowid
    FROM jobs j
    WHERE j.rowid > ?1 AND j.rowid <= ?2
      AND j.status IN ('done', 'failed')
      AND COALESCE(j.finished_at, j.created_at) < ?3
      AND (
        json_extract(j.payload, '$.bookmarkId') IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM bookmarks b WHERE b.id = json_extract(j.payload, '$.bookmarkId')
        )
        OR EXISTS (
          SELECT 1
          FROM jobs n
          WHERE json_extract(n.payload, '$.bookmarkId') = +json_extract(j.payload, '$.bookmarkId')
            AND n.created_at > j.created_at
            AND (
              n.type IN ('ingest', 'reprocess')
              OR j.type NOT IN ('ingest', 'reprocess')
            )
        )
      )
  )
`;

/**
 * Delete finished jobs past the retention window in rowid-keyed batches, each
 * in its own transaction. Walking rowid ranges (instead of re-querying "the
 * next N candidates") keeps every batch O(batchSize) even when most old rows
 * must be kept, so a million-row table is processed in bounded slices.
 */
export async function pruneFinishedJobs(
  db: Database,
  options: PruneFinishedJobsOptions = {}
): Promise<PruneFinishedJobsResult> {
  const signal = options.signal;
  if (signal?.aborted) return { deleted: 0, batches: 0, stopped: true };
  const retentionDays = options.retentionDays ?? JOB_RETENTION_DAYS;
  if (!(retentionDays >= 1)) throw new Error("retentionDays must be at least 1");
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? JOB_RETENTION_BATCH_SIZE));
  const now = options.now ?? (() => new Date());
  const pause = options.yieldBetweenBatches ?? yieldToEventLoop;

  const cutoff = new Date(now().getTime() - retentionDays * 24 * 60 * 60_000).toISOString();
  // Rows inserted after this point are newer than the cutoff anyway.
  const maxRowid =
    db.query<{ max: number | null }, []>("SELECT MAX(rowid) AS max FROM jobs").get()?.max ?? 0;
  const upperBoundQuery = db.query<{ hi: number | null }, [number, number]>(
    `SELECT MAX(rowid) AS hi FROM (
       SELECT rowid FROM jobs WHERE rowid > ? ORDER BY rowid LIMIT ?
     )`
  );
  const deleteBatch = db.prepare<unknown, [number, number, string]>(JOB_RETENTION_DELETE_SQL);
  const runBatch = db.transaction((lo: number, hi: number): number => {
    return deleteBatch.run(lo, hi, cutoff).changes;
  });

  let deleted = 0;
  let batches = 0;
  let lo = 0;
  while (lo < maxRowid) {
    if (signal?.aborted) return { deleted, batches, stopped: true };
    const hi = Math.min(upperBoundQuery.get(lo, batchSize)?.hi ?? maxRowid, maxRowid);
    if (hi <= lo) break;
    deleted += runBatch(lo, hi);
    batches++;
    lo = hi;
    if (lo < maxRowid) await pause();
  }
  return { deleted, batches, stopped: false };
}

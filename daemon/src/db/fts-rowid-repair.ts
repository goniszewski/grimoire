import type { Database } from "bun:sqlite";
import { log } from "../logger.js";

/**
 * Next free bookmarks_fts rowid, as a scalar SQL expression.
 *
 * It is above every mapped rowid and above every FTS row, mapped or not. An
 * older release writes FTS rows with DELETE + INSERT without a rowid, so after
 * a rollback an unmapped row can sit right above the highest mapped rowid.
 * Allocating from the mapping alone would then collide with it on every
 * insert. MAX(fts_rowid) on the INTEGER PRIMARY KEY and the descending rowid
 * scan on FTS5 both stop at the first row.
 */
export const NEXT_BOOKMARK_FTS_ROWID_SQL = `(MAX(
  COALESCE((SELECT MAX(fts_rowid) FROM bookmark_fts_rowid), 0),
  COALESCE((SELECT rowid FROM bookmarks_fts ORDER BY rowid DESC LIMIT 1), 0)
) + 1)`;

/**
 * Rebuild bookmark_fts_rowid from bookmarks_fts and fill the gaps.
 *
 * Same logic as the backfill in migration 0026 (keep the two in sync while
 * 0026 is unreleased):
 * - a bookmark with exactly one FTS row keeps that row verbatim, so indexed
 *   text and search results stay the same;
 * - FTS rows of deleted bookmarks are removed;
 * - a bookmark with several FTS rows loses all of them and, like a bookmark
 *   with none, gets one row built from its current data the way the pipeline
 *   builds it (summary mirrors combineFtsSummary() in lib/fts-summary.ts;
 *   title falls back to url, as in the pipeline; content falls back to title,
 *   then url, like the pipeline's failed-extract path).
 *
 * New rowids are above every remaining FTS rowid, because every remaining FTS
 * row is in the mapping by then. Run inside a transaction.
 */
export const REBUILD_BOOKMARK_FTS_MAPPING_SQL = `
DELETE FROM bookmark_fts_rowid;

INSERT INTO bookmark_fts_rowid (fts_rowid, bookmark_id)
SELECT MIN(f.rowid), f.bookmark_id
FROM bookmarks_fts f
WHERE f.bookmark_id IN (SELECT id FROM bookmarks)
GROUP BY f.bookmark_id
HAVING COUNT(*) = 1;

DELETE FROM bookmarks_fts
WHERE rowid NOT IN (SELECT fts_rowid FROM bookmark_fts_rowid);

DROP TABLE IF EXISTS temp._fts_rowid_rebuild;
CREATE TEMP TABLE _fts_rowid_rebuild AS
SELECT id AS bookmark_id FROM bookmarks
WHERE id NOT IN (SELECT bookmark_id FROM bookmark_fts_rowid)
ORDER BY rowid;

INSERT INTO bookmark_fts_rowid (bookmark_id)
SELECT bookmark_id FROM temp._fts_rowid_rebuild;

INSERT INTO bookmarks_fts (rowid, bookmark_id, title, summary, tags, content)
SELECT
  m.fts_rowid,
  src.id,
  src.title,
  CASE
    WHEN src.d = '' THEN src.s
    WHEN src.s = '' THEN src.d
    WHEN instr(src.s, src.d) > 0 THEN src.s
    WHEN instr(src.d, src.s) > 0 THEN src.d
    ELSE src.d || ' ' || src.s
  END,
  src.tags,
  src.content
FROM (
  SELECT
    b.id AS id,
    COALESCE(b.title, b.url, '') AS title,
    trim(COALESCE(b.description, ''), ' ' || char(9, 10, 13)) AS d,
    trim(COALESCE(bc.summary, ''), ' ' || char(9, 10, 13)) AS s,
    COALESCE((
      SELECT GROUP_CONCAT(t.name, ' ')
      FROM tags t
      JOIN bookmark_tags bt ON bt.tag_id = t.id
      WHERE bt.bookmark_id = b.id
    ), '') AS tags,
    COALESCE(bc.markdown, b.title, b.url, '') AS content
  FROM temp._fts_rowid_rebuild r
  JOIN bookmarks b ON b.id = r.bookmark_id
  LEFT JOIN bookmark_content bc ON bc.bookmark_id = b.id
) src
JOIN bookmark_fts_rowid m ON m.bookmark_id = src.id;

DROP TABLE temp._fts_rowid_rebuild;
`;

/*
 * FTS rows are counted and probed through bookmarks_fts_docsize, the FTS5
 * shadow table holding one small row per document keyed by its rowid. At 100k
 * bookmarks this takes ~2 ms, against ~120 ms through the bookmarks_fts
 * virtual table (whose scans walk the large content table). The virtual table
 * query is the fallback should the shadow table ever be missing.
 */
const DRIFT_COUNTS_SQL = (ftsTable: string) => `SELECT
  (SELECT COUNT(*) FROM bookmarks) AS bookmarks,
  (SELECT COUNT(*) FROM bookmark_fts_rowid) AS mapped,
  (SELECT COUNT(*) FROM ${ftsTable}) AS fts,
  (SELECT COUNT(*) FROM bookmark_fts_rowid m JOIN ${ftsTable} f ON f.${ftsTable === "bookmarks_fts" ? "rowid" : "id"} = m.fts_rowid) AS linked`;

/**
 * Cheap check for FTS mapping drift: bookmarks, mapping rows and FTS rows
 * differ in number, or a mapping row points at a missing FTS row. Mapping
 * rowids are unique, so when every mapping row reaches an FTS row and the
 * counts match, no FTS row is outside the mapping either.
 */
export function hasBookmarkFtsDrift(db: Database): boolean {
  type Counts = { bookmarks: number; mapped: number; fts: number; linked: number };
  let counts: Counts | null;
  try {
    counts = db.query<Counts, []>(DRIFT_COUNTS_SQL("bookmarks_fts_docsize")).get();
  } catch {
    counts = db.query<Counts, []>(DRIFT_COUNTS_SQL("bookmarks_fts")).get();
  }
  if (!counts) return true;
  return !(
    counts.bookmarks === counts.mapped &&
    counts.mapped === counts.fts &&
    counts.fts === counts.linked
  );
}

/** Rebuild the FTS rowid mapping in one transaction (see REBUILD_BOOKMARK_FTS_MAPPING_SQL). */
export function rebuildBookmarkFtsMapping(db: Database): void {
  db.transaction(() => db.exec(REBUILD_BOOKMARK_FTS_MAPPING_SQL))();
}

/**
 * Startup repair: rebuild the mapping only when drift is detected, e.g. after
 * an older release that writes FTS rows without the mapping ran on this
 * database. Returns whether a repair ran.
 */
export function repairBookmarkFtsDrift(db: Database): boolean {
  if (!hasBookmarkFtsDrift(db)) return false;
  log.warn("Search index rowid mapping drifted; rebuilding it");
  rebuildBookmarkFtsMapping(db);
  return true;
}

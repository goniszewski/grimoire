-- Migration 0026: locate bookmarks_fts rows by rowid through a stable mapping.
-- bookmarks_fts.bookmark_id is UNINDEXED, so every sync trigger that filtered
-- on it (tag attach/detach, content insert/update/delete, title rename,
-- bookmark delete) scanned the whole FTS table. Deleting a tag attached to
-- thousands of bookmarks was quadratic.
--
-- bookmark_fts_rowid maps each bookmark id to the rowid of its FTS row, so every
-- trigger and writer finds that row with two index seeks. The FTS rowid is
-- not bookmarks.rowid: bookmarks has a TEXT primary key, so its implicit rowid
-- may change on VACUUM. The FTS table and this mapping keep explicit rowids.
--
-- There is no foreign key to bookmarks: the delete trigger removes the
-- mapping row itself after it has used it to find the FTS row. An ON DELETE
-- CASCADE could drop the mapping first and leave the FTS row behind, and it
-- would depend on PRAGMA foreign_keys being on for every connection.
--
-- The FTS table definition (columns, bm25 column order, tokenizer) is
-- unchanged. Existing FTS rows are kept as they are, so indexed text and
-- search results stay the same. This includes the summary/description text
-- that earlier triggers and pipeline rebuilds wrote (0018/0019/0024 semantics).
-- Rows for bookmarks that no longer exist are removed. A bookmark with
-- several FTS rows has all of them removed (no copy can be trusted to be the
-- current one), and like a bookmark without any FTS row it gets one row built
-- from its current data, the same way the pipeline builds it.

CREATE TABLE IF NOT EXISTS bookmark_fts_rowid (
  fts_rowid   INTEGER PRIMARY KEY,
  bookmark_id TEXT NOT NULL UNIQUE
);

DROP TRIGGER IF EXISTS trg_bookmarks_fts_insert;
DROP TRIGGER IF EXISTS trg_bookmarks_fts_update;
DROP TRIGGER IF EXISTS trg_bookmarks_fts_delete;
DROP TRIGGER IF EXISTS trg_bookmark_content_fts_insert;
DROP TRIGGER IF EXISTS trg_bookmark_content_fts_update;
DROP TRIGGER IF EXISTS trg_bookmark_content_fts_delete;
DROP TRIGGER IF EXISTS trg_bookmark_tags_fts_insert;
DROP TRIGGER IF EXISTS trg_bookmark_tags_fts_delete;

-- ─── Backfill the mapping from existing FTS rows ─────────────────────────────
-- Same logic as REBUILD_BOOKMARK_FTS_MAPPING_SQL in daemon/src/db/fts-rowid-repair.ts,
-- which the daemon also runs at startup when it detects drift.

DELETE FROM bookmark_fts_rowid;

-- A bookmark with exactly one FTS row keeps it verbatim.
INSERT INTO bookmark_fts_rowid (fts_rowid, bookmark_id)
SELECT MIN(f.rowid), f.bookmark_id
FROM bookmarks_fts f
WHERE f.bookmark_id IN (SELECT id FROM bookmarks)
GROUP BY f.bookmark_id
HAVING COUNT(*) = 1;

-- Orphans, and every row of a bookmark with several rows (that bookmark is
-- rebuilt below).
DELETE FROM bookmarks_fts
WHERE rowid NOT IN (SELECT fts_rowid FROM bookmark_fts_rowid);

-- Bookmarks with no FTS row left. New fts_rowid values are above every
-- remaining FTS rowid, because every remaining FTS row is now in the mapping.
DROP TABLE IF EXISTS temp._fts_rowid_rebuild;
CREATE TEMP TABLE _fts_rowid_rebuild AS
SELECT id AS bookmark_id FROM bookmarks
WHERE id NOT IN (SELECT bookmark_id FROM bookmark_fts_rowid)
ORDER BY rowid;

INSERT INTO bookmark_fts_rowid (bookmark_id)
SELECT bookmark_id FROM temp._fts_rowid_rebuild;

-- summary mirrors combineFtsSummary() (daemon/src/lib/fts-summary.ts), with
-- trim() limited to the whitespace JS trim() removes in practice. title falls
-- back to url like the pipeline (existingTitle ?? url), and content
-- falls back to title, then url, like the pipeline's failed-extract path.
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

-- ─── bookmarks → FTS ─────────────────────────────────────────────────────────

-- Remove any FTS row still mapped to this id first (INSERT OR REPLACE on
-- bookmarks with recursive_triggers off deletes the old row without firing
-- the delete trigger). A new mapping takes a rowid above both the mapping and
-- the FTS table: an older release (after a rollback) inserts FTS rows without
-- the mapping, and one of those may sit right above the highest mapped rowid.
-- NEXT_BOOKMARK_FTS_ROWID_SQL in daemon/src/db/fts-rowid-repair.ts is the same
-- expression.
CREATE TRIGGER trg_bookmarks_fts_insert
AFTER INSERT ON bookmarks
BEGIN
  DELETE FROM bookmarks_fts
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = NEW.id);
  INSERT OR IGNORE INTO bookmark_fts_rowid (fts_rowid, bookmark_id)
  VALUES (
    MAX(
      COALESCE((SELECT MAX(fts_rowid) FROM bookmark_fts_rowid), 0),
      COALESCE((SELECT rowid FROM bookmarks_fts ORDER BY rowid DESC LIMIT 1), 0)
    ) + 1,
    NEW.id
  );
  INSERT INTO bookmarks_fts (rowid, bookmark_id, title, summary, tags, content)
  VALUES (
    (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = NEW.id),
    NEW.id, COALESCE(NEW.title, NEW.url, ''), COALESCE(NEW.description, ''), '', ''
  );
END;

-- As in 0024, only a real change touches the FTS row: a title change, or a
-- url change while the title is NULL (the indexed title is then the url).
-- Untitled bookmarks are indexed under their url, like the pipeline
-- (existingTitle ?? url) and the backfill above.
CREATE TRIGGER trg_bookmarks_fts_update
AFTER UPDATE OF title, url ON bookmarks
WHEN OLD.title IS NOT NEW.title OR (NEW.title IS NULL AND OLD.url IS NOT NEW.url)
BEGIN
  UPDATE bookmarks_fts
  SET title = COALESCE(NEW.title, NEW.url, '')
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = OLD.id);
END;

CREATE TRIGGER trg_bookmarks_fts_delete
AFTER DELETE ON bookmarks
BEGIN
  DELETE FROM bookmarks_fts
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = OLD.id);
  DELETE FROM bookmark_fts_rowid WHERE bookmark_id = OLD.id;
END;

-- ─── bookmark_content → FTS (0019 / 0002 semantics) ──────────────────────────

CREATE TRIGGER trg_bookmark_content_fts_insert
AFTER INSERT ON bookmark_content
BEGIN
  UPDATE bookmarks_fts
  SET summary = CASE
        WHEN NEW.summary IS NOT NULL AND trim(NEW.summary) != ''
             AND (SELECT description FROM bookmarks WHERE id = NEW.bookmark_id) IS NOT NULL
             AND trim(COALESCE((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id), '')) != ''
             AND instr(NEW.summary, (SELECT description FROM bookmarks WHERE id = NEW.bookmark_id)) = 0
             AND instr((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id), NEW.summary) = 0
          THEN trim((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id) || ' ' || NEW.summary)
        WHEN NEW.summary IS NOT NULL AND trim(NEW.summary) != ''
          THEN trim(NEW.summary)
        ELSE COALESCE((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id), '')
      END,
      content = COALESCE(NEW.markdown, '')
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = NEW.bookmark_id);
END;

CREATE TRIGGER trg_bookmark_content_fts_update
AFTER UPDATE ON bookmark_content
BEGIN
  UPDATE bookmarks_fts
  SET summary = CASE
        WHEN NEW.summary IS NOT NULL AND trim(NEW.summary) != ''
             AND (SELECT description FROM bookmarks WHERE id = NEW.bookmark_id) IS NOT NULL
             AND trim(COALESCE((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id), '')) != ''
             AND instr(NEW.summary, (SELECT description FROM bookmarks WHERE id = NEW.bookmark_id)) = 0
             AND instr((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id), NEW.summary) = 0
          THEN trim((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id) || ' ' || NEW.summary)
        WHEN NEW.summary IS NOT NULL AND trim(NEW.summary) != ''
          THEN trim(NEW.summary)
        ELSE COALESCE((SELECT description FROM bookmarks WHERE id = NEW.bookmark_id), '')
      END,
      content = COALESCE(NEW.markdown, '')
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = NEW.bookmark_id);
END;

CREATE TRIGGER trg_bookmark_content_fts_delete
AFTER DELETE ON bookmark_content
BEGIN
  UPDATE bookmarks_fts
  SET summary = '', content = ''
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = OLD.bookmark_id);
END;

-- ─── bookmark_tags → FTS (0002 semantics) ────────────────────────────────────

CREATE TRIGGER trg_bookmark_tags_fts_insert
AFTER INSERT ON bookmark_tags
BEGIN
  UPDATE bookmarks_fts
  SET tags = (
    SELECT COALESCE(GROUP_CONCAT(t.name, ' '), '')
    FROM tags t
    JOIN bookmark_tags bt ON bt.tag_id = t.id
    WHERE bt.bookmark_id = NEW.bookmark_id
  )
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = NEW.bookmark_id);
END;

CREATE TRIGGER trg_bookmark_tags_fts_delete
AFTER DELETE ON bookmark_tags
BEGIN
  UPDATE bookmarks_fts
  SET tags = (
    SELECT COALESCE(GROUP_CONCAT(t.name, ' '), '')
    FROM tags t
    JOIN bookmark_tags bt ON bt.tag_id = t.id
    WHERE bt.bookmark_id = OLD.bookmark_id
  )
  WHERE rowid = (SELECT fts_rowid FROM bookmark_fts_rowid WHERE bookmark_id = OLD.bookmark_id);
END;

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0026');

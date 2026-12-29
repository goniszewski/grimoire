-- Migration 0024: only sync bookmarks_fts when a bookmark's title changes.
-- bookmarks_fts.bookmark_id is UNINDEXED, so every trigger UPDATE is a full
-- scan of the FTS table. Since 0018 this trigger only writes the title, yet it
-- fired on every bookmarks UPDATE (pin, open, read state, pipeline status) and
-- again for the updated_at self-update. Restrict it to real title changes.

DROP TRIGGER IF EXISTS trg_bookmarks_fts_update;

CREATE TRIGGER IF NOT EXISTS trg_bookmarks_fts_update
AFTER UPDATE OF title ON bookmarks
WHEN OLD.title IS NOT NEW.title
BEGIN
  UPDATE bookmarks_fts
  SET title = COALESCE(NEW.title, '')
  WHERE bookmark_id = OLD.id;
END;

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0024');

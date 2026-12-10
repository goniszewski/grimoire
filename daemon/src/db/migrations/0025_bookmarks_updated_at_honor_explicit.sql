-- Migration 0025: let an UPDATE that sets bookmarks.updated_at itself keep it.
-- The 0001 trigger overwrote updated_at with "now" after every UPDATE, so a
-- statement could never carry a timestamp through (for example a v0.5
-- migration's original updated_at surviving the ingest pipeline). Only touch
-- updated_at when the statement left it unchanged. The WHEN clause also stops
-- the trigger's own self-update from re-firing it.

DROP TRIGGER IF EXISTS trg_bookmarks_updated_at;

CREATE TRIGGER IF NOT EXISTS trg_bookmarks_updated_at
AFTER UPDATE ON bookmarks
FOR EACH ROW
WHEN NEW.updated_at IS OLD.updated_at
BEGIN
  UPDATE bookmarks SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  WHERE id = NEW.id;
END;

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0025');

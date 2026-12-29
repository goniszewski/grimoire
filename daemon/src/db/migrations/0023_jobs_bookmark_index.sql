-- Migration 0023: index jobs by the bookmark they belong to.
-- Pipeline status lookups, the reprocess "failed only" scan, and the
-- active-job check all filter on json_extract(payload, '$.bookmarkId').
-- Without this index each lookup scans the whole (never pruned) jobs table.
-- Queries must use the identical expression for the planner to pick it up.

CREATE INDEX IF NOT EXISTS idx_jobs_bookmark_created
  ON jobs(json_extract(payload, '$.bookmarkId'), created_at);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0023');

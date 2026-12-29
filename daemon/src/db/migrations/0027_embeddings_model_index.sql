-- Migration 0027: index embeddings by model.
-- Semantic/hybrid search filters `WHERE e.model = ?` on every lookup
-- (countForModel, listBookmarkIdsForModel, getAllForModel, findNearest
-- partitions). The table PK is bookmark_id only, so each search scanned the
-- whole embeddings table. Queries must keep the `e.model = ?` predicate for
-- the planner to use this index.

CREATE INDEX IF NOT EXISTS idx_embeddings_model ON embeddings(model);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0027');

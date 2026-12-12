-- Message search index bookkeeping (src/services/message-search-index.service.ts).
--
-- The Postgres search index is derived from D1 and only trusted while it
-- provably covers D1. `generation` moves on whenever an index update is
-- skipped or lost; a backfill records the generation it started from in
-- Postgres when it completes, and search uses the index only while the two
-- match. `backfill_running_since` is the backfill lock ('' = none running).
CREATE TABLE IF NOT EXISTS search_index_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT
);

INSERT OR IGNORE INTO search_index_state (key, value, updated_at)
VALUES ('generation', '1', NULL);

INSERT OR IGNORE INTO search_index_state (key, value, updated_at)
VALUES ('backfill_running_since', '', NULL);

-- The backfill pages through messages in (created_at, id) order.
CREATE INDEX IF NOT EXISTS idx_messages_created_id ON messages(created_at, id);

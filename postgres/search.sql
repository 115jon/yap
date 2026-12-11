-- Message search index (Postgres via Hyperdrive). D1 stays the source of
-- truth: this is a derived copy of message text, filled by the
-- `search.index` queue task on create/edit/delete and by the
-- `search.backfill` task. Search results are always re-read from D1, so a
-- stale row here can only cost a candidate slot, never leak a message.
--
-- Idempotent. Apply with a role that may create extensions (pg_trgm), then
-- grant the app role ownership of the schema. Hyperdrive ignores the
-- search_path startup parameter, so every name is schema-qualified.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS yap_search;

CREATE TABLE IF NOT EXISTS yap_search.messages (
  id text PRIMARY KEY,
  channel_id text NOT NULL,
  author_id text NOT NULL,
  content text NOT NULL,
  -- As stored in D1 (text); only used for tie-breaking.
  created_at text NOT NULL,
  -- D1 messages.content_revision: an older revision never overwrites a newer.
  revision integer NOT NULL DEFAULT 0,
  -- 'simple': no stemming or stop words, so any language matches as typed.
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED
);

CREATE INDEX IF NOT EXISTS messages_tsv_idx
  ON yap_search.messages USING gin (tsv);
CREATE INDEX IF NOT EXISTS messages_content_trgm_idx
  ON yap_search.messages USING gin (content gin_trgm_ops);
CREATE INDEX IF NOT EXISTS messages_channel_idx
  ON yap_search.messages (channel_id, created_at DESC);

-- Key/value state. `backfill_complete` present = the index covers D1 and
-- search may use it; until then search stays on D1.
CREATE TABLE IF NOT EXISTS yap_search.state (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

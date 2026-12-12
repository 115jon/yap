-- Message search index (Postgres via Hyperdrive). D1 stays the source of
-- truth: this is a derived copy of message text, filled by the
-- `search.index` queue task on create/edit/delete and by the
-- `search.backfill` task. Postgres matches, ranks and pages a search; D1
-- still supplies every row returned and drops a hit whose `revision` no
-- longer matches D1's, so an edited message is never found by its old text.
--
-- A fresh install: run once against an empty database. Apply with a role that
-- may create extensions (pg_trgm), then grant the app role ownership of the
-- schema. Hyperdrive ignores the search_path startup parameter, so every name
-- is schema-qualified.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS yap_search;

CREATE TABLE yap_search.messages (
  id text PRIMARY KEY,
  channel_id text NOT NULL,
  author_id text NOT NULL,
  content text NOT NULL,
  -- D1 created_at as a UTC instant (D1 holds ISO or `YYYY-MM-DD HH:MM:SS`,
  -- both UTC): date filters and sorting happen here.
  created_ts timestamptz NOT NULL,
  -- D1 messages.content_revision: an older revision never overwrites a newer.
  revision integer NOT NULL DEFAULT 0,
  -- A deleted message stays as a tombstone (content emptied) so a late write
  -- cannot bring it back; search never returns it.
  deleted boolean NOT NULL DEFAULT false,
  -- 'simple': no stemming or stop words, so any language matches as typed.
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED
);

CREATE INDEX messages_tsv_idx
  ON yap_search.messages USING gin (tsv);
CREATE INDEX messages_content_trgm_idx
  ON yap_search.messages USING gin (content gin_trgm_ops);
CREATE INDEX messages_channel_idx
  ON yap_search.messages (channel_id, created_ts DESC);

-- Key/value state. `backfill_complete` holds the D1 search generation the
-- last finished backfill started from; search uses the index only while it
-- equals D1's current generation.
CREATE TABLE yap_search.state (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Every statement of the search role ends after 2 s on the server, even when
-- the Worker has given up on it. Run as the role that owns the schema.
ALTER ROLE CURRENT_USER SET statement_timeout = '2s';

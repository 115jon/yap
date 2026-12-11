/**
 * Keeps the Postgres message search index (postgres/search.sql) in step with
 * D1. D1 stays the source of truth: every write here reads the CURRENT D1
 * row, so one `search.index` task serves create, edit and delete, and tasks
 * may run in any order. A row's `revision` (D1 `content_revision`) stops an
 * older write from replacing a newer one.
 *
 * Postgres access follows server/postgres.ts: one statement in flight per
 * client, multi-row writes as ONE `unnest` statement.
 */

import {
  type PostgresClient,
  type PostgresEnv,
  pgArray,
  pgText,
  postgresEnabled,
  withPostgres,
} from "@/server/postgres";

export interface SearchIndexEnv extends PostgresEnv {
  DB: D1Database;
}

/** Where a backfill page starts: after this (created_at, id). */
export interface SearchBackfillCursor {
  createdAt: string;
  id: string;
}

/** Messages per backfill task. */
export const SEARCH_BACKFILL_PAGE_SIZE = 500;

/** The state key that tells search the index covers D1. */
export const SEARCH_BACKFILL_COMPLETE_KEY = "backfill_complete";

interface IndexedMessageRow {
  id: string;
  channel_id: string;
  author_id: string;
  content: string | null;
  created_at: string;
  content_revision: number | null;
}

const MESSAGE_COLUMNS =
  "id, channel_id, author_id, content, created_at, content_revision";

const hasText = (content: string | null): content is string =>
  typeof content === "string" && content.trim() !== "";

/**
 * Inserts or updates rows in ONE statement, unless the index already holds a
 * newer revision of a message.
 */
async function upsertMessages(
  sql: PostgresClient,
  rows: readonly IndexedMessageRow[],
): Promise<void> {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO yap_search.messages
      (id, channel_id, author_id, content, created_at, revision)
    SELECT * FROM unnest(
      ${pgArray(rows.map((row) => row.id))}::text[],
      ${pgArray(rows.map((row) => row.channel_id))}::text[],
      ${pgArray(rows.map((row) => row.author_id))}::text[],
      ${pgArray(rows.map((row) => pgText(row.content ?? "")))}::text[],
      ${pgArray(rows.map((row) => row.created_at))}::text[],
      ${pgArray(rows.map((row) => Number(row.content_revision ?? 0)))}::int[]
    )
    ON CONFLICT (id) DO UPDATE SET
      channel_id = excluded.channel_id,
      author_id = excluded.author_id,
      content = excluded.content,
      created_at = excluded.created_at,
      revision = excluded.revision
    WHERE yap_search.messages.revision <= excluded.revision`;
}

/**
 * Brings one message's index row in line with D1: upserted while the message
 * exists with text, deleted otherwise. Throws on a Postgres error (the queue
 * retries). Does nothing when Postgres is off.
 */
export async function indexMessage(
  env: SearchIndexEnv,
  messageId: string,
): Promise<void> {
  if (!postgresEnabled(env)) return;
  const row = await env.DB.prepare(
    `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`,
  )
    .bind(messageId)
    .first<IndexedMessageRow>();

  await withPostgres(env, async (sql) => {
    if (row && hasText(row.content)) {
      await upsertMessages(sql, [row]);
    } else {
      await sql`DELETE FROM yap_search.messages WHERE id = ${messageId}`;
    }
  });
}

/**
 * Indexes one page of D1 messages after `after`, in (created_at, id) order.
 * Returns the cursor for the next page, or null when this was the last page,
 * in which case the index is marked complete. Throws on a Postgres error
 * (the queue retries the same page: the writes are idempotent). Does nothing
 * (null) when Postgres is off.
 */
export async function backfillSearchPage(
  env: SearchIndexEnv,
  after: SearchBackfillCursor | undefined,
  now: () => Date = () => new Date(),
): Promise<SearchBackfillCursor | null> {
  if (!postgresEnabled(env)) return null;

  const cursorSql = after
    ? "AND (created_at > ? OR (created_at = ? AND id > ?))"
    : "";
  const binds = after ? [after.createdAt, after.createdAt, after.id] : [];
  const { results } = await env.DB.prepare(
    `SELECT ${MESSAGE_COLUMNS} FROM messages
     WHERE content IS NOT NULL AND trim(content) <> '' ${cursorSql}
     ORDER BY created_at ASC, id ASC
     LIMIT ?`,
  )
    .bind(...binds, SEARCH_BACKFILL_PAGE_SIZE)
    .all<IndexedMessageRow>();
  const rows = results ?? [];
  const fullPage = rows.length >= SEARCH_BACKFILL_PAGE_SIZE;

  await withPostgres(env, async (sql) => {
    await upsertMessages(sql, rows);
    if (!fullPage) {
      await sql`
        INSERT INTO yap_search.state (key, value)
        VALUES (${SEARCH_BACKFILL_COMPLETE_KEY}, ${now().toISOString()})
        ON CONFLICT (key) DO UPDATE
          SET value = excluded.value, updated_at = now()`;
    }
  });

  const last = rows[rows.length - 1];
  return fullPage && last ? { createdAt: last.created_at, id: last.id } : null;
}

/**
 * Keeps the Postgres message search index (postgres/search.sql) in step with
 * D1. D1 stays the source of truth: every write here reads the CURRENT D1
 * row, so one `search.index` task serves create, edit and delete, and tasks
 * may run in any order. A row's `revision` (D1 `content_revision`) stops an
 * older write from replacing a newer one, and a deleted message stays a
 * tombstone so a late write cannot bring it back.
 *
 * The index is only trusted while it provably covers D1. D1 holds a
 * `generation` (table `search_index_state`): anything that skips or loses an
 * index update bumps it, a backfill records the generation it started from in
 * Postgres when it completes, and search uses the index only while the two
 * match.
 *
 * Postgres access follows server/postgres.ts: one statement in flight per
 * client, multi-row writes as ONE `unnest` statement.
 */

import {
  type PostgresClient,
  type PostgresEnv,
  type WaitUntil,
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

/** The Postgres state key that holds the generation a backfill completed. */
export const SEARCH_BACKFILL_COMPLETE_KEY = "backfill_complete";

const GENERATION_KEY = "generation";
const RUNNING_SINCE_KEY = "backfill_running_since";

/** A backfill claimed longer ago than this is presumed dead. */
export const SEARCH_BACKFILL_STALE_MS = 30 * 60 * 1000;

/** How long an isolate trusts the generation it last read from D1. */
export const SEARCH_GENERATION_CACHE_MS = 15_000;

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

const ZONE_SUFFIX = /(z|[+-]\d{2}(:?\d{2})?)$/i;

/**
 * A D1 `created_at` as an ISO UTC instant. D1 holds ISO text or
 * `YYYY-MM-DD HH:MM:SS`; a value without a zone is UTC. Null when it is not
 * a date at all.
 */
export function toIsoUtc(createdAt: string): string | null {
  const text = createdAt.trim().replace(" ", "T");
  const parsed = new Date(ZONE_SUFFIX.test(text) ? text : `${text}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

interface PgMessageRow {
  id: string;
  channel_id: string;
  author_id: string;
  content: string;
  created_ts: string;
  revision: number;
}

function toPgRows(rows: readonly IndexedMessageRow[]): PgMessageRow[] {
  const out: PgMessageRow[] = [];
  for (const row of rows) {
    const createdTs = toIsoUtc(row.created_at);
    if (createdTs === null) {
      console.warn("Search index skipped a message with an invalid date");
      continue;
    }
    out.push({
      id: row.id,
      channel_id: row.channel_id,
      author_id: row.author_id,
      content: pgText(row.content ?? ""),
      created_ts: createdTs,
      revision: Number(row.content_revision ?? 0),
    });
  }
  return out;
}

/**
 * Inserts or updates rows in ONE statement, unless the index already holds a
 * newer revision of a message or a tombstone for it.
 */
async function upsertMessages(
  sql: PostgresClient,
  source: readonly IndexedMessageRow[],
): Promise<void> {
  const rows = toPgRows(source);
  if (rows.length === 0) return;
  await sql`
    INSERT INTO yap_search.messages
      (id, channel_id, author_id, content, created_ts, revision, deleted)
    SELECT id, channel_id, author_id, content, created_ts, revision, false
    FROM unnest(
      ${pgArray(rows.map((row) => row.id))}::text[],
      ${pgArray(rows.map((row) => row.channel_id))}::text[],
      ${pgArray(rows.map((row) => row.author_id))}::text[],
      ${pgArray(rows.map((row) => row.content))}::text[],
      ${pgArray(rows.map((row) => row.created_ts))}::timestamptz[],
      ${pgArray(rows.map((row) => row.revision))}::int[]
    ) AS t(id, channel_id, author_id, content, created_ts, revision)
    ON CONFLICT (id) DO UPDATE SET
      channel_id = excluded.channel_id,
      author_id = excluded.author_id,
      content = excluded.content,
      created_ts = excluded.created_ts,
      revision = excluded.revision
    WHERE NOT yap_search.messages.deleted
      AND yap_search.messages.revision <= excluded.revision`;
}

/**
 * Marks a message deleted and drops its text, keeping the id so a late
 * upsert cannot resurrect it (the upsert guard skips deleted rows). A message
 * the index never held gets a placeholder row for the same reason.
 */
async function tombstoneMessage(
  sql: PostgresClient,
  messageId: string,
): Promise<void> {
  await sql`
    INSERT INTO yap_search.messages
      (id, channel_id, author_id, content, created_ts, revision, deleted)
    VALUES (${messageId}, '', '', '', to_timestamp(0), 0, true)
    ON CONFLICT (id) DO UPDATE SET deleted = true, content = ''`;
}

// ── Generation ────────────────────────────────────────────────────────────

let generationCache: { value: string; readAt: number } | null = null;

/** Test seam: forget the cached generation. */
export function resetSearchGenerationCache(): void {
  generationCache = null;
}

/**
 * Records that an index update was skipped or lost: the index no longer
 * provably covers D1 until a backfill starts from the new generation. D1
 * only, never Postgres. Throws on a D1 error.
 */
export async function markSearchIndexDirty(db: D1Database): Promise<void> {
  generationCache = null;
  await db
    .prepare(
      `UPDATE search_index_state
       SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT),
           updated_at = ?
       WHERE key = ?`,
    )
    .bind(new Date().toISOString(), GENERATION_KEY)
    .run();
}

/** Like markSearchIndexDirty, but logs instead of throwing. */
export async function markSearchIndexDirtySafely(
  db: D1Database,
  reason: string,
): Promise<void> {
  try {
    await markSearchIndexDirty(db);
  } catch (error: unknown) {
    console.error("search.index.mark_dirty_failed", reason, error);
  }
}

/** The generation read, for a caller that adds it to a batch of its own. */
export function searchGenerationStatement(
  db: Pick<D1Database, "prepare" | "batch">,
): D1PreparedStatement {
  return db
    .prepare("SELECT value FROM search_index_state WHERE key = ?")
    .bind(GENERATION_KEY);
}

/** The generation from the batch result of `searchGenerationStatement`. */
export function parseSearchGeneration(result: D1Result<unknown>): string {
  const row = result.results?.[0] as { value: string } | undefined;
  if (!row) throw new Error("search_index_state has no generation row");
  return String(row.value);
}

/** The current generation in D1, uncached. Throws when there is none. */
export async function readSearchGeneration(
  db: Pick<D1Database, "prepare" | "batch">,
): Promise<string> {
  const row = await searchGenerationStatement(db).first<{ value: string }>();
  if (!row) throw new Error("search_index_state has no generation row");
  return String(row.value);
}

/**
 * The current D1 generation, remembered per isolate for 15 s. Throws when D1
 * cannot answer (the caller falls back to D1 search).
 */
export async function getSearchGeneration(
  db: Pick<D1Database, "prepare" | "batch">,
  now: number = Date.now(),
): Promise<string> {
  if (
    generationCache &&
    now - generationCache.readAt < SEARCH_GENERATION_CACHE_MS
  ) {
    return generationCache.value;
  }
  const value = await readSearchGeneration(db);
  generationCache = { value, readAt: now };
  return value;
}

// ── Backfill lock and status ──────────────────────────────────────────────

/**
 * Claims the backfill lock: true when none was held (or the holder is older
 * than 30 minutes, or `force`). One conditional UPDATE, so two starts cannot
 * both win.
 */
export async function claimSearchBackfill(
  db: D1Database,
  force: boolean,
  now: Date = new Date(),
): Promise<boolean> {
  const staleBefore = new Date(
    now.getTime() - SEARCH_BACKFILL_STALE_MS,
  ).toISOString();
  const result = await db
    .prepare(
      `UPDATE search_index_state SET value = ?, updated_at = ?
       WHERE key = ? AND (? = 1 OR value = '' OR value < ?)`,
    )
    .bind(
      now.toISOString(),
      now.toISOString(),
      RUNNING_SINCE_KEY,
      force ? 1 : 0,
      staleBefore,
    )
    .run();
  return Number(result.meta?.changes ?? 0) > 0;
}

/** Clears the backfill lock. */
export async function releaseSearchBackfill(db: D1Database): Promise<void> {
  await db
    .prepare(
      "UPDATE search_index_state SET value = '', updated_at = ? WHERE key = ?",
    )
    .bind(new Date().toISOString(), RUNNING_SINCE_KEY)
    .run();
}

export interface SearchIndexStatus {
  generation: string;
  running_since: string | null;
  /** The generation Postgres says it was last backfilled to; null when Postgres is off or has none. */
  complete_generation: string | null;
}

/**
 * D1's generation and backfill lock, and the generation Postgres completed.
 * Postgres is asked only when it is enabled; off, nothing connects.
 */
export async function readSearchIndexStatus(
  env: SearchIndexEnv,
  waitUntil?: WaitUntil,
): Promise<SearchIndexStatus> {
  const generation = await readSearchGeneration(env.DB);
  const running = await env.DB.prepare(
    "SELECT value FROM search_index_state WHERE key = ?",
  )
    .bind(RUNNING_SINCE_KEY)
    .first<{ value: string }>();
  let complete: string | null = null;
  if (postgresEnabled(env)) {
    try {
      complete = await withPostgres(
        env,
        async (sql) => {
          const rows = await sql<{ value: string }[]>`
            SELECT value FROM yap_search.state
            WHERE key = ${SEARCH_BACKFILL_COMPLETE_KEY}`;
          return rows[0] ? String(rows[0].value) : null;
        },
        waitUntil,
      );
    } catch (error: unknown) {
      console.error("search.index.status_failed", error);
    }
  }
  return {
    generation,
    running_since: running?.value ? running.value : null,
    complete_generation: complete,
  };
}

// ── Writes ────────────────────────────────────────────────────────────────

/**
 * Brings one message's index row in line with D1: upserted while the message
 * exists, tombstoned otherwise. Throws on a Postgres error (the queue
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
    if (row) {
      await upsertMessages(sql, [row]);
    } else {
      await tombstoneMessage(sql, messageId);
    }
  });
}

/**
 * Deletes the index rows of channels D1 deleted (D1 cascades their messages;
 * nothing else removes the index rows). Storage hygiene only: search scopes
 * channels from D1, so rows of a deleted channel are never returned anyway.
 * Throws on a Postgres error (the queue retries). Does nothing when Postgres
 * is off or there are no ids.
 */
export async function purgeChannelsFromIndex(
  env: PostgresEnv,
  channelIds: readonly string[],
): Promise<void> {
  if (!postgresEnabled(env) || channelIds.length === 0) return;
  await withPostgres(env, async (sql) => {
    await sql`
      DELETE FROM yap_search.messages
      WHERE channel_id = ANY(${pgArray(channelIds)}::text[])`;
  });
}

/**
 * Indexes one page of D1 messages after `after`, in (created_at, id) order.
 * Returns the cursor for the next page, or null when this was the last page,
 * in which case the index is marked complete for `generation` and the backfill
 * lock is released. Throws on a Postgres error (the queue retries the same
 * page: the writes are idempotent). Does nothing (null) when Postgres is off.
 */
export async function backfillSearchPage(
  env: SearchIndexEnv,
  after: SearchBackfillCursor | undefined,
  generation: string,
): Promise<SearchBackfillCursor | null> {
  if (!postgresEnabled(env)) return null;

  // `created_at >= ?` bounds the scan on the (created_at, id) index; the OR
  // then drops the rows at that instant that the previous page already took.
  const cursorSql = after
    ? "AND created_at >= ? AND (created_at > ? OR id > ?)"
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
        VALUES (${SEARCH_BACKFILL_COMPLETE_KEY}, ${generation})
        ON CONFLICT (key) DO UPDATE
          SET value = excluded.value, updated_at = now()`;
    }
  });
  if (!fullPage) await releaseSearchBackfill(env.DB);

  const last = rows[rows.length - 1];
  return fullPage && last ? { createdAt: last.created_at, id: last.id } : null;
}

/**
 * Message text search over the Postgres index (postgres/search.sql, kept by
 * services/message-search-index.service.ts). searchMessages uses it for plain
 * text queries (text, channels, authors, a date window and a sort): Postgres
 * matches, ranks and pages, and D1 only hydrates the page, re-checking each
 * row's revision so an edited message is never found by its old text.
 *
 * Search uses the `PG` binding, which is the uncached Hyperdrive config
 * (caching disabled), so neither results nor the ready check are ever served
 * from the Hyperdrive query cache.
 *
 * Postgres is trusted only while its `backfill_complete` value equals the
 * generation in D1 (see the index service); the generation is passed in as a
 * parameter and checked by the same statement that searches.
 */

import {
  type PostgresClient,
  type PostgresEnv,
  type WaitUntil,
  endClient,
  pgArray,
  postgresEnabled,
  withPostgres,
} from "@/server/postgres";
import type { SearchSort } from "@/lib/message-search";
import type {
  TextSearchPage,
  TextSearchRequest,
} from "@/services/message-search.service";
import {
  SEARCH_BACKFILL_COMPLETE_KEY,
  getSearchGeneration,
} from "@/services/message-search-index.service";

/** Longest a search waits for Postgres before D1 answers instead. */
export const SEARCH_DEADLINE_MS = 2500;

/** Shortest text (trimmed) that gets fuzzy matching. */
export const FUZZY_MIN_LENGTH = 3;

/**
 * Fuzzy (trigram) matching is for plain words only: a quoted phrase or an
 * excluded `-word` asks for exact matching, which the fuzzy match would
 * override (`pizza -tonight` would still find "pizza tonight").
 */
export function allowsFuzzyMatch(text: string): boolean {
  return !/"|(^|\s)-\S/.test(text);
}

/** Whether this text also gets the trigram match: 3+ characters, plain words. */
export function usesFuzzyMatch(text: string): boolean {
  return text.trim().length >= FUZZY_MIN_LENGTH && allowsFuzzyMatch(text);
}

/**
 * Shortest word that is matched as a prefix. A one-letter prefix (`a:*`)
 * matches most of the index and would run into the statement timeout.
 */
export const PREFIX_MIN_LENGTH = 2;

/**
 * A prefix tsquery for the same plain words (`piz:* & night:*`), so a partial
 * word finds the whole one ("piz" finds "pizza"), as the substring match of
 * the D1 search did. Only the letter and digit runs reach the query text, so
 * no tsquery operator can leak in. Null for a quoted phrase or an exclusion
 * (exact matching only), and for text with no words of 2+ characters.
 */
export function prefixTsQuery(text: string): string | null {
  if (!allowsFuzzyMatch(text)) return null;
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (word) => [...word].length >= PREFIX_MIN_LENGTH,
  );
  if (words.length === 0) return null;
  return words.map((word) => `${word}:*`).join(" & ");
}

/** The ORDER BY of each sort. Closed set: safe to put in the statement text. */
export const SEARCH_ORDER: Record<SearchSort, string> = {
  relevant: "score DESC, created_ts DESC, id DESC",
  newest: "created_ts DESC, id DESC",
  oldest: "created_ts ASC, id ASC",
};

/**
 * The search statement for one sort. One round trip: the ready check, the
 * page (`LIMIT`/`OFFSET`) and the total of all matches (`count(*) OVER ()`).
 * It always answers one row at least: `ready` false means the index does not
 * cover D1; `id` null means no match on this page.
 */
export function searchStatement(sort: SearchSort): string {
  const order = SEARCH_ORDER[sort];
  return `
    WITH ready AS (
      SELECT EXISTS (
        SELECT 1 FROM yap_search.state
        WHERE key = '${SEARCH_BACKFILL_COMPLETE_KEY}' AND value = $1::text
      ) AS ok
    ),
    hits AS (
      SELECT m.id, m.revision, m.created_ts,
             ts_rank_cd(m.tsv, COALESCE(
               to_tsquery('simple', $10::text),
               websearch_to_tsquery('simple', $3::text)))
               + CASE WHEN $4::boolean
                      THEN word_similarity($3::text, m.content)
                      ELSE 0 END AS score,
             count(*) OVER () AS total
      FROM yap_search.messages m, ready
      WHERE ready.ok
        AND m.channel_id = ANY($2::text[])
        AND NOT m.deleted
        AND ($5::text[] IS NULL OR m.author_id = ANY($5::text[]))
        AND ($6::timestamptz IS NULL OR m.created_ts >= $6::timestamptz)
        AND ($7::timestamptz IS NULL OR m.created_ts < $7::timestamptz)
        AND (m.tsv @@ websearch_to_tsquery('simple', $3::text)
             OR ($10::text IS NOT NULL
                 AND m.tsv @@ to_tsquery('simple', $10::text))
             OR ($4::boolean AND $3::text <% m.content))
      ORDER BY ${order}
      LIMIT $8::int OFFSET $9::int
    )
    SELECT ready.ok AS ready, hits.id, hits.revision, hits.total
    FROM ready LEFT JOIN hits ON true
    ORDER BY ${order.replaceAll(/\b(score|created_ts|id)\b/g, "hits.$1")}`;
}

interface SearchRow {
  ready: boolean;
  id: string | null;
  revision: number | string | null;
  total: number | string | null;
}

async function runSearch(
  sql: PostgresClient,
  generation: string,
  request: TextSearchRequest,
): Promise<TextSearchPage | null> {
  const rows = await sql.unsafe<SearchRow[]>(
    searchStatement(request.sort),
    [
      generation,
      pgArray(request.channelIds),
      request.text,
      usesFuzzyMatch(request.text),
      request.authorIds.length > 0 ? pgArray(request.authorIds) : null,
      request.after,
      request.before,
      request.limit,
      request.offset,
      prefixTsQuery(request.text),
    ],
    { prepare: true },
  );
  if (rows[0]?.ready !== true) return null;
  const hits = [];
  let total = 0;
  for (const row of rows) {
    if (row.id === null || row.id === undefined) continue;
    hits.push({ id: String(row.id), revision: Number(row.revision ?? 0) });
    total = Number(row.total ?? 0);
  }
  return { hits, total };
}

class SearchDeadlineError extends Error {
  constructor() {
    super(`Postgres search passed its ${SEARCH_DEADLINE_MS} ms deadline`);
  }
}

/**
 * The `textSearch` source for these bindings. It answers null (D1 searches
 * instead) when Postgres is off, without touching it or D1, or when the
 * index does not cover D1. It throws on an error or after 2.5 s (the caller
 * falls back to D1); the abandoned client is still ended. A caller that
 * already read the D1 generation passes it, and D1 is not read at all.
 */
export function pgTextSearch(
  env: PostgresEnv,
  db: Pick<D1Database, "prepare" | "batch">,
  waitUntil?: WaitUntil,
  knownGeneration?: string,
): (request: TextSearchRequest) => Promise<TextSearchPage | null> {
  return async (request) => {
    if (!postgresEnabled(env)) return null;

    let client: PostgresClient | undefined;
    const search = (async () => {
      const generation = knownGeneration ?? (await getSearchGeneration(db));
      return withPostgres(
        env,
        (sql) => {
          client = sql;
          return runSearch(sql, generation, request);
        },
        waitUntil,
      );
    })();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new SearchDeadlineError()),
        SEARCH_DEADLINE_MS,
      );
    });
    try {
      return await Promise.race([search, deadline]);
    } catch (error: unknown) {
      if (error instanceof SearchDeadlineError) {
        // Nobody awaits the abandoned search; end its client now rather than
        // when (if) the hung statement ever returns.
        search.catch(() => undefined);
        if (client) {
          const closing = endClient(client);
          if (waitUntil) waitUntil(closing);
        }
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}

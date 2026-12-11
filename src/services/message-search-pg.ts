/**
 * Message text search over the Postgres index (postgres/search.sql, kept by
 * services/message-search-index.service.ts). Used by searchMessages as its
 * candidate source: Postgres only ranks and names message ids; D1 still
 * supplies the rows and applies every other filter.
 */

import {
  type PostgresEnv,
  parsePgTextArray,
  pgArray,
  withPostgres,
} from "@/server/postgres";

/** Most ids one search takes from the index. */
export const SEARCH_CANDIDATE_LIMIT = 1000;

/**
 * Fuzzy (trigram) matching is for plain words only: a quoted phrase or an
 * excluded `-word` asks for exact matching, which the fuzzy match would
 * override (`pizza -tonight` would still find "pizza tonight").
 */
export function allowsFuzzyMatch(text: string): boolean {
  return !/"|(^|\s)-\S/.test(text);
}

/**
 * The `textCandidates` source for these bindings. It answers null (D1
 * searches instead) when Postgres is off or the index has not been backfilled
 * yet, otherwise the matching ids in `channelIds`, best match first.
 */
export function pgTextCandidates(
  env: PostgresEnv,
): (channelIds: string[], text: string) => Promise<string[] | null> {
  return async (channelIds, text) => {
    const fuzzy = allowsFuzzyMatch(text);
    const row = await withPostgres(env, async (sql) => {
      // One statement: the readiness check and the search share a round trip.
      const rows = await sql<{ ready: boolean; ids: unknown }[]>`
        SELECT EXISTS (
                 SELECT 1 FROM yap_search.state WHERE key = 'backfill_complete'
               ) AS ready,
               coalesce((
                 SELECT array_agg(id ORDER BY score DESC, created_at DESC)
                 FROM (
                   SELECT m.id, m.created_at,
                          ts_rank_cd(m.tsv, websearch_to_tsquery('simple', ${text}::text))
                            + word_similarity(${text}::text, m.content) AS score
                   FROM yap_search.messages m
                   WHERE m.channel_id = ANY(${pgArray(channelIds)}::text[])
                     AND (m.tsv @@ websearch_to_tsquery('simple', ${text}::text)
                          OR (${fuzzy}::boolean AND ${text}::text <% m.content))
                   ORDER BY score DESC, m.created_at DESC
                   LIMIT ${SEARCH_CANDIDATE_LIMIT}::int
                 ) s
               ), '{}') AS ids`;
      return rows[0] ?? null;
    });
    if (!row || row.ready !== true) return null;
    return parsePgTextArray(row.ids);
  };
}

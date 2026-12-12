/**
 * Message search over D1. The route decides *where* the caller may look
 * (visible channels of a server, or one channel they can read); this service
 * only applies the parsed filters inside that scope.
 *
 * Matching is substring based (`instr` on lower-cased content), so every term
 * must appear somewhere in the message. "Relevant" sorting is a heuristic on
 * top of that: whole phrase first, then a whole-word hit on the first term,
 * then shorter messages, then recency.
 *
 * Optionally a text search source (the Postgres index,
 * services/message-search-pg.ts) answers plain text queries instead: text,
 * channels, authors, a date window and a sort, nothing else. The source
 * matches, ranks and pages; D1 only hydrates that page (the rows with their attachments, the
 * channel scope and server join), and drops a row whose revision differs
 * from the one the source matched, because the message was edited since and
 * the source matched its old text. Any other query, or a source that has no
 * answer or fails, runs the substring match above unchanged.
 */

import {
  type MessageSearchQuery,
  type MessageSearchResponse,
  type SearchHasValue,
  type SearchResultAttachment,
  type SearchResultMessage,
  type SearchSort,
} from "@/lib/message-search";
import { extractSearchTerms } from "@/lib/yap-core-wasm/server";
import type { D1Database } from "@cloudflare/workers-types";

export interface MessageSearchScope {
  /** When set, channels must also belong to this server. */
  serverId: string | null;
  /** Channels the caller may read. Empty means nothing is searchable. */
  channelIds: readonly string[];
}

const HAS_SQL: Record<SearchHasValue, string> = {
  link: "(instr(m.content, 'http://') > 0 OR instr(m.content, 'https://') > 0)",
  embed: "(m.embeds IS NOT NULL AND m.embeds NOT IN ('', '[]'))",
  file: "EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)",
  image:
    "EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'image/%')",
  video:
    "EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'video/%')",
  sound:
    "EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'audio/%')",
};

function emptyResponse(query: MessageSearchQuery): MessageSearchResponse {
  return {
    messages: [],
    total: 0,
    limit: query.limit,
    offset: query.offset,
    has_more: false,
  };
}

function countEmbeds(raw: unknown): number {
  if (typeof raw !== "string" || raw === "" || raw === "[]") return 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v !== "" ? v : null;

/** What a text search source is asked: one page of a plain text query. */
export interface TextSearchRequest {
  /** Channels to search, already limited to what the caller may read. */
  channelIds: string[];
  text: string;
  /** Any of these authors; empty means anyone. */
  authorIds: string[];
  /** ISO instants: `after` inclusive, `before` exclusive. */
  after: string | null;
  before: string | null;
  sort: SearchSort;
  limit: number;
  offset: number;
}

/** A matched message and the revision of the text that matched. */
export interface TextSearchHit {
  id: string;
  revision: number;
}

export interface TextSearchPage {
  /** This page's matches, in result order. */
  hits: TextSearchHit[];
  /** Matches on all pages. */
  total: number;
}

export interface MessageSearchOptions {
  /**
   * Matches, ranks and pages a plain text query, or answers null when it
   * cannot (then D1 matches the text itself). May throw: the caller falls
   * back to D1.
   */
  textSearch?: (request: TextSearchRequest) => Promise<TextSearchPage | null>;
}

/** Whether the source can answer this query: text plus nothing it lacks. */
function isTextOnly(query: MessageSearchQuery): boolean {
  return (
    query.mentionIds.length === 0 &&
    query.has.length === 0 &&
    query.pinned === null
  );
}

const MESSAGE_SELECT = `SELECT m.id, m.channel_id, m.author_id, m.content, m.created_at, m.updated_at,
              m.is_pinned, m.embeds, coalesce(m.content_revision, 0) AS content_revision,
              u.username AS author_username, u.display_name AS author_display_name,
              u.avatar_url AS author_avatar_url, u.avatar_display AS author_avatar_display,
              u.display_name_style AS author_display_name_style,
              c.name AS channel_name,
              (SELECT json_group_array(json_object(
                        'id', a.id, 'filename', a.filename,
                        'content_type', a.content_type, 'size_bytes', a.size_bytes))
                 FROM (SELECT id, filename, content_type, size_bytes
                         FROM attachments
                        WHERE message_id = m.id
                        ORDER BY created_at ASC) a) AS attachments_json`;

/** The attachments column of a message row: a JSON array, oldest first. */
function parseAttachments(raw: unknown): SearchResultAttachment[] {
  if (typeof raw !== "string" || raw === "" || raw === "[]") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map((entry: Record<string, unknown>) => ({
    id: String(entry.id),
    filename: String(entry.filename ?? "file"),
    content_type: str(entry.content_type),
    size_bytes: Number(entry.size_bytes ?? 0),
  }));
}

function buildMessages(rows: Record<string, unknown>[]): SearchResultMessage[] {
  return rows.map((row) => {
    const authorId = String(row.author_id);
    return {
      id: String(row.id),
      channel_id: String(row.channel_id),
      channel_name: str(row.channel_name),
      author_id: authorId,
      author: {
        id: authorId,
        username: str(row.author_username) ?? "Unknown",
        display_name: str(row.author_display_name),
        avatar_url: str(row.author_avatar_url),
        avatar_display: str(row.author_avatar_display),
        display_name_style: str(row.author_display_name_style),
      },
      content: typeof row.content === "string" ? row.content : "",
      is_pinned: !!row.is_pinned,
      created_at: String(row.created_at),
      updated_at: str(row.updated_at),
      attachments: parseAttachments(row.attachments_json),
      embed_count: countEmbeds(row.embeds),
    };
  });
}

/**
 * Reads one page of matches from D1, in the source's order. Rows are read
 * inside the caller's scope (channels, and the server for a server search);
 * a hit whose message is gone, outside the scope, or at another revision than
 * the one matched is dropped.
 */
async function hydrateTextSearchPage(
  db: Pick<D1Database, "prepare" | "batch">,
  scope: MessageSearchScope,
  channelIds: string[],
  query: MessageSearchQuery,
  page: TextSearchPage,
): Promise<MessageSearchResponse> {
  const { hits, total } = page;
  let messages: SearchResultMessage[] = [];
  if (hits.length > 0) {
    const join = scope.serverId
      ? "JOIN channels c ON c.id = m.channel_id AND c.server_id = ?"
      : "JOIN channels c ON c.id = m.channel_id";
    const joinBinds = scope.serverId ? [scope.serverId] : [];
    const { results } = await db
      .prepare(
        `${MESSAGE_SELECT}
         FROM messages m
         ${join}
         LEFT JOIN users u ON u.id = m.author_id
         WHERE m.channel_id IN (SELECT value FROM json_each(?))
           AND m.id IN (SELECT value FROM json_each(?))`,
      )
      .bind(
        ...joinBinds,
        JSON.stringify(channelIds),
        JSON.stringify(hits.map((hit) => hit.id)),
      )
      .all();
    const position = new Map(hits.map((hit, index) => [hit.id, index]));
    const revision = new Map(hits.map((hit) => [hit.id, hit.revision]));
    const rows = ((results ?? []) as Record<string, unknown>[])
      .filter(
        (row) =>
          Number(row.content_revision ?? 0) === revision.get(String(row.id)),
      )
      .sort(
        (a, b) =>
          (position.get(String(a.id)) ?? 0) - (position.get(String(b.id)) ?? 0),
      );
    messages = buildMessages(rows);
  }
  return {
    messages,
    total,
    limit: query.limit,
    offset: query.offset,
    has_more: query.offset + hits.length < total,
  };
}

export async function searchMessages(
  db: Pick<D1Database, "prepare" | "batch">,
  scope: MessageSearchScope,
  query: MessageSearchQuery,
  options?: MessageSearchOptions,
): Promise<MessageSearchResponse> {
  const allowed = new Set(scope.channelIds);
  const channelIds =
    query.channelIds.length > 0
      ? query.channelIds.filter((id) => allowed.has(id))
      : [...allowed];
  if (channelIds.length === 0) return emptyResponse(query);

  const terms = extractSearchTerms(query.text);
  if (terms.length > 0 && options?.textSearch && isTextOnly(query)) {
    try {
      const page = await options.textSearch({
        channelIds,
        text: query.text,
        authorIds: query.authorIds,
        after: query.after,
        before: query.before,
        sort: query.sort,
        limit: query.limit,
        offset: query.offset,
      });
      if (page) {
        return await hydrateTextSearchPage(db, scope, channelIds, query, page);
      }
    } catch (error: unknown) {
      console.error("Text search source failed; matching text in D1", error);
    }
  }

  const where: string[] = ["m.channel_id IN (SELECT value FROM json_each(?))"];
  const binds: unknown[] = [JSON.stringify(channelIds)];

  for (const term of terms) {
    where.push("instr(lower(m.content), lower(?)) > 0");
    binds.push(term);
  }
  if (query.authorIds.length > 0) {
    where.push("m.author_id IN (SELECT value FROM json_each(?))");
    binds.push(JSON.stringify(query.authorIds));
  }
  if (query.mentionIds.length > 0) {
    // Mentions are stored as `@username` in content.
    where.push(
      `EXISTS (SELECT 1 FROM users mu
               WHERE mu.id IN (SELECT value FROM json_each(?))
                 AND instr(lower(m.content), '@' || lower(mu.username)) > 0)`,
    );
    binds.push(JSON.stringify(query.mentionIds));
  }
  for (const has of query.has) where.push(HAS_SQL[has]);
  if (query.pinned !== null) {
    where.push("m.is_pinned = ?");
    binds.push(query.pinned ? 1 : 0);
  }
  if (query.after) {
    where.push("julianday(m.created_at) >= julianday(?)");
    binds.push(query.after);
  }
  if (query.before) {
    where.push("julianday(m.created_at) < julianday(?)");
    binds.push(query.before);
  }

  const join = scope.serverId
    ? "JOIN channels c ON c.id = m.channel_id AND c.server_id = ?"
    : "JOIN channels c ON c.id = m.channel_id";
  const joinBinds = scope.serverId ? [scope.serverId] : [];
  const whereSql = where.join("\n         AND ");

  let orderSql = "m.created_at DESC, m.id DESC";
  const orderBinds: unknown[] = [];
  if (query.sort === "oldest") orderSql = "m.created_at ASC, m.id ASC";
  if (query.sort === "relevant" && terms.length > 0) {
    orderSql = `CASE WHEN instr(lower(m.content), lower(?)) > 0 THEN 0 ELSE 1 END,
                CASE WHEN instr(' ' || lower(m.content) || ' ', ' ' || lower(?) || ' ') > 0 THEN 0 ELSE 1 END,
                length(m.content) ASC,
                m.created_at DESC`;
    orderBinds.push(query.text, terms[0]);
  }

  // The page and the total of all matches, in one round trip.
  const [pageResult, countResult] = await db.batch([
    db
      .prepare(
        `${MESSAGE_SELECT}
       FROM messages m
       ${join}
       LEFT JOIN users u ON u.id = m.author_id
       WHERE ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`,
      )
      .bind(...joinBinds, ...binds, ...orderBinds, query.limit, query.offset),
    db
      .prepare(
        `SELECT COUNT(*) AS total
       FROM messages m
       ${join}
       WHERE ${whereSql}`,
      )
      .bind(...joinBinds, ...binds),
  ]);
  const messages = buildMessages(
    (pageResult?.results ?? []) as Record<string, unknown>[],
  );
  const countRow = countResult?.results?.[0] as { total: number } | undefined;

  const total = Number(countRow?.total ?? 0);
  return {
    messages,
    total,
    limit: query.limit,
    offset: query.offset,
    has_more: query.offset + messages.length < total,
  };
}

/**
 * Message Service — reusable message formatting, reactions, pins, read-state.
 *
 * The key shared pattern extracted here is `batchFetchReactions` and
 * `batchFetchAttachments` + `formatMessageRow`, which were duplicated
 * across messages, pins, and thread routes.
 */

import { ServiceError } from "@/lib/service-error";
import type { AvatarDisplay } from "@/lib/avatar-display";
import { cacheGet, cacheSet } from "@/lib/cache";
import { isSchemaError } from "@/lib/schema-error";
import { measureCurrent } from "@/server/timing";
import { hydrateSocialEmbeds } from "@/lib/share-embed-refresh";
import type { EmbedInfo } from "@/lib/types";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
} from "@cloudflare/workers-types";
import { markSharesDeletedForMessage } from "./message-share.service";
import type { BroadcastDescriptor } from "./server.service";
import { clog } from "@/lib/console-logger";
import {
  proxyAttachmentUrlForDelivery,
  proxyAvatarUrlForDelivery,
  proxyEmbedsForDelivery,
} from "@/server/media-proxy/rewrite";
import {
  extractAndProcessEmbedsWithStatus,
  lookupCachedEmbeds,
} from "./embed-fetcher";
import type { MessagePush } from "./push.service";
import { usersBlockedEitherWay } from "./block.service";
import { shouldNotify } from "@/lib/notification-levels";
import {
  channelAccessStatements,
  parseChannelAccess,
  resolveChannelAccessForUsers,
  type ChannelAccess,
} from "@/lib/channel-access";
import { SEND_GUARD_WITH } from "@/lib/channel-send-guard";
import {
  effectiveSettingsForUsers,
  usersWantingAllMessages,
} from "./notification-settings.service";
import { callRecordFields } from "./call.service";

const messageHistoryLog = clog("message-history");

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ReactionGroup {
  emoji: string;
  user_ids: string[];
}

export interface Attachment {
  id: string;
  filename: string;
  file_key: string;
  content_type: string | null;
  size_bytes: number;
  is_nsfw: boolean;
  url: string;
}

interface FormattedReaction {
  emoji: string;
  count: number;
  me: boolean;
  users: string[];
}

export interface ReplyPreview {
  id: string;
  content: string;
  author_id: string;
  author: {
    id: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
    avatar_display?: AvatarDisplay | string | null;
  };
  attachment_count: number;
}

export interface FormattedMessage {
  id: unknown;
  channel_id: unknown;
  author_id: unknown;
  author: {
    id: unknown;
    username: string;
    display_name: unknown;
    avatar_url: unknown;
    avatar_display?: unknown;
  };
  content: unknown;
  reply_to_id: unknown;
  reply_to?: ReplyPreview;
  attachment_count?: number;
  is_pinned: boolean;
  created_at: unknown;
  updated_at: unknown;
  attachments: Attachment[];
  reactions: FormattedReaction[];
  reply_count?: number;
  nonce?: string;
  [key: string]: unknown;
}

// ─── batchFetchReactions ─────────────────────────────────────────────────────

function reactionsStatement(
  db: D1Database,
  messageIds: readonly string[],
): D1PreparedStatement {
  const placeholders = messageIds.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT message_id, emoji, user_id FROM message_reactions
       WHERE message_id IN (${placeholders})
       ORDER BY created_at ASC`,
    )
    .bind(...messageIds);
}

function groupReactions(
  results: readonly Record<string, unknown>[] | undefined,
): Record<string, ReactionGroup[]> {
  const map: Record<string, ReactionGroup[]> = {};
  for (const r of results ?? []) {
    const msgId = r.message_id as string;
    const emoji = r.emoji as string;
    const uid = r.user_id as string;
    if (!map[msgId]) map[msgId] = [];
    let existing = map[msgId].find((e) => e.emoji === emoji);
    if (!existing) {
      existing = { emoji, user_ids: [] };
      map[msgId].push(existing);
    }
    existing.user_ids.push(uid);
  }
  return map;
}

export async function batchFetchReactions(
  db: D1Database,
  messageIds: string[],
): Promise<Record<string, ReactionGroup[]>> {
  if (messageIds.length === 0) return {};

  const { results } = await reactionsStatement(db, messageIds).all();
  return groupReactions(results);
}

// ─── batchFetchAttachments ───────────────────────────────────────────────────

function attachmentsStatement(
  db: D1Database,
  messageIds: readonly string[],
): D1PreparedStatement {
  const placeholders = messageIds.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT id, message_id, filename, file_key, content_type, size_bytes, is_nsfw
       FROM attachments
       WHERE message_id IN (${placeholders})
       ORDER BY created_at ASC`,
    )
    .bind(...messageIds);
}

function groupAttachments(
  results: readonly Record<string, unknown>[] | undefined,
): Record<string, Attachment[]> {
  const map: Record<string, Attachment[]> = {};
  for (const r of results ?? []) {
    const msgId = r.message_id as string;
    if (!map[msgId]) map[msgId] = [];
    map[msgId].push({
      id: r.id as string,
      filename: r.filename as string,
      file_key: r.file_key as string,
      content_type: r.content_type as string | null,
      size_bytes: r.size_bytes as number,
      is_nsfw: r.is_nsfw === 1,
      url: proxyAttachmentUrlForDelivery(r.file_key as string),
    });
  }
  return map;
}

export async function batchFetchAttachments(
  db: D1Database,
  messageIds: string[],
): Promise<Record<string, Attachment[]>> {
  if (messageIds.length === 0) return {};

  const { results } = await attachmentsStatement(db, messageIds).all();
  return groupAttachments(results);
}

// ─── formatMessageRow ────────────────────────────────────────────────────────

export function formatMessageRow(
  row: Record<string, unknown>,
  currentUserId: string,
  reactionsByMessage: Record<string, ReactionGroup[]>,
  attachmentsByMessage: Record<string, Attachment[]>,
  replyPreviews?: Record<string, ReplyPreview>,
): FormattedMessage {
  const msgId = row.id as string;
  const replyData =
    row.reply_to_id && replyPreviews
      ? replyPreviews[row.reply_to_id as string]
      : undefined;
  return {
    id: row.id,
    channel_id: row.channel_id,
    author_id: row.author_id,
    author: {
      id: row.author_id,
      username: (row.author_username as string) ?? "Unknown",
      display_name: (row.author_display_name as string) ?? null,
      avatar_url: proxyAvatarUrlForDelivery(row.author_avatar_url),
      avatar_display: row.author_avatar_display,
    },
    content: row.content,
    content_revision: Number(row.content_revision ?? 0),
    reply_to_id: row.reply_to_id,
    reply_to: replyData,
    attachment_count: (row.attachment_count as number) ?? 0,
    is_pinned: !!row.is_pinned,
    created_at: row.created_at,
    updated_at: row.updated_at,
    attachments: attachmentsByMessage[msgId] ?? [],
    reactions: (reactionsByMessage[msgId] ?? []).map((r) => ({
      emoji: r.emoji,
      count: r.user_ids.length,
      me: r.user_ids.includes(currentUserId),
      users: r.user_ids,
    })),
    embeds: row.embeds
      ? proxyEmbedsForDelivery(parseStoredEmbeds(row.embeds))
      : undefined,
    reply_count: (row.reply_count as number) ?? 0,
    // A DM call record: `type: "call"` and its outcome.
    ...callRecordFields(row),
  };
}

// ─── addReaction ─────────────────────────────────────────────────────────────

export async function addReaction(
  db: D1Database,
  channelId: string,
  userId: string,
  messageId: string,
  emoji: string,
): Promise<{ broadcast: BroadcastDescriptor }> {
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO message_reactions (message_id, user_id, emoji, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
    )
    .bind(messageId, userId, emoji, now)
    .run();

  return {
    broadcast: {
      type: "channel",
      target: channelId,
      event: "REACTION_ADD",
      data: {
        message_id: messageId,
        channel_id: channelId,
        user_id: userId,
        emoji,
      },
    },
  };
}

// ─── removeReaction ──────────────────────────────────────────────────────────

export async function removeReaction(
  db: D1Database,
  channelId: string,
  userId: string,
  messageId: string,
  emoji: string,
): Promise<{ broadcast?: BroadcastDescriptor }> {
  const result = await db
    .prepare(
      `DELETE FROM message_reactions
       WHERE message_id = ?
         AND user_id = ?
         AND emoji = ?
         AND EXISTS (
           SELECT 1 FROM messages
           WHERE messages.id = message_reactions.message_id
             AND messages.channel_id = ?
         )`,
    )
    .bind(messageId, userId, emoji, channelId)
    .run();

  if (typeof result.meta?.changes === "number" && result.meta.changes === 0) {
    return {};
  }

  return {
    broadcast: {
      type: "channel",
      target: channelId,
      event: "REACTION_REMOVE",
      data: {
        message_id: messageId,
        channel_id: channelId,
        user_id: userId,
        emoji,
      },
    },
  };
}

// ─── markChannelAsRead ───────────────────────────────────────────────────────

export async function markChannelAsRead(
  db: D1Database,
  userId: string,
  channelId: string,
): Promise<{ channel_id: string; last_read_at: string }> {
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO read_states (user_id, channel_id, last_read_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, channel_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    )
    .bind(userId, channelId, now)
    .run();

  return { channel_id: channelId, last_read_at: now };
}

function timestampBefore(value: string): string {
  const direct = Date.parse(value);
  const parsed = Number.isNaN(direct)
    ? Date.parse(`${value.replace(" ", "T")}Z`)
    : direct;

  if (Number.isNaN(parsed)) {
    return new Date(0).toISOString();
  }

  return new Date(Math.max(0, parsed - 1)).toISOString();
}

// ─── markChannelUnreadFromMessage ───────────────────────────────────────────

export async function markChannelUnreadFromMessage(
  db: D1Database,
  userId: string,
  channelId: string,
  messageId: string,
): Promise<{ channel_id: string; last_read_at: string }> {
  const message = (await db
    .prepare(`SELECT created_at FROM messages WHERE id = ? AND channel_id = ?`)
    .bind(messageId, channelId)
    .first()) as { created_at: string } | null;

  if (!message) {
    throw ServiceError.notFound("Message not found");
  }

  const lastReadAt = timestampBefore(message.created_at);

  await db
    .prepare(
      `INSERT INTO read_states (user_id, channel_id, last_read_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, channel_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    )
    .bind(userId, channelId, lastReadAt)
    .run();

  return { channel_id: channelId, last_read_at: lastReadAt };
}

// ─── pinMessage ──────────────────────────────────────────────────────────────

export async function pinMessage(
  db: D1Database,
  channelId: string,
  messageId: string,
): Promise<{ broadcast: BroadcastDescriptor }> {
  const msg = (await db
    .prepare(
      `SELECT id, channel_id, is_pinned FROM messages WHERE id = ? AND channel_id = ?`,
    )
    .bind(messageId, channelId)
    .first()) as { id: string } | null;

  if (!msg) {
    throw ServiceError.notFound("Message not found");
  }

  // Check pin limit (50 per channel)
  const { results: pinCount } = await db
    .prepare(
      `SELECT COUNT(*) as count FROM messages WHERE channel_id = ? AND is_pinned = 1`,
    )
    .bind(channelId)
    .all();
  const count =
    ((pinCount?.[0] as Record<string, unknown>)?.count as number) ?? 0;
  if (count >= 50) {
    throw ServiceError.badRequest("Maximum 50 pinned messages per channel");
  }

  await db
    .prepare(`UPDATE messages SET is_pinned = 1 WHERE id = ?`)
    .bind(messageId)
    .run();

  return {
    broadcast: {
      type: "channel",
      target: channelId,
      event: "MESSAGE_PIN",
      data: { id: messageId, channel_id: channelId, is_pinned: true },
    },
  };
}

// ─── unpinMessage ────────────────────────────────────────────────────────────

export async function unpinMessage(
  db: D1Database,
  channelId: string,
  messageId: string,
): Promise<{ broadcast: BroadcastDescriptor }> {
  const msg = (await db
    .prepare(
      `SELECT id, channel_id, is_pinned FROM messages WHERE id = ? AND channel_id = ?`,
    )
    .bind(messageId, channelId)
    .first()) as { id: string } | null;

  if (!msg) {
    throw ServiceError.notFound("Message not found");
  }

  await db
    .prepare(`UPDATE messages SET is_pinned = 0 WHERE id = ?`)
    .bind(messageId)
    .run();

  return {
    broadcast: {
      type: "channel",
      target: channelId,
      event: "MESSAGE_UNPIN",
      data: {
        id: messageId,
        channel_id: channelId,
        is_pinned: false,
      },
    },
  };
}

// ─── fetchChannelThreads ─────────────────────────────────────────────────────

export interface ThreadItem {
  id: string;
  content: string;
  author: {
    id: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
  };
  reply_count: number;
  last_reply_at: string;
  created_at: string;
}

export async function fetchChannelThreads(
  db: D1Database,
  channelId: string,
  opts: { limit?: number } = {},
): Promise<ThreadItem[]> {
  const limit = Math.min(opts.limit ?? 30, 50);

  const { results } = await db
    .prepare(
      `SELECT m.id, m.content, m.author_id, m.created_at,
            u.username as author_username, u.display_name as author_display_name, u.avatar_url as author_avatar_url,
            COUNT(r.id) as reply_count,
            MAX(r.created_at) as last_reply_at
     FROM messages m
     LEFT JOIN users u ON u.id = m.author_id
     INNER JOIN messages r ON r.reply_to_id = m.id
     WHERE m.channel_id = ?
     GROUP BY m.id
     ORDER BY last_reply_at DESC
     LIMIT ?`,
    )
    .bind(channelId, limit)
    .all();

  return (results ?? []).map((row: Record<string, unknown>) => ({
    id: row.id as string,
    content: (row.content as string).slice(0, 200),
    author: {
      id: row.author_id as string,
      username: (row.author_username as string) ?? "Unknown",
      display_name: (row.author_display_name as string) ?? null,
      avatar_url: (row.author_avatar_url as string) ?? null,
    },
    reply_count: row.reply_count as number,
    last_reply_at: row.last_reply_at as string,
    created_at: row.created_at as string,
  }));
}

// ─── batchFetchReplyPreviews ─────────────────────────────────────────────────

function replyPreviewStatements(
  db: D1Database,
  uniqueIds: readonly string[],
  // When given, only a message in this channel can be previewed.
  channelId?: string,
): [D1PreparedStatement, D1PreparedStatement] {
  const placeholders = uniqueIds.map(() => "?").join(",");
  return [
    db
      .prepare(
        `SELECT m.id, m.content, m.author_id, u.username as author_username, u.display_name as author_display_name, u.avatar_url as author_avatar_url, u.avatar_display as author_avatar_display
     FROM messages m LEFT JOIN users u ON u.id = m.author_id
     WHERE m.id IN (${placeholders})${channelId === undefined ? "" : " AND m.channel_id = ?"}`,
      )
      .bind(...uniqueIds, ...(channelId === undefined ? [] : [channelId])),
    db
      .prepare(
        `SELECT message_id, COUNT(*) as attachment_count
       FROM attachments
       WHERE message_id IN (${placeholders})
       GROUP BY message_id`,
      )
      .bind(...uniqueIds),
  ];
}

function buildReplyPreviews(
  messageResults: readonly Record<string, unknown>[] | undefined,
  attachmentResults: readonly Record<string, unknown>[] | undefined,
): Record<string, ReplyPreview> {
  const result: Record<string, ReplyPreview> = {};
  const attachmentCountByMessageId: Record<string, number> = {};
  for (const row of attachmentResults ?? []) {
    attachmentCountByMessageId[row.message_id as string] =
      Number(row.attachment_count) || 0;
  }

  for (const r of messageResults ?? []) {
    result[r.id as string] = {
      id: r.id as string,
      content: (r.content as string).slice(0, 200),
      author_id: r.author_id as string,
      author: {
        id: r.author_id as string,
        username: (r.author_username as string) ?? "Unknown",
        display_name: (r.author_display_name as string) ?? null,
        avatar_url: (r.author_avatar_url as string) ?? null,
        avatar_display: r.author_avatar_display as string | null,
      },
      attachment_count: attachmentCountByMessageId[r.id as string] ?? 0,
    };
  }
  return result;
}

export async function batchFetchReplyPreviews(
  db: D1Database,
  replyToIds: string[],
): Promise<Record<string, ReplyPreview>> {
  if (replyToIds.length === 0) return {};

  const [messages, attachments] = replyPreviewStatements(db, [
    ...new Set(replyToIds),
  ]);
  const [{ results: messageResults }, { results: attachmentResults }] =
    await Promise.all([messages.all(), attachments.all()]);
  return buildReplyPreviews(messageResults, attachmentResults);
}

// ─── MESSAGE_SELECT (shared SQL fragment) ────────────────────────────────────

const MESSAGE_SELECT = `SELECT m.*, u.username as author_username, u.display_name as author_display_name, u.avatar_url as author_avatar_url, u.avatar_display as author_avatar_display,
  (SELECT COUNT(*) FROM messages r WHERE r.reply_to_id = m.id) as reply_count
  FROM messages m LEFT JOIN users u ON u.id = m.author_id`;

// ─── fetchMessageRows (raw query + cursor logic) ─────────────────────────────

export interface ListMessagesOpts {
  limit?: number;
  before?: string | null;
  after?: string | null;
  around?: string | null;
}

export function normalizeMessageLimit(
  value: number | string | null | undefined,
): number {
  if (value === null || value === undefined) return 50;

  const normalized = typeof value === "string" ? value.trim() : value;
  if (normalized === "") return 50;

  const numeric =
    typeof normalized === "number" ? normalized : Number(normalized);
  if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) return 50;

  return Math.min(Math.max(numeric, 1), 100);
}

function parseMessageCursor(cursor: string | null | undefined): {
  createdAt: string;
  id: string | null;
} | null {
  if (!cursor) return null;
  const separator = cursor.indexOf("|");
  if (separator === -1) return { createdAt: cursor, id: null };
  const createdAt = cursor.slice(0, separator);
  const id = cursor.slice(separator + 1);
  return createdAt && id ? { createdAt, id } : { createdAt: cursor, id: null };
}

export interface ListMessagesResult {
  rows: Record<string, unknown>[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  mode: "around" | "after" | "before" | "latest";
}

// The newest page and the pages either side of a cursor are read in ONE
// batch: the page, then the reactions, attachments and reply previews of its
// rows. Those read the page's ids through the same window the page uses (a
// subquery), so none of them waits on the page's rows. "Around" has two sides
// and stays on `fetchMessageRows`.

interface PageWindow {
  mode: "latest" | "before" | "after";
  where: string;
  order: string;
  binds: unknown[];
  limit: number;
}

/** What `messagePageStatements` sent, for `parseMessagePage` to read. */
export interface MessagePagePlan {
  statements: D1PreparedStatement[];
  window: PageWindow;
}

function pageWindow(
  channelId: string,
  opts: ListMessagesOpts,
): PageWindow | null {
  if (opts.around) return null;
  const limit = normalizeMessageLimit(opts.limit);

  if (opts.before) {
    const cursor = parseMessageCursor(opts.before);
    return {
      mode: "before",
      limit,
      order: "m.created_at DESC, m.id DESC",
      ...(cursor?.id
        ? {
            where:
              "m.channel_id = ? AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))",
            binds: [channelId, cursor.createdAt, cursor.createdAt, cursor.id],
          }
        : {
            where: "m.channel_id = ? AND m.created_at < ?",
            binds: [channelId, cursor?.createdAt ?? opts.before],
          }),
    };
  }

  if (opts.after) {
    const cursor = parseMessageCursor(opts.after);
    return {
      mode: "after",
      limit,
      order: "m.created_at ASC, m.id ASC",
      ...(cursor?.id
        ? {
            where:
              "m.channel_id = ? AND (m.created_at > ? OR (m.created_at = ? AND m.id > ?))",
            binds: [channelId, cursor.createdAt, cursor.createdAt, cursor.id],
          }
        : {
            where: "m.channel_id = ? AND m.created_at > ?",
            binds: [channelId, cursor?.createdAt ?? opts.after],
          }),
    };
  }

  return {
    mode: "latest",
    limit,
    order: "m.created_at DESC, m.id DESC",
    where: "m.channel_id = ?",
    binds: [channelId],
  };
}

/**
 * The five statements that read a page (the rows, reactions, attachments,
 * reply previews and their attachment counts), for a caller that adds them to
 * a batch of its own; `parseMessagePage` reads their results. Null for an
 * "around" page.
 */
export function messagePageStatements(
  db: D1Database,
  channelId: string,
  opts: ListMessagesOpts = {},
): MessagePagePlan | null {
  const window = pageWindow(channelId, opts);
  if (window === null) return null;
  const binds = [...window.binds, window.limit + 1];
  const pageIds = `SELECT m.id AS id, m.reply_to_id AS reply_to_id FROM messages m WHERE ${window.where} ORDER BY ${window.order} LIMIT ?`;
  const ids = `(SELECT id FROM (${pageIds}))`;
  const replyIds = `(SELECT reply_to_id FROM (${pageIds}) WHERE reply_to_id IS NOT NULL)`;
  return {
    window,
    statements: [
      db
        .prepare(
          `${MESSAGE_SELECT} WHERE ${window.where} ORDER BY ${window.order} LIMIT ?`,
        )
        .bind(...binds),
      db
        .prepare(
          `SELECT message_id, emoji, user_id FROM message_reactions
       WHERE message_id IN ${ids}
       ORDER BY created_at ASC`,
        )
        .bind(...binds),
      db
        .prepare(
          `SELECT id, message_id, filename, file_key, content_type, size_bytes, is_nsfw
       FROM attachments
       WHERE message_id IN ${ids}
       ORDER BY created_at ASC`,
        )
        .bind(...binds),
      db
        .prepare(
          `SELECT m.id, m.content, m.author_id, u.username as author_username, u.display_name as author_display_name, u.avatar_url as author_avatar_url, u.avatar_display as author_avatar_display
     FROM messages m LEFT JOIN users u ON u.id = m.author_id
     WHERE m.id IN ${replyIds}`,
        )
        .bind(...binds),
      db
        .prepare(
          `SELECT message_id, COUNT(*) as attachment_count
       FROM attachments
       WHERE message_id IN ${replyIds}
       GROUP BY message_id`,
        )
        .bind(...binds),
    ],
  };
}

/** The page `messagePageStatements` read, formatted for `userId`. */
export function parseMessagePage(
  plan: MessagePagePlan,
  results: ReadonlyArray<D1Result<unknown>>,
  userId: string,
): {
  messages: FormattedMessage[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  mode: "latest" | "before" | "after";
} {
  const { mode, limit } = plan.window;
  const found = (results[0]?.results ?? []) as Record<string, unknown>[];
  const hasMore = found.length > limit;
  const rows =
    mode === "after" ? found.slice(0, limit) : found.slice(0, limit).reverse();
  const at = (index: number) =>
    (results[index]?.results ?? []) as Record<string, unknown>[];

  const reactionsByMessage = groupReactions(at(1));
  const attachmentsByMessage = groupAttachments(at(2));
  const replyPreviews = buildReplyPreviews(at(3), at(4));
  return {
    messages: rows.map((row) =>
      formatMessageRow(
        row,
        userId,
        reactionsByMessage,
        attachmentsByMessage,
        replyPreviews,
      ),
    ),
    hasMoreBefore: mode !== "after" && hasMore,
    hasMoreAfter: mode === "after" && hasMore,
    mode,
  };
}

export async function fetchMessageRows(
  db: D1Database,
  channelId: string,
  opts: ListMessagesOpts = {},
): Promise<ListMessagesResult> {
  const limit = normalizeMessageLimit(opts.limit);
  let rows: Record<string, unknown>[];
  let hasMoreBefore = false;
  let hasMoreAfter = false;

  if (opts.around) {
    const halfBefore = 25;
    const halfAfter = 24;

    // One batch (one D1 round trip) for both sides of the anchor: the anchor
    // is a CTE the statements read, not a JS value fed from a previous query.
    // The "before" side includes the anchor, so it is empty only when the
    // anchor does not exist in this channel.
    const ANCHOR = `WITH anchor AS (SELECT id, created_at FROM messages WHERE id = ? AND channel_id = ?)`;
    const [beforeResult, afterResult] = await db.batch([
      db
        .prepare(
          `${ANCHOR} ${MESSAGE_SELECT} WHERE m.channel_id = ? AND (m.created_at < (SELECT created_at FROM anchor) OR (m.created_at = (SELECT created_at FROM anchor) AND m.id <= (SELECT id FROM anchor))) ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
        )
        .bind(opts.around, channelId, channelId, halfBefore + 1),
      db
        .prepare(
          `${ANCHOR} ${MESSAGE_SELECT} WHERE m.channel_id = ? AND (m.created_at > (SELECT created_at FROM anchor) OR (m.created_at = (SELECT created_at FROM anchor) AND m.id > (SELECT id FROM anchor))) ORDER BY m.created_at ASC, m.id ASC LIMIT ?`,
        )
        .bind(opts.around, channelId, channelId, halfAfter + 1),
    ]);
    const beforeRows = beforeResult?.results as
      | Record<string, unknown>[]
      | undefined;
    const afterRows = afterResult?.results as
      | Record<string, unknown>[]
      | undefined;

    if (!beforeRows || beforeRows.length === 0) {
      throw ServiceError.notFound("Message not found");
    }

    hasMoreBefore = (beforeRows?.length ?? 0) > halfBefore;
    hasMoreAfter = (afterRows?.length ?? 0) > halfAfter;

    const beforeSlice = (beforeRows ?? []).slice(0, halfBefore).reverse();
    const afterSlice = (afterRows ?? []).slice(0, halfAfter);
    rows = [...beforeSlice, ...afterSlice];

    return { rows, hasMoreBefore, hasMoreAfter, mode: "around" };
  }

  if (opts.before) {
    const cursor = parseMessageCursor(opts.before);
    const { results } = cursor?.id
      ? await db
          .prepare(
            `${MESSAGE_SELECT} WHERE m.channel_id = ? AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?)) ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
          )
          .bind(
            channelId,
            cursor.createdAt,
            cursor.createdAt,
            cursor.id,
            limit + 1,
          )
          .all()
      : await db
          .prepare(
            `${MESSAGE_SELECT} WHERE m.channel_id = ? AND m.created_at < ? ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
          )
          .bind(channelId, cursor?.createdAt ?? opts.before, limit + 1)
          .all();
    hasMoreBefore = (results?.length ?? 0) > limit;
    rows = (results ?? []).slice(0, limit).reverse();
    return { rows, hasMoreBefore, hasMoreAfter: false, mode: "before" };
  }

  if (opts.after) {
    const cursor = parseMessageCursor(opts.after);
    const { results } = cursor?.id
      ? await db
          .prepare(
            `${MESSAGE_SELECT} WHERE m.channel_id = ? AND (m.created_at > ? OR (m.created_at = ? AND m.id > ?)) ORDER BY m.created_at ASC, m.id ASC LIMIT ?`,
          )
          .bind(
            channelId,
            cursor.createdAt,
            cursor.createdAt,
            cursor.id,
            limit + 1,
          )
          .all()
      : await db
          .prepare(
            `${MESSAGE_SELECT} WHERE m.channel_id = ? AND m.created_at > ? ORDER BY m.created_at ASC, m.id ASC LIMIT ?`,
          )
          .bind(channelId, cursor?.createdAt ?? opts.after, limit + 1)
          .all();
    hasMoreAfter = (results?.length ?? 0) > limit;
    rows = (results ?? []).slice(0, limit);
    return { rows, hasMoreBefore: false, hasMoreAfter, mode: "after" };
  }

  // Default: latest N messages
  const { results } = await db
    .prepare(
      `${MESSAGE_SELECT} WHERE m.channel_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
    )
    .bind(channelId, limit + 1)
    .all();
  hasMoreBefore = (results?.length ?? 0) > limit;
  rows = (results ?? []).slice(0, limit).reverse();
  return { rows, hasMoreBefore, hasMoreAfter: false, mode: "latest" };
}

// ─── listMessages (full pipeline: fetch + format) ────────────────────────────

export async function listMessages(
  db: D1Database,
  channelId: string,
  userId: string,
  opts: ListMessagesOpts = {},
): Promise<{
  messages: FormattedMessage[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  mode: string;
}> {
  const startedAt = Date.now();
  const plan = messagePageStatements(db, channelId, opts);
  if (plan !== null) {
    const page = parseMessagePage(
      plan,
      await db.batch(plan.statements),
      userId,
    );
    logHistoryPage(channelId, page, startedAt);
    return page;
  }
  const { rows, hasMoreBefore, hasMoreAfter, mode } = await fetchMessageRows(
    db,
    channelId,
    opts,
  );

  const messageIds = rows.map((r) => r.id as string);
  const replyToIds = rows
    .map((r) => r.reply_to_id as string | null)
    .filter((id): id is string => !!id);

  // Everything that hangs off the page's rows goes out as ONE batch (one D1
  // round trip): reactions, attachments and the reply previews.
  const uniqueReplyIds = [...new Set(replyToIds)];
  const statements: D1PreparedStatement[] = [];
  let reactionsAt: number | undefined;
  let attachmentsAt: number | undefined;
  let replyMessagesAt: number | undefined;
  if (messageIds.length > 0) {
    reactionsAt = statements.push(reactionsStatement(db, messageIds)) - 1;
    attachmentsAt = statements.push(attachmentsStatement(db, messageIds)) - 1;
  }
  if (uniqueReplyIds.length > 0) {
    const [replyMessages, replyAttachments] = replyPreviewStatements(
      db,
      uniqueReplyIds,
    );
    replyMessagesAt = statements.push(replyMessages) - 1;
    statements.push(replyAttachments);
  }
  const batched = statements.length > 0 ? await db.batch(statements) : [];
  const resultsAt = (index: number | undefined) =>
    index === undefined
      ? undefined
      : (batched[index]?.results as Record<string, unknown>[] | undefined);

  const reactionsByMessage = groupReactions(resultsAt(reactionsAt));
  const attachmentsByMessage = groupAttachments(resultsAt(attachmentsAt));
  const replyPreviews =
    replyMessagesAt === undefined
      ? {}
      : buildReplyPreviews(
          resultsAt(replyMessagesAt),
          resultsAt(replyMessagesAt + 1),
        );

  const messages = rows.map((row) =>
    formatMessageRow(
      row,
      userId,
      reactionsByMessage,
      attachmentsByMessage,
      replyPreviews,
    ),
  );

  const page = { messages, hasMoreBefore, hasMoreAfter, mode };
  logHistoryPage(channelId, page, startedAt);
  return page;
}

/**
 * The caller's access to the channel and the page they asked for, from ONE
 * D1 round trip: the access check's four statements and the page's five go
 * out together. The page is read whether or not access is granted, but it
 * is only ever handed back with the access that allows it (`access` null:
 * the caller sends nothing from it).
 *
 * Null when the page cannot be read this way (an "around" page) or the batch
 * failed; the caller then checks access and reads the page as it did before.
 */
export async function readHistoryPage(
  db: D1Database,
  userId: string,
  channelId: string,
  opts: ListMessagesOpts = {},
): Promise<{
  access: ChannelAccess | null;
  page: ReturnType<typeof parseMessagePage> | null;
} | null> {
  try {
    const startedAt = Date.now();
    const plan = messagePageStatements(db, channelId, opts);
    if (plan === null) return null;
    const results = await db.batch([
      ...channelAccessStatements(db, userId, channelId),
      ...plan.statements,
    ]);
    const access = parseChannelAccess(results.slice(0, 4), userId);
    if (access === null) return { access: null, page: null };
    const page = parseMessagePage(plan, results.slice(4), userId);
    logHistoryPage(channelId, page, startedAt);
    return { access, page };
  } catch (error) {
    // Only a database missing something the batch needs (a column, a table)
    // is read the slower way; any other failure is the caller's to see.
    if (!isSchemaError(error)) throw error;
    messageHistoryLog.warn("History batch failed, reading apart", error);
    return null;
  }
}

/** Logs a page that was read: how many messages and embeds, and how long. */
export function logHistoryPage(
  channelId: string,
  page: { messages: readonly FormattedMessage[]; mode: string },
  startedAt: number,
): void {
  messageHistoryLog.info("History page loaded", {
    channelId,
    mode: page.mode,
    rowCount: page.messages.length,
    embedCount: page.messages.reduce(
      (count, message) =>
        count + (Array.isArray(message.embeds) ? message.embeds.length : 0),
      0,
    ),
    durationMs: Date.now() - startedAt,
  });
}

export interface MessageEmbedUpdate {
  id: string;
  channel_id: string;
  content_revision: number;
  embeds: EmbedInfo[];
}

function parseStoredEmbeds(value: unknown): EmbedInfo[] {
  if (Array.isArray(value)) return value as EmbedInfo[];
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as EmbedInfo[]) : [];
  } catch {
    return [];
  }
}

const SOCIAL_EMBED_REFRESH_TTL = 20 * 60;

function socialEmbedRefreshCacheKey(url: string): string {
  return `v1:embed-refresh:${url}`;
}

async function wereSocialEmbedsRecentlyRefreshed(
  embeds: EmbedInfo[],
): Promise<boolean> {
  if (embeds.length === 0) return true;
  const hits = await Promise.all(
    embeds.map((embed) => cacheGet(socialEmbedRefreshCacheKey(embed.url))),
  );
  return hits.every((hit) => hit !== null);
}

function markSocialEmbedsRefreshed(embeds: EmbedInfo[]): void {
  for (const embed of embeds) {
    cacheSet(
      socialEmbedRefreshCacheKey(embed.url),
      true,
      SOCIAL_EMBED_REFRESH_TTL,
    ).catch(() => undefined);
  }
}

export async function refreshMessageEmbeds(
  db: D1Database,
  channelId: string,
  messageIds: string[],
): Promise<MessageEmbedUpdate[]> {
  const ids = [...new Set(messageIds)].slice(0, 50);
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => "?").join(", ");
  const { results } = await db
    .prepare(
      `SELECT id, channel_id, embeds, content_revision
       FROM messages WHERE channel_id = ? AND id IN (${placeholders})`,
    )
    .bind(channelId, ...ids)
    .all();

  const updates = await Promise.all(
    (results ?? []).map(async (row: Record<string, unknown>) => {
      const embeds = parseStoredEmbeds(row.embeds);
      if (embeds.length === 0) return null;
      if (await wereSocialEmbedsRecentlyRefreshed(embeds)) return null;

      const refreshedEmbeds = await hydrateSocialEmbeds(embeds);
      markSocialEmbedsRefreshed(embeds);
      if (refreshedEmbeds === embeds) return null;

      const capturedChannelId = String(row.channel_id ?? channelId);
      const capturedRevision = Number(row.content_revision ?? 0);
      const updateResult = await db
        .prepare(
          `UPDATE messages SET embeds = ?
           WHERE id = ? AND channel_id = ? AND content_revision = ?
             AND COALESCE(embeds, '[]') = ?`,
        )
        .bind(
          JSON.stringify(refreshedEmbeds),
          row.id,
          capturedChannelId,
          capturedRevision,
          JSON.stringify(embeds),
        )
        .run();
      if (Number(updateResult.meta?.changes ?? 0) !== 1) return null;

      return {
        id: String(row.id),
        channel_id: capturedChannelId,
        content_revision: capturedRevision,
        embeds: proxyEmbedsForDelivery(refreshedEmbeds),
      } satisfies MessageEmbedUpdate;
    }),
  );

  return updates.filter(
    (update): update is MessageEmbedUpdate => update !== null,
  );
}

export interface MessagePostprocessingTask {
  messageId: string;
  channelId: string;
  revision: number;
  notify?: boolean;
}

type MessagePostprocessingBroadcastTarget =
  | { kind: "server"; id: string }
  | { kind: "channel"; id: string }
  | { kind: "user"; id: string };

export type MessagePostprocessingBroadcast = (
  target: MessagePostprocessingBroadcastTarget,
  event: string,
  data: Record<string, unknown>,
) => Promise<void>;

export interface MessagePostprocessingOutcome {
  /**
   * At least one URL failed transiently. Whatever did resolve is already
   * stored and broadcast; the caller should re-run the embed step later
   * (without notifications) instead of clearing the job.
   */
  retryEmbeds: boolean;
}

export interface MessagePostprocessingOptions {
  genId?: () => string;
  /**
   * Sends the pushes for notifications delivered for the first time. Runs
   * alongside the gateway broadcasts and must not throw.
   */
  push?: (pushes: MessagePush[]) => Promise<void>;
}

export async function processMessagePostprocessingTask(
  db: D1Database,
  task: MessagePostprocessingTask,
  broadcast: MessagePostprocessingBroadcast,
  {
    genId = () => crypto.randomUUID(),
    push,
  }: MessagePostprocessingOptions = {},
): Promise<MessagePostprocessingOutcome> {
  const message = (await db
    .prepare(
      `SELECT m.id, m.channel_id, m.author_id, m.content, m.reply_to_id,
              m.content_revision, m.embeds,
              u.username as author_username, u.display_name as author_display_name,
              u.avatar_url as author_avatar_url, c.server_id
       FROM messages m
       LEFT JOIN users u ON u.id = m.author_id
       LEFT JOIN channels c ON c.id = m.channel_id
       WHERE m.id = ? AND m.channel_id = ?`,
    )
    .bind(task.messageId, task.channelId)
    .first()) as Record<string, unknown> | null;

  if (!message || Number(message.content_revision) !== task.revision) {
    return { retryEmbeds: false };
  }

  const isCurrentRevision = async (): Promise<boolean> => {
    const current = (await db
      .prepare(
        `SELECT content_revision FROM messages
         WHERE id = ? AND channel_id = ?`,
      )
      .bind(task.messageId, task.channelId)
      .first()) as { content_revision: number } | null;
    return !!current && Number(current.content_revision) === task.revision;
  };

  // Notifications do not depend on embeds: they go out while the embeds
  // resolve instead of waiting on the slowest link preview.
  let revisionChanged = false;
  let notificationsSent = 0;
  const notifyStep =
    task.notify !== false
      ? sendPostprocessingNotifications(db, task, message, genId, {
          broadcast,
          push,
          isCurrentRevision,
        }).then(({ current, sent }) => {
          if (!current) revisionChanged = true;
          notificationsSent = sent;
        })
      : Promise.resolve();
  const embedStep = processPostprocessingEmbeds(
    db,
    task,
    message,
    broadcast,
    isCurrentRevision,
  );
  // Both run to the end before a failure in either is reported.
  const [embedResult, notifyResult] = await Promise.allSettled([
    embedStep,
    notifyStep,
  ]);
  // A failed notification step redelivers the whole task (notifications are
  // idempotent by ID), as before.
  if (notifyResult.status === "rejected") throw notifyResult.reason;
  if (embedResult.status === "rejected") {
    // Nothing else went out: redeliver the task, as before.
    if (notificationsSent === 0) throw embedResult.reason;
    // Notifications already went out: retry only the embeds (the deferred
    // job runs with notify off) instead of redelivering the task, which
    // would broadcast the same notifications again.
    console.error("Message embed postprocessing failed", embedResult.reason);
    return { retryEmbeds: !revisionChanged };
  }

  return {
    retryEmbeds: !revisionChanged && embedResult.value.hadFailures,
  };
}

async function processPostprocessingEmbeds(
  db: D1Database,
  task: MessagePostprocessingTask,
  message: Record<string, unknown>,
  broadcast: MessagePostprocessingBroadcast,
  isCurrentRevision: () => Promise<boolean>,
): Promise<{ hadFailures: boolean }> {
  const storedEmbeds = parseStoredEmbeds(message.embeds);
  // A URL that fails transiently keeps its stored embed (matched by URL);
  // every URL that resolved is written now rather than waiting for the
  // slowest provider. Before, one failing link dropped every embed in the
  // message and the job was then cleared, so the retry never ran.
  const extraction = await extractAndProcessEmbedsWithStatus(
    String(message.content ?? "").trim(),
    { previous: storedEmbeds },
  );
  const embeds = extraction.embeds;
  const nextEmbeds = JSON.stringify(embeds);
  const currentEmbeds = JSON.stringify(storedEmbeds);
  const embedsChanged = currentEmbeds !== nextEmbeds;
  const serverId =
    typeof message.server_id === "string" ? message.server_id : null;

  let embedWriteWon = true;
  if (embedsChanged) {
    const updateResult = await db
      .prepare(
        `UPDATE messages SET embeds = ?
          WHERE id = ? AND channel_id = ? AND content_revision = ?
            AND COALESCE(embeds, '[]') = ?`,
      )
      .bind(
        nextEmbeds,
        task.messageId,
        task.channelId,
        task.revision,
        currentEmbeds,
      )
      .run();
    embedWriteWon = Number(updateResult.meta?.changes ?? 0) === 1;
  }

  const embedUpdate = {
    id: task.messageId,
    channel_id: task.channelId,
    content_revision: task.revision,
    embeds: proxyEmbedsForDelivery(embeds),
  };
  const emitEmbedUpdate = async (
    target: MessagePostprocessingBroadcastTarget,
  ): Promise<void> => {
    if (!(await isCurrentRevision())) return;
    await broadcast(target, "MESSAGE_UPDATE", embedUpdate);
  };

  const shouldEmitEmbedUpdate =
    embedWriteWon &&
    (embedsChanged ||
      (!extraction.hadFailures &&
        (task.notify === false || embeds.length > 0)));
  if (shouldEmitEmbedUpdate) {
    if (serverId) {
      await emitEmbedUpdate({ kind: "server", id: serverId });
    } else {
      await emitEmbedUpdate({ kind: "channel", id: task.channelId });
      const recipients = await getDMRecipients(
        db,
        task.channelId,
        String(message.author_id),
      );
      for (const recipientId of recipients) {
        await emitEmbedUpdate({ kind: "user", id: recipientId });
      }
    }
  }

  return { hadFailures: extraction.hadFailures };
}

/**
 * Mentions, replies and DM notifications for a new message, plus their
 * pushes. `current` is false when the message was edited meanwhile (the
 * rest is left to the newer revision's task); `sent` counts broadcasts.
 */
async function sendPostprocessingNotifications(
  db: D1Database,
  task: MessagePostprocessingTask,
  message: Record<string, unknown>,
  genId: () => string,
  {
    broadcast,
    push,
    isCurrentRevision,
  }: {
    broadcast: MessagePostprocessingBroadcast;
    push?: MessagePostprocessingOptions["push"];
    isCurrentRevision: () => Promise<boolean>;
  },
): Promise<{ current: boolean; sent: number }> {
  let sent = 0;
  const notifBroadcasts = await generateMessageNotifications(db, genId, {
    channelId: task.channelId,
    messageId: task.messageId,
    authorId: String(message.author_id),
    authorUsername: String(message.author_username ?? "User"),
    authorDisplayName:
      typeof message.author_display_name === "string"
        ? message.author_display_name
        : null,
    authorAvatarUrl:
      typeof message.author_avatar_url === "string"
        ? message.author_avatar_url
        : null,
    content: String(message.content ?? ""),
    replyToId:
      typeof message.reply_to_id === "string" ? message.reply_to_id : undefined,
    contentRevision: task.revision,
    notificationId: (type, userId) =>
      `message:${task.messageId}:${type}:${userId}`,
  });

  const pushes = notifBroadcasts.flatMap((n) => (n.push ? [n.push] : []));
  // "All messages" listeners get a push for the rest; no inbox entry, as in
  // Discord (the inbox keeps what was addressed to you).
  pushes.push(
    ...(await generateAllMessagePushes(db, {
      channelId: task.channelId,
      messageId: task.messageId,
      authorId: String(message.author_id),
      authorUsername: String(message.author_username ?? "User"),
      authorDisplayName:
        typeof message.author_display_name === "string"
          ? message.author_display_name
          : null,
      authorAvatarUrl:
        typeof message.author_avatar_url === "string"
          ? message.author_avatar_url
          : null,
      content: String(message.content ?? ""),
      contentRevision: task.revision,
      skip: new Set(notifBroadcasts.map((n) => n.userId)),
    })),
  );
  const pushed =
    push && pushes.length > 0 && (await isCurrentRevision())
      ? push(pushes)
      : Promise.resolve();
  try {
    for (const notification of notifBroadcasts) {
      if (!(await isCurrentRevision())) return { current: false, sent };
      await broadcast(
        { kind: "user", id: notification.userId },
        notification.event,
        notification.data,
      );
      sent += 1;
    }
  } finally {
    await pushed;
  }
  return { current: true, sent };
}

// ─── createMessage ───────────────────────────────────────────────────────────

export interface CreateMessageInput {
  content: string;
  reply_to_id?: string;
  nonce?: string;
  attachment_ids?: string[];
  nsfw_attachment_ids?: string[];
}

/**
 * How long after it was stored a message that a repeated nonce found is
 * fanned out again: the first request may have died before its fan-out.
 */
const REPEAT_FANOUT_WINDOW_MS = 60_000;

/**
 * True when a message stored at `createdAt` is young enough that the send
 * which stored it may not have reached its fan-out. Clients dedupe by id.
 */
export function isFreshSend(createdAt: string, now = Date.now()): boolean {
  const storedAt = new Date(createdAt).getTime();
  return !Number.isNaN(storedAt) && now - storedAt < REPEAT_FANOUT_WINDOW_MS;
}

export interface CreatedMessage {
  message: FormattedMessage;
  /**
   * True when the nonce had already stored this author's message: `message`
   * is that earlier row and nothing new was written. The caller must not
   * notify or count it again; it fans it out again only while `isFreshSend`.
   */
  duplicate?: boolean;
  /** The channel's server; null for a DM. Picks the fan-out. */
  serverId: string | null;
}

interface InsertedRow {
  id: string;
  channel_id: string;
  author_id: string;
  content: string;
  reply_to_id: string | null;
  created_at: string;
  content_revision: number;
}

interface DuplicateRow extends InsertedRow {
  embeds: string | null;
}

interface ContextRow {
  server_id: string | null;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  avatar_display: string | null;
}

/**
 * Stores a message and answers with it, in ONE D1 round trip: a single batch
 * holds the (optionally guarded) INSERT ... RETURNING, its postprocessing job,
 * the author and channel lookup, the attachment links and the reply preview.
 * The response is built from RETURNING and the request: nothing is read back.
 *
 * With `guarded` the INSERT is `INSERT ... SELECT ... WHERE <send guard>`
 * (lib/channel-send-guard): a user who may not send here stores nothing, every
 * other statement of the batch finds no message and does nothing, and this
 * returns null. The caller works out which refusal it was, off the hot path.
 * Without `guarded` the caller has already checked and the INSERT is plain.
 *
 * A send with a `nonce` is stored at most once per author: the INSERT does
 * nothing on a repeat, and the same batch reads the earlier row, so a retried
 * send gets that message back (`duplicate`) without a second round trip.
 */
export async function createMessage(
  db: D1Database,
  channelId: string,
  userId: string,
  messageId: string,
  input: CreateMessageInput,
  options: { guarded?: boolean } = {},
): Promise<CreatedMessage | null> {
  const now = new Date().toISOString();
  const content = (input.content ?? "").trim();
  // Links the composer prefetched (or that were posted recently) are cached:
  // store and broadcast their embeds with the message itself.
  const cachedEmbeds = await lookupCachedEmbeds(content);
  const embedsJson = JSON.stringify(cachedEmbeds);
  const nonce = input.nonce ? input.nonce : null;

  const insert = options.guarded
    ? db
        .prepare(
          `${SEND_GUARD_WITH}
         INSERT INTO messages
           (id, channel_id, author_id, content, reply_to_id, created_at, content_revision, embeds, nonce)
         SELECT ?3, ?1, ?2, ?4, ?5, ?6, 1, ?7, ?8 FROM guard WHERE 1
         ON CONFLICT DO NOTHING
         RETURNING id, channel_id, author_id, content, reply_to_id, created_at, content_revision`,
        )
        .bind(
          channelId,
          userId,
          messageId,
          content,
          input.reply_to_id ?? null,
          now,
          embedsJson,
          nonce,
        )
    : db
        .prepare(
          `INSERT INTO messages
           (id, channel_id, author_id, content, reply_to_id, created_at, content_revision, embeds, nonce)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT DO NOTHING
         RETURNING id, channel_id, author_id, content, reply_to_id, created_at, content_revision`,
        )
        .bind(
          messageId,
          channelId,
          userId,
          content,
          input.reply_to_id ?? null,
          now,
          embedsJson,
          nonce,
        );

  // Everything after the INSERT is conditional on the message existing, so a
  // refused guarded send leaves no job, no linked attachment and no read.
  const statements: D1PreparedStatement[] = [
    insert,
    db
      .prepare(
        `INSERT INTO message_postprocessing_jobs
           (message_id, revision, channel_id, notify)
         SELECT id, 1, channel_id, 1 FROM messages WHERE id = ?`,
      )
      .bind(messageId),
    db
      .prepare(
        `SELECT (SELECT server_id FROM channels WHERE id = ?1) AS server_id,
                u.username AS username, u.display_name AS display_name,
                u.avatar_url AS avatar_url, u.avatar_display AS avatar_display
           FROM (SELECT 1) AS one
           LEFT JOIN users u ON u.id = ?2`,
      )
      .bind(channelId, userId),
  ];

  // The message this nonce stored before, if any (never the row just
  // inserted: its id is excluded).
  // A guarded send may only be answered with it while the guard still holds:
  // a sender who can no longer send here gets the refusal, not the old message.
  let duplicateAt = -1;
  if (nonce) {
    duplicateAt = statements.length;
    statements.push(
      options.guarded
        ? db
            .prepare(
              `${SEND_GUARD_WITH}
             SELECT id, channel_id, author_id, content, reply_to_id, created_at,
                    content_revision, embeds
               FROM messages
              WHERE author_id = ?2 AND nonce = ?3 AND channel_id = ?1 AND id != ?4
                AND EXISTS (SELECT 1 FROM guard)`,
            )
            .bind(channelId, userId, nonce, messageId)
        : db
            .prepare(
              `SELECT id, channel_id, author_id, content, reply_to_id, created_at,
                      content_revision, embeds
                 FROM messages
                WHERE author_id = ? AND nonce = ? AND channel_id = ? AND id != ?`,
            )
            .bind(userId, nonce, channelId, messageId),
    );
  }

  let attachmentsAt = -1;
  const attIds = [...new Set(input.attachment_ids ?? [])];
  if (attIds.length > 0) {
    const sensitiveIds = [...new Set(input.nsfw_attachment_ids ?? [])].filter(
      (attachmentId) => attIds.includes(attachmentId),
    );
    const placeholders = attIds.map(() => "?").join(",");
    // Pre-uploaded attachments: link them to the message, then read them.
    statements.push(
      db
        .prepare(
          `UPDATE attachments SET message_id = ?, is_nsfw = 0
         WHERE id IN (${placeholders}) AND user_id = ?
           AND soundboard_server_id IS NULL
           AND message_id IS NULL
           AND channel_id = ?
           AND EXISTS (SELECT 1 FROM messages WHERE id = ?)`,
        )
        .bind(messageId, ...attIds, userId, channelId, messageId),
    );
    if (sensitiveIds.length > 0) {
      const sensitivePlaceholders = sensitiveIds.map(() => "?").join(",");
      statements.push(
        db
          .prepare(
            `UPDATE attachments SET is_nsfw = 1
            WHERE message_id = ? AND user_id = ? AND id IN (${sensitivePlaceholders})
              AND soundboard_server_id IS NULL
              AND channel_id = ?`,
          )
          .bind(messageId, userId, ...sensitiveIds, channelId),
      );
    }
    attachmentsAt = statements.length;
    // On a repeat the attachments belong to the earlier message.
    statements.push(
      db
        .prepare(
          `SELECT id, filename, file_key, content_type, size_bytes, is_nsfw
         FROM attachments
         WHERE id IN (${placeholders})
           AND message_id IN (?, (SELECT id FROM messages WHERE author_id = ? AND nonce = ? AND channel_id = ?))
           AND user_id = ?
           AND soundboard_server_id IS NULL
           AND channel_id = ?`,
        )
        .bind(
          ...attIds,
          messageId,
          userId,
          nonce,
          channelId,
          userId,
          channelId,
        ),
    );
  }

  let replyAt = -1;
  if (input.reply_to_id) {
    replyAt = statements.length;
    // Only a message of this channel is previewed: an id from a channel the
    // sender cannot see yields none.
    statements.push(
      ...replyPreviewStatements(db, [input.reply_to_id], channelId),
    );
  }

  const results = await measureCurrent("insert", () => db.batch(statements));

  const inserted = (results[0]?.results?.[0] ?? null) as InsertedRow | null;
  const earlier =
    inserted || duplicateAt < 0
      ? null
      : ((results[duplicateAt]?.results?.[0] ?? null) as DuplicateRow | null);
  const row = inserted ?? earlier;
  if (!row) return null;

  const context = (results[2]?.results?.[0] ?? null) as ContextRow | null;

  const attachments: Attachment[] =
    attachmentsAt < 0
      ? []
      : (
          (results[attachmentsAt]?.results ?? []) as Record<string, unknown>[]
        ).map((r) => ({
          id: r.id as string,
          filename: r.filename as string,
          file_key: r.file_key as string,
          content_type: r.content_type as string | null,
          size_bytes: r.size_bytes as number,
          is_nsfw: r.is_nsfw === 1,
          url: proxyAttachmentUrlForDelivery(r.file_key as string),
        }));

  const replyTo: ReplyPreview | undefined =
    replyAt < 0 || !input.reply_to_id
      ? undefined
      : earlier && earlier.reply_to_id !== input.reply_to_id
        ? undefined
        : buildReplyPreviews(
            results[replyAt]?.results as Record<string, unknown>[] | undefined,
            results[replyAt + 1]?.results as
              | Record<string, unknown>[]
              | undefined,
          )[input.reply_to_id];

  const embeds = earlier ? parseStoredEmbeds(earlier.embeds) : cachedEmbeds;

  return {
    serverId: context?.server_id ?? null,
    ...(earlier ? { duplicate: true } : {}),
    message: {
      id: row.id,
      channel_id: row.channel_id,
      author_id: row.author_id,
      author: {
        id: userId,
        username: context?.username ?? "User",
        display_name: context?.display_name ?? null,
        avatar_url: proxyAvatarUrlForDelivery(context?.avatar_url ?? null),
        avatar_display: context?.avatar_display ?? null,
      },
      content: row.content,
      reply_to_id: row.reply_to_id,
      reply_to: replyTo,
      attachment_count: attachments.length,
      is_pinned: false,
      created_at: row.created_at,
      updated_at: null,
      nonce: input.nonce,
      attachments,
      reactions: [],
      reply_count: 0,
      content_revision: Number(row.content_revision),
      embeds: proxyEmbedsForDelivery(embeds),
    },
  };
}

// ─── editMessage ─────────────────────────────────────────────────────────────

export async function editMessage(
  db: D1Database,
  channelId: string,
  userId: string,
  messageId: string,
  newContent: string,
): Promise<{
  id: string;
  channel_id: string;
  content: string;
  updated_at: string;
  content_revision: number;
}> {
  const msg = (await db
    .prepare(`SELECT author_id FROM messages WHERE id = ? AND channel_id = ?`)
    .bind(messageId, channelId)
    .first()) as { author_id: string } | null;

  if (!msg) throw ServiceError.notFound("Message not found");
  if (msg.author_id !== userId)
    throw ServiceError.forbidden("Not your message");

  const now = new Date().toISOString();
  const [revisionResult] = await db.batch([
    db
      .prepare(
        `UPDATE messages
         SET content = ?, updated_at = ?, content_revision = content_revision + 1
         WHERE id = ? AND channel_id = ?
         RETURNING content_revision`,
      )
      .bind(newContent.trim(), now, messageId, channelId),
    db
      .prepare(
        `INSERT INTO message_postprocessing_jobs
           (message_id, revision, channel_id, notify)
         SELECT ?, content_revision, ?, 0
         FROM messages
         WHERE id = ? AND channel_id = ?`,
      )
      .bind(messageId, channelId, messageId, channelId),
  ]);
  const revisionRow =
    (revisionResult?.results?.[0] as
      | {
          content_revision: number;
        }
      | undefined) ?? null;

  if (!revisionRow) throw ServiceError.notFound("Message not found");

  return {
    id: messageId,
    channel_id: channelId,
    content: newContent.trim(),
    updated_at: now,
    content_revision: Number(revisionRow.content_revision),
  };
}

export async function fetchMessageAttachmentKeys(
  db: D1Database,
  messageId: string,
): Promise<string[]> {
  const { results } = await db
    .prepare(`SELECT file_key FROM attachments WHERE message_id = ?`)
    .bind(messageId)
    .all<{ file_key: string }>();
  return (results ?? [])
    .map((row) => row.file_key)
    .filter((fileKey): fileKey is string => typeof fileKey === "string");
}

// ─── deleteMessage ───────────────────────────────────────────────────────────

export async function deleteMessage(
  db: D1Database,
  channelId: string,
  messageId: string,
  userId: string,
  hasModeratorPermission: boolean,
): Promise<string[]> {
  const msg = (await db
    .prepare(`SELECT author_id FROM messages WHERE id = ? AND channel_id = ?`)
    .bind(messageId, channelId)
    .first()) as { author_id: string } | null;

  if (!msg) throw ServiceError.notFound("Message not found");
  if (msg.author_id !== userId && !hasModeratorPermission) {
    throw ServiceError.forbidden("Not your message");
  }

  const fileKeys = await fetchMessageAttachmentKeys(db, messageId);

  await markSharesDeletedForMessage(db, messageId);
  const deleteResult = await db
    .prepare(`DELETE FROM messages WHERE id = ? AND channel_id = ?`)
    .bind(messageId, channelId)
    .run();
  if (Number(deleteResult.meta?.changes ?? 0) === 0) {
    throw ServiceError.notFound("Message not found");
  }
  return fileKeys;
}

// ─── getDMRecipients ─────────────────────────────────────────────────────────

export async function getDMRecipients(
  db: D1Database,
  channelId: string,
  excludeUserId: string,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT user_id FROM dm_recipients WHERE channel_id = ? AND user_id != ?`,
    )
    .bind(channelId, excludeUserId)
    .all();
  return (results ?? []).map((r) => r.user_id as string);
}

// ─── generateAllMessagePushes ────────────────────────────────────────────────

/**
 * Pushes for a server-channel message to the members who chose "all
 * messages" there and are not muted, can see the channel, did not block the
 * author, and are not in `skip` (already notified as a mention or reply).
 * Each goes out once per message: a redelivered task finds its marker and
 * sends nothing. DMs are left to generateMessageNotifications.
 */
export async function generateAllMessagePushes(
  db: D1Database,
  opts: {
    channelId: string;
    messageId: string;
    authorId: string;
    authorUsername: string;
    authorDisplayName: string | null;
    authorAvatarUrl: string | null;
    content: string;
    contentRevision: number;
    skip: ReadonlySet<string>;
  },
): Promise<MessagePush[]> {
  const channelInfo = (await db
    .prepare(
      `SELECT c.name as channel_name, c.server_id, c.channel_type, s.name as server_name
       FROM channels c LEFT JOIN servers s ON s.id = c.server_id
       WHERE c.id = ?`,
    )
    .bind(opts.channelId)
    .first()) as {
    channel_name: string;
    server_id: string | null;
    channel_type: string;
    server_name: string | null;
  } | null;
  if (!channelInfo?.server_id || channelInfo.channel_type === "dm") return [];
  const serverId = channelInfo.server_id;

  const listeners = (
    await usersWantingAllMessages(db, opts.channelId, serverId)
  ).filter((userId) => userId !== opts.authorId && !opts.skip.has(userId));
  if (listeners.length === 0) return [];

  const blockers = await usersBlockedEitherWay(db, opts.authorId);
  const access = await resolveChannelAccessForUsers(
    db,
    opts.channelId,
    listeners.filter((userId) => !blockers.has(userId)),
  );
  const recipients = [...access].flatMap(([userId, decision]) =>
    decision.kind === "allowed" ? [userId] : [],
  );

  const now = new Date().toISOString();
  const pushes: MessagePush[] = [];
  for (const recipientId of recipients) {
    const notificationId = `message:${opts.messageId}:message:${recipientId}`;
    const marker = await db
      .prepare(
        `INSERT OR IGNORE INTO notification_delivery_markers
           (dedupe_key, message_id, notification_id)
         SELECT ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM messages m
            WHERE m.id = ? AND m.content_revision = ?
         )`,
      )
      .bind(
        `${opts.messageId}:message:${recipientId}`,
        opts.messageId,
        notificationId,
        opts.messageId,
        opts.contentRevision,
      )
      .run();
    if (Number(marker.meta?.changes ?? 0) === 0) continue;
    pushes.push({
      recipientId,
      notificationId,
      type: "message",
      channelId: opts.channelId,
      serverId,
      messageId: opts.messageId,
      // Ids only: the device fetches the text (push.service.ts).
      senderId: opts.authorId,
      sentAt: now,
    });
  }
  return pushes;
}

// ─── generateMessageNotifications ────────────────────────────────────────────

export interface NotificationBroadcast {
  userId: string;
  event: string;
  data: Record<string, unknown>;
  /** Set the first time this notification is delivered; retries leave it out. */
  push?: MessagePush;
}

/** `fresh`: inserted now, not found from an earlier attempt. */
interface DeliveredNotification {
  id: string;
  fresh: boolean;
}

async function insertMessageNotification(
  db: D1Database,
  values: {
    id: string;
    userId: string;
    type: "mention" | "reply" | "dm";
    channelId: string;
    serverId: string | null;
    messageId: string;
    fromUserId: string;
    content: string;
    createdAt: string;
    contentRevision?: number;
  },
): Promise<DeliveredNotification | null> {
  if (values.contentRevision === undefined) {
    await db
      .prepare(
        `INSERT INTO notifications
           (id, user_id, type, channel_id, server_id, message_id, from_user_id,
            content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        values.id,
        values.userId,
        values.type,
        values.channelId,
        values.serverId,
        values.messageId,
        values.fromUserId,
        values.content,
        values.createdAt,
      )
      .run();
    return { id: values.id, fresh: true };
  }

  const dedupeKey = `${values.messageId}:${values.type}:${values.userId}`;
  const [markerResult, notificationResult] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO notification_delivery_markers
           (dedupe_key, message_id, notification_id)
         SELECT ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM messages m
            WHERE m.id = ? AND m.content_revision = ?
               AND julianday(m.created_at) > COALESCE(
                 julianday((SELECT cleared_at FROM notification_clear_watermarks
                  WHERE user_id = ?)),
                 -1
               )
          )`,
      )
      .bind(
        dedupeKey,
        values.messageId,
        values.id,
        values.messageId,
        values.contentRevision,
        values.userId,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO notifications
           (id, user_id, type, channel_id, server_id, message_id, from_user_id,
            content, created_at, dedupe_key)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM messages m
            WHERE m.id = ? AND m.content_revision = ?
               AND julianday(m.created_at) > COALESCE(
                 julianday((SELECT cleared_at FROM notification_clear_watermarks
                  WHERE user_id = ?)),
                 -1
               )
          )`,
      )
      .bind(
        values.id,
        values.userId,
        values.type,
        values.channelId,
        values.serverId,
        values.messageId,
        values.fromUserId,
        values.content,
        values.createdAt,
        dedupeKey,
        values.messageId,
        values.contentRevision,
        values.userId,
      ),
  ]);
  const markerInserted = Number(markerResult?.meta?.changes ?? 0) > 0;
  if (markerInserted) {
    const marker = (await db
      .prepare(
        `SELECT notification_id FROM notification_delivery_markers
         WHERE dedupe_key = ?`,
      )
      .bind(dedupeKey)
      .first()) as { notification_id: string } | null;
    const id =
      marker?.notification_id ??
      (Number(notificationResult?.meta?.changes ?? 0) > 0 ? values.id : null);
    return id ? { id, fresh: true } : null;
  }

  const marker = (await db
    .prepare(
      `SELECT marker.notification_id
       FROM notification_delivery_markers marker
       JOIN messages m ON m.id = marker.message_id
       WHERE marker.dedupe_key = ?
         AND julianday(m.created_at) > COALESCE(
           julianday((SELECT cleared_at FROM notification_clear_watermarks
            WHERE user_id = ?)),
           -1
         )`,
    )
    .bind(dedupeKey, values.userId)
    .first()) as { notification_id: string } | null;
  return marker ? { id: marker.notification_id, fresh: false } : null;
}

export async function generateMessageNotifications(
  db: D1Database,
  genId: () => string,
  opts: {
    channelId: string;
    messageId: string;
    authorId: string;
    authorUsername: string;
    authorDisplayName: string | null;
    authorAvatarUrl: string | null;
    content: string;
    replyToId?: string;
    contentRevision?: number;
    notificationId?: (
      type: "mention" | "reply" | "dm",
      userId: string,
    ) => string;
  },
): Promise<NotificationBroadcast[]> {
  const broadcasts: NotificationBroadcast[] = [];
  const notifiedUserIds = new Set<string>();
  const now = new Date().toISOString();
  const snippet = opts.content.trim().slice(0, 200);

  // Get channel info for denormalized fields
  const channelInfo = (await db
    .prepare(
      `SELECT c.name as channel_name, c.server_id, c.channel_type, s.name as server_name
     FROM channels c LEFT JOIN servers s ON s.id = c.server_id
     WHERE c.id = ?`,
    )
    .bind(opts.channelId)
    .first()) as {
    channel_name: string;
    server_id: string | null;
    channel_type: string;
    server_name: string | null;
  } | null;

  const serverId = channelInfo?.server_id ?? null;
  // Nobody on either side of a block with the author hears from them: no
  // mention, reply or DM notification, so no inbox entry and no push either.
  const blocked = await usersBlockedEitherWay(db, opts.authorId);
  for (const blockedId of blocked) notifiedUserIds.add(blockedId);
  // Each recipient's level and mute for this channel (or DM) decide whether
  // the message notifies them at all (src/lib/notification-levels.ts).
  const isDm = channelInfo?.channel_type === "dm";
  const channelRef = { id: opts.channelId, serverId, isDm };
  const notifiable = async (
    userIds: readonly string[],
    addressed: boolean,
  ): Promise<Set<string>> => {
    if (userIds.length === 0) return new Set();
    const settings = await effectiveSettingsForUsers(db, channelRef, userIds);
    return new Set(
      userIds.filter((userId) => {
        const effective = settings.get(userId);
        return !effective || shouldNotify(effective, addressed);
      }),
    );
  };
  const pushFor = (
    delivered: DeliveredNotification,
    recipientId: string,
    type: "mention" | "reply" | "dm",
  ): MessagePush | undefined =>
    delivered.fresh
      ? {
          recipientId,
          notificationId: delivered.id,
          type,
          channelId: opts.channelId,
          serverId: type === "dm" ? null : serverId,
          messageId: opts.messageId,
          // Ids only: the device fetches the text (push.service.ts).
          senderId: opts.authorId,
          sentAt: now,
        }
      : undefined;

  // 1. Parse @username mentions
  const mentionRegex = /@(\w+)/g;
  const mentionedUsernames = new Set<string>();
  let match;
  while ((match = mentionRegex.exec(opts.content ?? "")) !== null) {
    mentionedUsernames.add(match[1].toLowerCase());
  }

  const mentionedUsers: Record<string, unknown>[] = [];
  const usernames = [...mentionedUsernames];
  for (let offset = 0; offset < usernames.length; offset += 90) {
    const { results } = await db
      .prepare(
        `SELECT id, username FROM users WHERE LOWER(username) IN (${usernames
          .slice(offset, offset + 90)
          .map(() => "LOWER(?)")
          .join(",")})`,
      )
      .bind(...usernames.slice(offset, offset + 90))
      .all();
    mentionedUsers.push(...(results ?? []));
  }
  const candidates = mentionedUsers.flatMap((mu) => {
    const id = mu.id as string;
    return id !== opts.authorId && !notifiedUserIds.has(id) ? [id] : [];
  });

  const parentMsg = opts.replyToId
    ? ((await db
        .prepare(`SELECT author_id FROM messages WHERE id = ?`)
        .bind(opts.replyToId)
        .first()) as { author_id: string } | null)
    : null;

  // Only people who can read the channel hear about it: a mention of
  // someone outside the server, or kept out of the channel, or a reply to
  // someone who has left it since, stores no snippet and pushes nothing.
  // One access check covers the mentions and the reply.
  const access = await resolveChannelAccessForUsers(db, opts.channelId, [
    ...candidates,
    ...(parentMsg ? [parentMsg.author_id] : []),
  ]);
  for (const [userId, decision] of access) {
    // Thrown so the postprocessing task is retried, not read as "denied".
    if (decision.kind === "error") {
      throw new Error(
        `channel access check failed for ${userId} in ${opts.channelId}`,
      );
    }
  }
  const canRead = (userId: string) => access.get(userId)?.kind === "allowed";

  // Each one's level and mute for the channel decide next.
  const mentionable = await notifiable(candidates.filter(canRead), true);

  if (candidates.length > 0) {
    for (const mentionedId of candidates) {
      if (notifiedUserIds.has(mentionedId)) continue;
      if (!canRead(mentionedId) || !mentionable.has(mentionedId)) continue;
      notifiedUserIds.add(mentionedId);

      const notifId = opts.notificationId?.("mention", mentionedId) ?? genId();
      const delivered = await insertMessageNotification(db, {
        id: notifId,
        userId: mentionedId,
        type: "mention",
        channelId: opts.channelId,
        serverId,
        messageId: opts.messageId,
        fromUserId: opts.authorId,
        content: snippet,
        createdAt: now,
        contentRevision: opts.contentRevision,
      });

      if (delivered) {
        broadcasts.push({
          userId: mentionedId,
          event: "NOTIFICATION_CREATE",
          push: pushFor(delivered, mentionedId, "mention"),
          data: {
            id: delivered.id,
            type: "mention",
            channel_id: opts.channelId,
            server_id: serverId,
            message_id: opts.messageId,
            from_user: {
              id: opts.authorId,
              username: opts.authorUsername,
              display_name: opts.authorDisplayName,
              avatar_url: opts.authorAvatarUrl,
            },
            content: snippet,
            is_read: false,
            created_at: now,
            channel_name: channelInfo?.channel_name,
            server_name: channelInfo?.server_name,
          },
        });
      }
    }
  }

  // 2. Reply notification
  if (parentMsg) {
    if (
      parentMsg.author_id !== opts.authorId &&
      !notifiedUserIds.has(parentMsg.author_id) &&
      canRead(parentMsg.author_id) &&
      (await notifiable([parentMsg.author_id], true)).has(parentMsg.author_id)
    ) {
      const notifId =
        opts.notificationId?.("reply", parentMsg.author_id) ?? genId();
      const delivered = await insertMessageNotification(db, {
        id: notifId,
        userId: parentMsg.author_id,
        type: "reply",
        channelId: opts.channelId,
        serverId,
        messageId: opts.messageId,
        fromUserId: opts.authorId,
        content: snippet,
        createdAt: now,
        contentRevision: opts.contentRevision,
      });

      if (delivered) {
        broadcasts.push({
          userId: parentMsg.author_id,
          event: "NOTIFICATION_CREATE",
          push: pushFor(delivered, parentMsg.author_id, "reply"),
          data: {
            id: delivered.id,
            type: "reply",
            channel_id: opts.channelId,
            server_id: serverId,
            message_id: opts.messageId,
            from_user: {
              id: opts.authorId,
              username: opts.authorUsername,
              display_name: opts.authorDisplayName,
              avatar_url: opts.authorAvatarUrl,
            },
            content: snippet,
            is_read: false,
            created_at: now,
            channel_name: channelInfo?.channel_name,
            server_name: channelInfo?.server_name,
          },
        });
      }
    }
  }

  // 3. DM notification
  if (channelInfo?.channel_type === "dm") {
    // Get recipients excluding the author
    const recipients = await getDMRecipients(db, opts.channelId, opts.authorId);
    const dmNotifiable = await notifiable(recipients, false);
    for (const recipientId of recipients) {
      if (!notifiedUserIds.has(recipientId) && dmNotifiable.has(recipientId)) {
        notifiedUserIds.add(recipientId);

        const notifId = opts.notificationId?.("dm", recipientId) ?? genId();
        const delivered = await insertMessageNotification(db, {
          id: notifId,
          userId: recipientId,
          type: "dm",
          channelId: opts.channelId,
          serverId: null,
          messageId: opts.messageId,
          fromUserId: opts.authorId,
          content: snippet,
          createdAt: now,
          contentRevision: opts.contentRevision,
        });

        if (delivered) {
          broadcasts.push({
            userId: recipientId,
            event: "NOTIFICATION_CREATE",
            push: pushFor(delivered, recipientId, "dm"),
            data: {
              id: delivered.id,
              type: "dm",
              channel_id: opts.channelId,
              server_id: null,
              message_id: opts.messageId,
              from_user: {
                id: opts.authorId,
                username: opts.authorUsername,
                display_name: opts.authorDisplayName,
                avatar_url: opts.authorAvatarUrl,
              },
              content: snippet,
              is_read: false,
              created_at: now,
              channel_name: opts.authorUsername,
              server_name: null,
            },
          });
        }
      }
    }
  }

  return broadcasts;
}

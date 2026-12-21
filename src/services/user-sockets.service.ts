/**
 * A user's live sockets, closed everywhere they are open:
 *   - the global gateway (chat, presence)
 *   - the MeetingRoom of each voice channel or DM call the gateway's roster
 *     puts them in (/admin/disconnect-user)
 *   - the VoiceRoom of the same slug, per session ended there
 *     (/disconnect-participant, as voice-disconnect.ts does)
 *
 * Used by the admin console (suspensions, apps/admin) and account deletion.
 * A block ends the pair's ring and DM call the same way (endCallsBetween),
 * and losing a server ends calls in its voice rooms (endServerCalls).
 * Every call goes through a Durable Object stub; none of these paths is
 * reachable from a public URL. Each answers within GATEWAY_TIMEOUT_MS or
 * counts as "could not ask".
 */

import { logger } from "@/lib/logger";

const INTROSPECT_URL = "https://internal/admin/introspect";
const DISCONNECT_URL = "https://internal/admin/disconnect-user";
const DISCONNECT_PARTICIPANT_URL = "https://internal/disconnect-participant";
const GATEWAY_TIMEOUT_MS = 3000;
/** A server's voice rooms asked at once; asking wakes an idle one. */
const SERVER_ROOMS_AT_ONCE = 6;

/** The global gateway's path for Kova sessions signed out elsewhere (meeting-room.ts SESSIONS_SIGNED_OUT_PATH). */
const SESSIONS_SIGNED_OUT_URL = "https://internal/sessions/signed-out";

/**
 * Closes the chat sockets of `userId`'s Kova sessions that were just signed
 * out: one session, or every one but the caller's. The device's reconnect
 * then finds its session gone and signs out. `elsewhere` says another device
 * did it (the close then names that); leave it off when the origin is this
 * session or unknown. Sockets closed, or null when the gateway could not be
 * asked. Call rooms are left alone: a call ends when its client signs out.
 */
export async function closeSignedOutSockets(
  meetingRooms: Namespace,
  userId: string,
  signedOut: { sessionId: string } | { allExcept: string },
  options: { elsewhere?: boolean } = {},
): Promise<number | null> {
  const response = await post(
    meetingRooms,
    "global-gateway",
    SESSIONS_SIGNED_OUT_URL,
    {
      user_id: userId,
      auth_session_id:
        "sessionId" in signedOut ? signedOut.sessionId : undefined,
      except_auth_session_id:
        "allExcept" in signedOut ? signedOut.allExcept : undefined,
      elsewhere: options.elsewhere === true ? true : undefined,
    },
  );
  if (!response) return null;
  const body = (await response.json().catch(() => ({}))) as {
    closed?: number;
  };
  return typeof body.closed === "number" ? body.closed : 0;
}

/** The global gateway's internal path that ends any ring between two users. */
export const CALL_STOP_BETWEEN_PATH = "/calls/stop-between";

type Namespace = Pick<DurableObjectNamespace, "get" | "idFromName">;

export interface UserSocketBindings {
  db: D1Database;
  meetingRooms: Namespace;
  voiceRooms: Namespace;
}

/** The part of the gateway's /admin/introspect answer the disconnect reads. */
interface VoiceRoster {
  voice_channels?: Array<{
    channel_id: string;
    members: Array<{ user_id: string }>;
  }>;
}

async function post(
  namespace: Namespace,
  name: string,
  url: string,
  body: unknown,
): Promise<Response | null> {
  try {
    const response = await namespace
      .get(namespace.idFromName(name))
      .fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
      });
    return response.ok ? response : null;
  } catch {
    return null;
  }
}

/** The global gateway's /admin/introspect answer, or null. */
export async function introspectGateway<T>(
  meetingRooms: Namespace,
): Promise<T | null> {
  const response = await post(
    meetingRooms,
    "global-gateway",
    INTROSPECT_URL,
    {},
  );
  return response ? ((await response.json()) as T) : null;
}

/** The same slug as buildVoiceChannelRoomSlug (src/lib/api-helpers.ts). */
function voiceRoomSlug(serverId: string, channelId: string): string {
  return `voice-${serverId}-${channelId}`;
}

/**
 * The room slug a voice channel's call runs in: `voice-<server>-<channel>`,
 * or for a DM call `dm-call-<a>-<b>` (its two members, sorted), as
 * socket-admission.ts issues them. Null when the channel is neither.
 */
export async function callRoomSlug(
  db: D1Database,
  channelId: string,
): Promise<string | null> {
  const channel = await db
    .prepare(`SELECT server_id FROM channels WHERE id = ?`)
    .bind(channelId)
    .first<{ server_id: string | null }>();
  if (!channel) return null;
  if (channel.server_id) return voiceRoomSlug(channel.server_id, channelId);
  const { results } = await db
    .prepare(
      `SELECT user_id FROM dm_recipients WHERE channel_id = ? ORDER BY user_id ASC`,
    )
    .bind(channelId)
    .all<{ user_id: string }>();
  const members = (results ?? []).map((row) => row.user_id).filter(Boolean);
  return members.length === 2 ? `dm-call-${members[0]}-${members[1]}` : null;
}

/**
 * Ends the user's sessions in one call room (everyone's when `userId` is
 * null). Returns sockets closed, or null when a room could not be asked.
 */
async function leaveCallRoom(
  bindings: Pick<UserSocketBindings, "meetingRooms" | "voiceRooms">,
  slug: string,
  userId: string | null,
  reason: string,
): Promise<number | null> {
  const response = await post(bindings.meetingRooms, slug, DISCONNECT_URL, {
    ...(userId === null ? { everyone: true } : { user_id: userId }),
    reason,
  });
  if (!response) return null;
  const body = (await response.json()) as {
    closed?: number;
    participant_ids?: string[];
    participants?: Array<{ participant_id: string; user_id: string }>;
  };
  const ended =
    userId === null
      ? (body.participants ?? [])
      : (body.participant_ids ?? []).map((participantId) => ({
          participant_id: participantId,
          user_id: userId,
        }));
  // The media side: the VoiceRoom keeps its own socket per session.
  const media = await Promise.all(
    ended.map((participant) =>
      post(bindings.voiceRooms, slug, DISCONNECT_PARTICIPANT_URL, participant),
    ),
  );
  if (media.includes(null)) return null;
  return typeof body.closed === "number" ? body.closed : 0;
}

/**
 * Whether a removed user is in the server again. A failed lookup answers no:
 * the removal is what is known.
 */
async function isBackInServer(
  db: D1Database,
  serverId: string,
  userId: string,
): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ? LIMIT 1`,
      )
      .bind(serverId, userId)
      .first();
    return !!row;
  } catch {
    logger.warn("server_calls_membership_unread", { serverId });
    return false;
  }
}

/**
 * Ends calls in a server's voice rooms: one user's (kicked, banned, left), or
 * everyone's when `userId` is null (the server was deleted, so its
 * `channelIds` must be read before). Every voice room is asked: the gateway's
 * roster leaves out warm standby sessions. DM calls, other servers and the
 * chat socket stay. Returns how many rooms could not be asked.
 */
export async function endServerCalls(
  bindings: UserSocketBindings,
  serverId: string,
  userId: string | null,
  channelIds?: readonly string[],
): Promise<number> {
  const ids =
    channelIds ??
    (
      await bindings.db
        .prepare(
          `SELECT id FROM channels WHERE server_id = ? AND channel_type = 'voice'`,
        )
        .bind(serverId)
        .all<{ id: string }>()
    ).results.map((row) => row.id);
  const reason =
    userId === null
      ? "This server was deleted"
      : "You are no longer a member of this server";

  let failed = 0;
  for (let start = 0; start < ids.length; start += SERVER_ROOMS_AT_ONCE) {
    // This can run well after the removal: someone back in the server since
    // keeps the calls they joined.
    if (userId !== null) {
      if (await isBackInServer(bindings.db, serverId, userId)) break;
    }
    const closed = await Promise.all(
      ids
        .slice(start, start + SERVER_ROOMS_AT_ONCE)
        .map((channelId) =>
          leaveCallRoom(
            bindings,
            voiceRoomSlug(serverId, channelId),
            userId,
            reason,
          ).catch(() => null),
        ),
    );
    failed += closed.filter((count) => count === null).length;
  }
  return failed;
}

/**
 * endServerCalls for a route that has already removed the membership or the
 * server: it runs behind the response and never fails it.
 */
export function endServerCallsAfterResponse(
  env: { MEETING_ROOM: Namespace; VOICE_ROOM: Namespace },
  db: D1Database,
  serverId: string,
  userId: string | null,
  waitUntil: ((promise: Promise<unknown>) => void) | undefined,
  channelIds?: readonly string[],
): void {
  const work = endServerCalls(
    { db, meetingRooms: env.MEETING_ROOM, voiceRooms: env.VOICE_ROOM },
    serverId,
    userId,
    channelIds,
  ).then(
    (failed) => {
      if (failed > 0) {
        logger.error("server_calls_end_incomplete", { serverId, failed });
      }
    },
    (error: unknown) => {
      logger.error("server_calls_end_failed", {
        serverId,
        error: error instanceof Error ? error.name : "unknown",
      });
    },
  );
  try {
    waitUntil?.(work);
  } catch {
    // Outside a request (tests): the promise still runs.
  }
}

/** Sockets closed, or null when the gateway could not be asked. */
export async function disconnectUserEverywhere(
  bindings: UserSocketBindings,
  userId: string,
  reason: string,
): Promise<number | null> {
  const { db, meetingRooms } = bindings;
  // Where they are in voice, read before the gateway forgets them.
  const before = await introspectGateway<VoiceRoster>(meetingRooms);
  const channels = (before?.voice_channels ?? [])
    .filter((room) => room.members.some((member) => member.user_id === userId))
    .map((room) => room.channel_id);

  const global = await post(meetingRooms, "global-gateway", DISCONNECT_URL, {
    user_id: userId,
    reason,
  });
  if (!global) return null;
  const globalBody = (await global.json()) as { closed?: number };
  let closed = typeof globalBody.closed === "number" ? globalBody.closed : 0;

  const slugs = (
    await Promise.all(
      channels.map((channelId) =>
        callRoomSlug(db, channelId).catch(() => null),
      ),
    )
  ).filter((slug): slug is string => !!slug);
  const roomClosed = await Promise.all(
    [...new Set(slugs)].map((slug) =>
      leaveCallRoom(bindings, slug, userId, reason),
    ),
  );
  closed += roomClosed.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  return closed;
}

/** Two users' DM call room, `dm-call-<a>-<b>` (sorted), as admission names it. */
export function dmCallRoomSlug(userA: string, userB: string): string {
  const [first, second] = [userA, userB].sort();
  return `dm-call-${first}-${second}`;
}

/**
 * One of the two blocked the other: the global gateway ends any ring between
 * them (both clients and the callee's phones stop ringing), and both leave
 * their DM's call room, so a call running there ends. The room's admission
 * refuses them from then on. Never throws.
 */
export async function endCallsBetween(
  bindings: Pick<UserSocketBindings, "meetingRooms" | "voiceRooms">,
  userA: string,
  userB: string,
): Promise<void> {
  const slug = dmCallRoomSlug(userA, userB);
  await Promise.allSettled([
    post(
      bindings.meetingRooms,
      "global-gateway",
      `https://internal${CALL_STOP_BETWEEN_PATH}`,
      { user_ids: [userA, userB] },
    ),
    ...[userA, userB].map((userId) =>
      leaveCallRoom(bindings, slug, userId, "This call has ended."),
    ),
  ]);
}

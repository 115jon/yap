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
 * counts as "could not ask"; endServerCalls asks such rooms once more.
 */

import { logger } from "@/lib/logger";

const INTROSPECT_URL = "https://internal/admin/introspect";
const DISCONNECT_URL = "https://internal/admin/disconnect-user";
const DISCONNECT_PARTICIPANT_URL = "https://internal/disconnect-participant";
const GATEWAY_TIMEOUT_MS = 3000;
/**
 * A server's voice rooms asked at once; asking wakes an idle one. Also the most
 * requests open at any time while they are asked, media side included.
 */
const SERVER_ROOMS_AT_ONCE = 6;
/**
 * When asking a server's rooms ends, counted from the start. Work behind a
 * response is cut off after 30 s, without an error line.
 */
const ASK_UNTIL_MS = 20_000;
/** Before that, a room that failed (it restarted, say) gets this long. */
const ASK_AGAIN_AFTER_MS = 1000;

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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rejects when the request fails or has no answer in time. */
function send(
  namespace: Namespace,
  name: string,
  url: string,
  body: unknown,
  signal = AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
): Promise<Response> {
  return namespace.get(namespace.idFromName(name)).fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

async function post(
  ...request: Parameters<typeof send>
): Promise<Response | null> {
  try {
    const response = await send(...request);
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

type RunRequest = <T>(request: () => Promise<T>) => Promise<T>;

/** Runs at most `most` requests at once; the others wait for their turn. */
function atMost(most: number): RunRequest {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (request) => {
    if (running < most) running += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await request();
    } finally {
      // The next one takes over this place.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

/** One call room while someone's sessions in it are ended. */
interface LeavingRoom {
  slug: string;
  /** Sockets the room closed. */
  closed: number;
  /**
   * Sessions the room has ended whose media is still to end. Null until the
   * room has answered.
   */
  ended: Array<{ participant_id: string; user_id: string }> | null;
  /** Set when a request had no answer: worth asking again. */
  late: boolean;
  /** Set when a request was refused: it would be again. */
  refused: boolean;
}

const leavingRoom = (slug: string): LeavingRoom => ({
  slug,
  closed: 0,
  ended: null,
  late: false,
  refused: false,
});

/**
 * Ends the user's sessions in one call room (everyone's when `userId` is
 * null). Called again on a late room, it goes on where it stopped: the room
 * names the sessions it ended only once. `deadline` is called for each request.
 */
async function leaveCallRoom(
  bindings: Pick<UserSocketBindings, "meetingRooms" | "voiceRooms">,
  room: LeavingRoom,
  userId: string | null,
  reason: string,
  run: RunRequest = (request) => request(),
  deadline = () => AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
): Promise<void> {
  room.late = false;
  try {
    if (!room.ended) {
      const response = await run(() =>
        send(
          bindings.meetingRooms,
          room.slug,
          DISCONNECT_URL,
          {
            ...(userId === null ? { everyone: true } : { user_id: userId }),
            reason,
          },
          deadline(),
        ),
      );
      if (!response.ok) {
        room.refused = true;
        return;
      }
      const body = (await response.json()) as {
        closed?: number;
        participant_ids?: string[];
        participants?: Array<{ participant_id: string; user_id: string }>;
      };
      room.closed = typeof body.closed === "number" ? body.closed : 0;
      room.ended =
        userId === null
          ? (body.participants ?? [])
          : (body.participant_ids ?? []).map((participantId) => ({
              participant_id: participantId,
              user_id: userId,
            }));
    }
  } catch {
    room.late = true;
    return;
  }
  // The media side: the VoiceRoom keeps its own socket per session.
  // One that hangs must not take a turn for everybody in the call: what has not
  // started when the first request's time is up is left for the next round.
  const left: typeof room.ended = [];
  let startUntil: AbortSignal | undefined;
  await Promise.all(
    room.ended.map(async (session) => {
      try {
        const response = await run(() => {
          startUntil ??= deadline();
          startUntil.throwIfAborted();
          return send(
            bindings.voiceRooms,
            room.slug,
            DISCONNECT_PARTICIPANT_URL,
            session,
            deadline(),
          );
        });
        if (!response.ok) room.refused = true;
      } catch {
        left.push(session);
      }
    }),
  );
  room.ended = left;
  room.late = left.length > 0;
}

/**
 * Whether a removed user is in the server again, or null when the lookup
 * failed.
 */
async function isBackInServer(
  db: D1Database,
  serverId: string,
  userId: string,
): Promise<boolean | null> {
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
    return null;
  }
}

/**
 * Ends calls in a server's voice rooms: one user's (kicked, banned, left), or
 * everyone's when `userId` is null (the server was deleted, so its
 * `channelIds` must be read before). Every voice room is asked: the gateway's
 * roster leaves out warm standby sessions. DM calls, other servers and the
 * chat socket stay. Rooms that were late are asked again once all have been
 * asked. Returns how many rooms could not be asked.
 */
export async function endServerCalls(
  bindings: UserSocketBindings,
  serverId: string,
  userId: string | null,
  channelIds?: readonly string[],
): Promise<number> {
  const started = Date.now();
  const timeLeft = () => started + ASK_UNTIL_MS - Date.now();
  const stop = AbortSignal.timeout(ASK_UNTIL_MS);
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

  // This can run well after the removal: someone back in the server since
  // keeps the calls they joined.
  const isBack = async () =>
    userId !== null && isBackInServer(bindings.db, serverId, userId);

  const run = atMost(SERVER_ROOMS_AT_ONCE);
  const rooms = ids.map((id) => leavingRoom(voiceRoomSlug(serverId, id)));
  const firstDeadline = () =>
    AbortSignal.any([AbortSignal.timeout(GATEWAY_TIMEOUT_MS), stop]);
  for (let start = 0; start < rooms.length; start += SERVER_ROOMS_AT_ONCE) {
    if (stop.aborted) {
      for (const room of rooms.slice(start)) room.late = true;
      break;
    }
    // With the lookup failed, the removal is what is known.
    if (await isBack()) break;
    await Promise.all(
      rooms
        .slice(start, start + SERVER_ROOMS_AT_ONCE)
        .map((room) =>
          leaveCallRoom(bindings, room, userId, reason, run, firstDeadline),
        ),
    );
  }

  const late = rooms.filter((room) => room.late);
  if (late.length > 0) {
    await pause(Math.min(ASK_AGAIN_AFTER_MS, timeLeft()));
  }
  for (let start = 0; start < late.length; start += SERVER_ROOMS_AT_ONCE) {
    const back = await isBack();
    const left = timeLeft();
    if (left <= 0) break;
    // The groups still to come get an equal share of the time.
    const groups = Math.ceil((late.length - start) / SERVER_ROOMS_AT_ONCE);
    const signal = AbortSignal.timeout(Math.floor(left / groups));
    await Promise.all(
      late.slice(start, start + SERVER_ROOMS_AT_ONCE).map(async (room) => {
        // Media of sessions that did end goes in any case.
        if (room.ended || back === false) {
          await leaveCallRoom(
            bindings,
            room,
            userId,
            reason,
            run,
            () => signal,
          );
        }
      }),
    );
  }
  const failed = rooms.filter((room) => room.late || room.refused);
  // Nothing was missed in a room that someone back in the server may be in.
  return failed.length > 0 && (await isBack())
    ? failed.filter((room) => room.ended).length
    : failed.length;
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
  const rooms = [...new Set(slugs)].map(leavingRoom);
  await Promise.all(
    rooms.map((room) => leaveCallRoom(bindings, room, userId, reason)),
  );
  for (const room of rooms) {
    if (!room.late && !room.refused) closed += room.closed;
  }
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
      leaveCallRoom(
        bindings,
        leavingRoom(slug),
        userId,
        "This call has ended.",
      ),
    ),
  ]);
}

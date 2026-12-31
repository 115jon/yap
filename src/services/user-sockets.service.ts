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
 * When who may see a channel changes, its voice rooms ask again who may stay
 * (recheckCallAccessAfterResponse).
 * Every call goes through a Durable Object stub; none of these paths is
 * reachable from a public URL. Callers are answered within GATEWAY_TIMEOUT_MS;
 * what is late goes on behind the response, until ASK_UNTIL_MS.
 */

import { logger } from "@/lib/logger";

const INTROSPECT_URL = "https://internal/admin/introspect";
const DISCONNECT_URL = "https://internal/admin/disconnect-user";
const DISCONNECT_PARTICIPANT_URL = "https://internal/disconnect-participant";
const GATEWAY_TIMEOUT_MS = 3000;
/**
 * Call rooms asked at once; asking wakes an idle one. Also the most requests
 * open at any time while they are asked, media side included.
 */
const ROOMS_AT_ONCE = 6;
/**
 * When asking ends, counted from the start. Work behind a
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

/** A voice room's internal path that asks again who in its call may see the channel. */
export const CALL_ACCESS_PATH = "/calls/check-access";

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

/** What all requests of one piece of work share. */
interface Limits {
  run: RunRequest;
  /** Ends every request still open. */
  stop: AbortSignal;
  timeLeft: () => number;
}

function startLimits(): Limits {
  const started = Date.now();
  return {
    run: atMost(ROOMS_AT_ONCE),
    stop: AbortSignal.timeout(ASK_UNTIL_MS),
    timeLeft: () => started + ASK_UNTIL_MS - Date.now(),
  };
}

type WaitUntil = (promise: Promise<unknown>) => void;

/** Keeps `work` going behind the response. */
function finishLater(
  work: Promise<unknown>,
  waitUntil: WaitUntil | undefined,
): void {
  try {
    waitUntil?.(work);
  } catch {
    // Outside a request (tests): the promise still runs.
  }
}

/** One call room while someone's sessions in it are ended. */
interface LeavingRoom {
  slug: string;
  /** Null for everyone in the room. */
  userId: string | null;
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
  /** Set when an answer was lost: `closed` may be too low. */
  unsure: boolean;
}

const leavingRoom = (slug: string, userId: string | null): LeavingRoom => ({
  slug,
  userId,
  closed: 0,
  ended: null,
  late: false,
  refused: false,
  unsure: false,
});

/**
 * Ends the sessions in one call room. Called again on a late room, it goes on
 * where it stopped: the room names the sessions it ended only once. `deadline`
 * is called for each request.
 */
async function leaveCallRoom(
  bindings: Pick<UserSocketBindings, "meetingRooms" | "voiceRooms">,
  room: LeavingRoom,
  reason: string,
  run: RunRequest,
  deadline: () => AbortSignal,
): Promise<void> {
  const { userId } = room;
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
    room.unsure = true;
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
 * Ends the sessions in each room, a few rooms at a time. Rooms that were late
 * are asked again once all have been asked, unless the reason is gone:
 * `isBack` says whether it is, null for unknown. Returns how many rooms could
 * not be asked.
 */
async function leaveCallRooms(
  bindings: Pick<UserSocketBindings, "meetingRooms" | "voiceRooms">,
  rooms: LeavingRoom[],
  reason: string,
  { run, stop, timeLeft }: Limits,
  isBack: () => Promise<boolean | null> = async () => false,
): Promise<number> {
  const firstDeadline = () =>
    AbortSignal.any([AbortSignal.timeout(GATEWAY_TIMEOUT_MS), stop]);
  for (let start = 0; start < rooms.length; start += ROOMS_AT_ONCE) {
    if (stop.aborted) {
      for (const room of rooms.slice(start)) room.late = true;
      break;
    }
    // With the lookup failed, the removal is what is known.
    if (await isBack()) break;
    await Promise.all(
      rooms
        .slice(start, start + ROOMS_AT_ONCE)
        .map((room) =>
          leaveCallRoom(bindings, room, reason, run, firstDeadline),
        ),
    );
  }

  const late = rooms.filter((room) => room.late);
  if (late.length > 0) {
    await pause(Math.min(ASK_AGAIN_AFTER_MS, timeLeft()));
  }
  for (let start = 0; start < late.length; start += ROOMS_AT_ONCE) {
    const back = await isBack();
    const left = timeLeft();
    if (left <= 0) break;
    // The groups still to come get an equal share of the time.
    const groups = Math.ceil((late.length - start) / ROOMS_AT_ONCE);
    const signal = AbortSignal.timeout(Math.floor(left / groups));
    await Promise.all(
      late.slice(start, start + ROOMS_AT_ONCE).map(async (room) => {
        // Media of sessions that did end goes in any case.
        if (room.ended || back === false) {
          await leaveCallRoom(bindings, room, reason, run, () => signal);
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
 * everyone's when `userId` is null (the server or the channels in
 * `channelIds` were deleted, so those ids must be read before). Every voice
 * room is asked: the gateway's roster leaves out warm standby sessions. DM
 * calls, other servers and the chat socket stay. Returns how many rooms could
 * not be asked.
 */
export async function endServerCalls(
  bindings: UserSocketBindings,
  serverId: string,
  userId: string | null,
  channelIds?: readonly string[],
  reason = userId === null
    ? "This server was deleted"
    : "You are no longer a member of this server",
): Promise<number> {
  const limits = startLimits();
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
  // This can run well after the removal: someone back in the server since
  // keeps the calls they joined.
  const isBack = async () =>
    userId !== null && isBackInServer(bindings.db, serverId, userId);

  return leaveCallRooms(
    bindings,
    ids.map((id) => leavingRoom(voiceRoomSlug(serverId, id), userId)),
    reason,
    limits,
    isBack,
  );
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
  waitUntil: WaitUntil | undefined,
  channelIds?: readonly string[],
  reason?: string,
): void {
  behindResponse(
    endServerCalls(
      { db, meetingRooms: env.MEETING_ROOM, voiceRooms: env.VOICE_ROOM },
      serverId,
      userId,
      channelIds,
      reason,
    ),
    "server_calls_end",
    serverId,
    waitUntil,
  );
}

/** Runs `work` behind the response; it resolves to the rooms it missed. */
function behindResponse(
  work: Promise<number>,
  event: string,
  serverId: string,
  waitUntil: WaitUntil | undefined,
): void {
  const logged = work.then(
    (failed) => {
      if (failed > 0) {
        logger.error(`${event}_incomplete`, { serverId, failed });
      }
    },
    (error: unknown) => {
      logger.error(`${event}_failed`, {
        serverId,
        error: error instanceof Error ? error.name : "unknown",
      });
    },
  );
  finishLater(logged, waitUntil);
}

/**
 * For a route that has just changed who may see a server's channels: the
 * server's voice rooms, or only `channelId`'s, ask again about the people in
 * their call, or only about `userId`. An empty room looks nothing up.
 */
export function recheckCallAccessAfterResponse(
  env: { MEETING_ROOM: Namespace },
  db: D1Database,
  serverId: string,
  waitUntil: WaitUntil | undefined,
  only: { channelId?: string; userId?: string } = {},
): void {
  behindResponse(
    recheckCallAccess(env.MEETING_ROOM, db, serverId, only),
    "call_access_recheck",
    serverId,
    waitUntil,
  );
}

/**
 * Asks each room, and once all have been asked, those that failed or were
 * late once more. Returns how many could not be asked.
 */
async function recheckCallAccess(
  meetingRooms: Namespace,
  db: D1Database,
  serverId: string,
  only: { channelId?: string; userId?: string },
): Promise<number> {
  const { run, stop, timeLeft } = startLimits();
  /** The rooms that did not answer, each given `ms`. */
  const ask = async (ids: string[], ms: number): Promise<string[]> => {
    const answered = await Promise.all(
      ids.map(async (id) => {
        try {
          const response = await run(() => {
            stop.throwIfAborted();
            return send(
              meetingRooms,
              voiceRoomSlug(serverId, id),
              `https://internal${CALL_ACCESS_PATH}`,
              { user_id: only.userId },
              AbortSignal.any([AbortSignal.timeout(ms), stop]),
            );
          });
          return response.ok;
        } catch {
          return false;
        }
      }),
    );
    return ids.filter((_, index) => !answered[index]);
  };

  const { results } = await db
    .prepare(
      `SELECT id FROM channels WHERE server_id = ? AND channel_type = 'voice'`,
    )
    .bind(serverId)
    .all<{ id: string }>();
  const late = await ask(
    results
      .map((row) => row.id)
      .filter((id) => !only.channelId || id === only.channelId),
    GATEWAY_TIMEOUT_MS,
  );
  if (late.length === 0 || timeLeft() <= ASK_AGAIN_AFTER_MS) return late.length;
  await pause(ASK_AGAIN_AFTER_MS);
  // Those still waiting for a turn get an equal share of the time.
  const groups = Math.ceil(late.length / ROOMS_AT_ONCE);
  return (await ask(late, Math.floor(timeLeft() / groups))).length;
}

/**
 * Waits for `work` as long as a person waits for an answer; what is not done
 * by then goes on behind the response.
 */
async function waitForAnswer(
  work: Promise<void>,
  waitUntil: WaitUntil | undefined,
): Promise<void> {
  finishLater(work, waitUntil);
  await Promise.race([work, pause(GATEWAY_TIMEOUT_MS)]);
}

/**
 * The global gateway's answer, asked once more when the first one was lost.
 * Null when it refused or could not be asked.
 */
async function askGateway(
  meetingRooms: Namespace,
  url: string,
  body: unknown,
  { run, stop }: Limits,
): Promise<{ body: unknown; unsure: boolean } | null> {
  for (let unsure = false; ; unsure = true) {
    try {
      const response = await run(() =>
        send(meetingRooms, "global-gateway", url, body, stop),
      );
      return response.ok ? { body: await response.json(), unsure } : null;
    } catch {
      if (unsure || stop.aborted) return null;
      await pause(ASK_AGAIN_AFTER_MS);
    }
  }
}

/** What is known of a disconnect when its caller is answered. */
export interface DisconnectOutcome {
  /** Sockets known to be closed. */
  closed: number;
  /** False when there may be more: something is late, failed or lost. */
  complete: boolean;
}

/**
 * Answers within GATEWAY_TIMEOUT_MS with what is known by then; the rest goes
 * on behind the response.
 */
export async function disconnectUserEverywhere(
  bindings: UserSocketBindings,
  userId: string,
  reason: string,
  waitUntil: WaitUntil | undefined,
): Promise<DisconnectOutcome> {
  const { db, meetingRooms } = bindings;
  const outcome: DisconnectOutcome = { closed: 0, complete: false };
  const disconnect = async () => {
    const limits = startLimits();
    // Where they are in voice. A gateway that is late with it is told to
    // disconnect them all the same.
    const reading = askGateway(meetingRooms, INTROSPECT_URL, {}, limits);
    await Promise.race([reading, pause(GATEWAY_TIMEOUT_MS)]);
    let failed = 0;
    const leaveGateway = async () => {
      const global = await askGateway(
        meetingRooms,
        DISCONNECT_URL,
        { user_id: userId, reason },
        limits,
      );
      if (!global) failed += 1;
      const { closed } = (global?.body ?? {}) as { closed?: number };
      if (typeof closed === "number") outcome.closed += closed;
      return global?.unsure === true;
    };
    const leaveCalls = async () => {
      const read = await reading;
      if (!read) failed += 1;
      const roster = (read?.body ?? {}) as VoiceRoster;
      const slugs = await Promise.all(
        (roster.voice_channels ?? [])
          .filter((room) =>
            room.members.some((member) => member.user_id === userId),
          )
          .map((room) =>
            callRoomSlug(db, room.channel_id).catch(() => {
              failed += 1;
              return null;
            }),
          ),
      );
      const rooms = [...new Set(slugs.filter((slug) => slug !== null))].map(
        (slug) => leavingRoom(slug, userId),
      );
      const missed = await leaveCallRooms(bindings, rooms, reason, limits);
      failed += missed;
      for (const room of rooms) {
        if (!room.late && !room.refused) outcome.closed += room.closed;
      }
      return rooms.some((room) => room.unsure);
    };
    // At the same time: a gateway that hangs must not keep the calls going.
    const unsure = await Promise.all([leaveGateway(), leaveCalls()]);
    outcome.complete = failed === 0 && !unsure.includes(true);
    if (failed > 0) logger.error("user_disconnect_incomplete", { failed });
  };
  await waitForAnswer(disconnect(), waitUntil);
  return { ...outcome };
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
 * refuses them from then on. Answers within GATEWAY_TIMEOUT_MS; a late room
 * is still asked behind the response. Never throws.
 */
export async function endCallsBetween(
  bindings: Pick<UserSocketBindings, "meetingRooms" | "voiceRooms">,
  userA: string,
  userB: string,
  waitUntil: WaitUntil | undefined,
): Promise<void> {
  const slug = dmCallRoomSlug(userA, userB);
  const end = async () => {
    const limits = startLimits();
    const [ring, rooms] = await Promise.all([
      askGateway(
        bindings.meetingRooms,
        `https://internal${CALL_STOP_BETWEEN_PATH}`,
        { user_ids: [userA, userB] },
        limits,
      ),
      leaveCallRooms(
        bindings,
        [leavingRoom(slug, userA), leavingRoom(slug, userB)],
        "This call has ended.",
        limits,
      ),
    ]);
    const failed = rooms + (ring ? 0 : 1);
    if (failed > 0) logger.error("block_calls_end_incomplete", { failed });
  };
  await waitForAnswer(end(), waitUntil);
}

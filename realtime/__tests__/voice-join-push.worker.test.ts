// Voice-join pushes (src/lib/voice-join-push.ts): the global gateway counts
// joins from the roster the rooms push to it, waits out a window, and sends
// one data push per device of each person who should hear of it. Against
// miniflare's D1 and the real gateway object; only FCM is replaced.

import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";

import schema from "../../d1_schema.sql?raw";
import { PERMISSIONS } from "../../src/lib/permissions";
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import { VOICE_JOIN_COOLDOWN_MS } from "../../src/lib/voice-join-push";
import type { FcmMessage, FcmSender } from "../../src/server/fcm";
import { voiceJoinPushRoutes } from "../../src/server/routes/voice-join-push";
import { memoryAuth, testServices } from "../../src/server/testing";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";
import { VOICE_ROSTER_GATEWAY, VOICE_ROSTER_PATH } from "../voice-roster";

const db = env.DB as unknown as D1Database;
const WINDOW_MS = 400;

/** Bearer header -> user id, for memoryAuth. */
const sessions: Record<string, string> = {};

async function run(sql: string, ...binds: unknown[]) {
  await db
    .prepare(sql)
    .bind(...binds)
    .run();
}

function gateway() {
  return env.MEETING_ROOM.get(
    env.MEETING_ROOM.idFromName(VOICE_ROSTER_GATEWAY),
  );
}

interface Sent {
  token: string;
  message: FcmMessage;
}

/** Replaces the gateway's FCM sender and shortens its window; returns the log. */
async function fakePush(flag: string | null = "1"): Promise<Sent[]> {
  const sent: Sent[] = [];
  const sender: FcmSender = {
    send: async (token, message) => {
      sent.push({ token, message });
      return { ok: true };
    },
  };
  await runInDurableObject(gateway(), (instance) => {
    const live = instance as unknown as {
      env: Record<string, unknown>;
      voiceJoinWindowMs: number;
      voiceJoinSender: () => FcmSender | null;
    };
    live.env = { ...live.env, VOICE_JOIN_PUSH_ENABLED: flag ?? undefined };
    live.voiceJoinWindowMs = WINDOW_MS;
    live.voiceJoinSender = () => sender;
  });
  return sent;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The gateway's join window, as the tests below drive it. */
interface JoinWindow {
  voiceJoinWindowMs: number;
  voiceJoinTracker: {
    joins: ReadonlyMap<string, { channelId: string; userId: string }>;
  };
  flushVoiceJoins: (channelId: string) => Promise<void>;
}

/**
 * Holds the window open until `endWindow`, for tests where something has to
 * happen inside it: a loaded machine can be slower than any short window.
 * The timer it leaves behind fires after its joins have expired, so sends
 * nothing into a later test.
 */
async function holdWindow() {
  await runInDurableObject(gateway(), (instance) => {
    (instance as unknown as JoinWindow).voiceJoinWindowMs =
      2 * VOICE_JOIN_COOLDOWN_MS;
  });
}

/** Resolves once the gateway has counted this person's join. */
async function counted(channelId: string, user: TestUser) {
  await vi.waitFor(
    async () => {
      const found = await runInDurableObject(gateway(), (instance) =>
        [
          ...(
            instance as unknown as JoinWindow
          ).voiceJoinTracker.joins.values(),
        ].some(
          (join) => join.channelId === channelId && join.userId === user.id,
        ),
      );
      expect(found).toBe(true);
    },
    { timeout: 5_000 },
  );
}

/** Ends the channel's window; resolves once its pushes have gone out. */
async function endWindow(channelId: string) {
  await runInDurableObject(gateway(), (instance) =>
    (instance as unknown as JoinWindow).flushVoiceJoins(channelId),
  );
}

beforeAll(async () => {
  const statements = schema
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) {
    await db.prepare(statement).run();
  }
  // The object must know it is the global gateway before rosters arrive.
  const ticket = await issueSocketTicket(
    {
      accessMode: "authenticated",
      audience: "global",
      expiresAt: Date.now() + 60_000,
      nonce: crypto.randomUUID(),
      roomSlug: "global-gateway",
      subject: "voice-join-observer",
    },
    env.CALLS_APP_SECRET,
  );
  const verified = await verifySocketTicket(ticket, env.CALLS_APP_SECRET, {
    accessMode: "authenticated",
    audience: "global",
    now: Date.now(),
    roomSlug: "global-gateway",
  });
  if (!verified.ok) throw new Error("Expected test ticket to verify");
  const response = await gateway().fetch("https://internal/api/gateway?v=1", {
    headers: appendRealtimeAdmissionHeaders(
      new Headers({
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": "ralph.realtime.v1",
      }),
      await createRealtimeAdmissionContext(verified.claims),
    ),
  });
  expect(response.status).toBe(101);
  response.webSocket?.accept();
});

interface TestUser {
  id: string;
  username: string;
  name: string;
}

async function newUser(
  name: string,
  patch: { status?: string; voiceJoinNotify?: number; tokens?: number } = {},
): Promise<TestUser> {
  const tag = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  const user = { id: `${name}-${tag}`, username: `${name}${tag}`, name };
  await run(
    `INSERT INTO users (id, username, display_name, avatar_url, status, voice_join_notify, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    user.id,
    user.username,
    `${name} Display`,
    `/api/avatars/${user.id}`,
    patch.status ?? "online",
    patch.voiceJoinNotify ?? 1,
    new Date().toISOString(),
  );
  for (let i = 0; i < (patch.tokens ?? 1); i++) {
    await run(
      `INSERT INTO push_tokens (id, user_id, token, platform) VALUES (?, ?, ?, 'android')`,
      crypto.randomUUID(),
      user.id,
      `token-${user.id}-${i}`,
    );
  }
  sessions[`Bearer token-${user.id}`] = user.id;
  return user;
}

/** A server "Ralph HQ" with a voice channel "Lounge"; everyone may see it. */
async function voiceServer(members: TestUser[]) {
  const serverId = `server-${crypto.randomUUID()}`;
  const channelId = `voice-${crypto.randomUUID()}`;
  const everyone = `role-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO servers (id, name, owner_id) VALUES (?, 'Ralph HQ', ?)`,
    serverId,
    members[0]!.id,
  );
  await run(
    `INSERT INTO roles (id, server_id, name, permissions, is_default)
     VALUES (?, ?, '@everyone', ?, 1)`,
    everyone,
    serverId,
    PERMISSIONS.VIEW_CHANNELS | PERMISSIONS.CONNECT,
  );
  await run(
    `INSERT INTO channels (id, server_id, name, channel_type)
     VALUES (?, ?, 'Lounge', 'voice')`,
    channelId,
    serverId,
  );
  for (const member of members) {
    await run(
      `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
      serverId,
      member.id,
    );
    await run(
      `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
      serverId,
      member.id,
      everyone,
    );
  }
  return { serverId, channelId };
}

let rosterSeq = 0;
/** Pushes a channel's roster to the gateway the way the channel's room does. */
async function roster(channelId: string, users: TestUser[]) {
  rosterSeq += 1;
  const now = Date.now();
  const response = await gateway().fetch(
    `https://internal${VOICE_ROSTER_PATH}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channel_id: channelId,
        room_slug: `room-of-${channelId}`,
        seq: now * 1000 + rosterSeq,
        started_at: users.length > 0 ? now : null,
        members: users.map((user) => ({
          user_id: user.id,
          name: user.name,
          username: user.username,
          connected: true,
          connection_state: "connected",
          disconnected_at: null,
          reconnect_expires_at: null,
          self_mute: true,
          self_deaf: false,
          self_video: false,
          self_stream: false,
          joined_at: now,
        })),
      }),
    },
  );
  expect(response.status).toBe(200);
}

/** The pushes by user id (tokens are `token-<user id>-<n>`). */
function byUser(sent: readonly Sent[]) {
  const out = new Map<string, FcmMessage[]>();
  for (const { token, message } of sent) {
    const userId = token.replace(/^token-/, "").replace(/-\d+$/, "");
    out.set(userId, [...(out.get(userId) ?? []), message]);
  }
  return out;
}

async function block(blocker: TestUser, blocked: TestUser) {
  await run(
    `INSERT INTO relationships (user_id, target_user_id, type) VALUES (?, ?, 1)`,
    blocker.id,
    blocked.id,
  );
}

describe("voice-join pushes from the global gateway", () => {
  it("sends one push per eligible device after the window, grouping the joins in it", async () => {
    const sent = await fakePush();
    const ana = await newUser("ana", { tokens: 0 });
    const ben = await newUser("ben", { tokens: 0 });
    const rae = await newUser("rae", { tokens: 2 });
    const tia = await newUser("tia"); // blocked ana
    const uma = await newUser("uma", { status: "dnd" });
    const vic = await newUser("vic"); // explicit Mentions
    const wes = await newUser("wes", { voiceJoinNotify: 0 });
    const xan = await newUser("xan"); // not in the server
    const zed = await newUser("zed"); // already in the channel
    const mel = await newUser("mel"); // muted the channel
    const noToken = await newUser("sol", { tokens: 0 });
    const { serverId, channelId } = await voiceServer([
      ana,
      ben,
      rae,
      tia,
      uma,
      vic,
      wes,
      zed,
      mel,
      noToken,
    ]);
    await block(tia, ana);
    await run(
      `INSERT INTO notification_settings (user_id, target_type, target_id, level, muted, updated_at)
       VALUES (?, 'server', ?, 'mentions', 0, ?)`,
      vic.id,
      serverId,
      new Date().toISOString(),
    );
    await run(
      `INSERT INTO notification_settings (user_id, target_type, target_id, level, muted, updated_at)
       VALUES (?, 'channel', ?, NULL, 1, ?)`,
      mel.id,
      channelId,
      new Date().toISOString(),
    );

    await holdWindow();
    await roster(channelId, [zed]);
    await counted(channelId, zed);
    await roster(channelId, [zed, ana]);
    await counted(channelId, ana);
    await roster(channelId, [zed, ana, ben]);
    await counted(channelId, ben);
    // Nothing goes out while the window is open.
    expect(sent).toEqual([]);
    await endWindow(channelId);

    const pushes = byUser(sent);
    expect([...pushes.keys()].sort()).toEqual([rae.id, tia.id].sort());
    // Two devices, one push each, naming the three who joined in the window
    // (zed first: he is in the channel, so he is told nothing himself).
    expect(pushes.has(xan.id)).toBe(false); // not in the server
    expect(pushes.get(rae.id)).toHaveLength(2);
    const [first] = pushes.get(rae.id)!;
    expect(first).toEqual({
      data: {
        ralph: "2",
        kind: "voice_join",
        channelId,
        serverId,
        userIds: `${zed.id},${ana.id},${ben.id}`,
        count: "3",
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      },
      android: { priority: "NORMAL", ttl: "300s" },
    });
    // The one who blocked ana hears of the other two only.
    expect(pushes.get(tia.id)).toHaveLength(1);
    expect(pushes.get(tia.id)![0]!.data).toMatchObject({
      userIds: `${zed.id},${ben.id}`,
      count: "2",
    });
    // No names, text or avatars through the push provider.
    const everything = JSON.stringify(sent);
    for (const word of ["Display", "Lounge", "Ralph HQ", "avatars"]) {
      expect(everything).not.toContain(word);
    }
  });

  it("counts a standby promotion as a join, and a standby session not at all", async () => {
    const sent = await fakePush();
    const ana = await newUser("ana", { tokens: 0 });
    const rae = await newUser("rae");
    const { channelId } = await voiceServer([ana, rae]);

    // A standby session is not in the room's roster: nothing changes here.
    await roster(channelId, []);
    await pause(WINDOW_MS * 2);
    expect(sent).toEqual([]);

    // Promotion puts it in the roster, which is a join.
    await roster(channelId, [ana]);
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5_000 });
    expect(sent[0]!.token).toBe(`token-${rae.id}-0`);
    expect(sent[0]!.message.data).toMatchObject({ userIds: ana.id });
  });

  it("does not announce the same person again within the cooldown", async () => {
    const sent = await fakePush();
    const ana = await newUser("ana", { tokens: 0 });
    const rae = await newUser("rae");
    const { channelId } = await voiceServer([ana, rae]);

    await roster(channelId, [ana]);
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5_000 });
    await roster(channelId, []);
    await roster(channelId, [ana]);
    await pause(WINDOW_MS * 3);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing for a joiner who left before the window ended", async () => {
    const sent = await fakePush();
    const ana = await newUser("ana", { tokens: 0 });
    const rae = await newUser("rae");
    const { channelId } = await voiceServer([ana, rae]);

    await holdWindow();
    await roster(channelId, [ana]);
    await counted(channelId, ana);
    await roster(channelId, []);
    await endWindow(channelId);
    expect(sent).toEqual([]);
  });

  it("sends nothing for a DM call, which keeps its ring", async () => {
    const sent = await fakePush();
    const ana = await newUser("ana", { tokens: 0 });
    const rae = await newUser("rae");
    const channelId = `dm-${crypto.randomUUID()}`;
    await run(
      `INSERT INTO channels (id, server_id, name, channel_type) VALUES (?, NULL, 'DM', 'dm')`,
      channelId,
    );
    await run(
      `INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?), (?, ?)`,
      channelId,
      ana.id,
      channelId,
      rae.id,
    );
    await roster(channelId, [ana]);
    await pause(WINDOW_MS * 3);
    expect(sent).toEqual([]);
  });

  it.each([null, "", "0", "false", "no", "2"])(
    "sends nothing when VOICE_JOIN_PUSH_ENABLED is %j",
    async (flag) => {
      const sent = await fakePush(flag);
      const ana = await newUser("ana", { tokens: 0 });
      const rae = await newUser("rae");
      const { channelId } = await voiceServer([ana, rae]);
      await roster(channelId, [ana]);
      await pause(WINDOW_MS * 3);
      expect(sent).toEqual([]);
    },
  );

  it.each(["1", "true", "TRUE"])(
    "sends when VOICE_JOIN_PUSH_ENABLED is %j",
    async (flag) => {
      const sent = await fakePush(flag);
      const ana = await newUser("ana", { tokens: 0 });
      const rae = await newUser("rae");
      const { channelId } = await voiceServer([ana, rae]);
      await roster(channelId, [ana]);
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5_000 });
    },
  );

  it("does nothing when push is not configured", async () => {
    await runInDurableObject(gateway(), (instance) => {
      const live = instance as unknown as {
        voiceJoinWindowMs: number;
        voiceJoinSender: () => FcmSender | null;
      };
      live.voiceJoinWindowMs = WINDOW_MS;
      live.voiceJoinSender = () => null;
    });
    const ana = await newUser("ana", { tokens: 0 });
    const rae = await newUser("rae");
    const { channelId } = await voiceServer([ana, rae]);
    await roster(channelId, [ana]);
    await pause(WINDOW_MS * 3);
    // No sender, no throw: the gateway still takes the next roster.
    await roster(channelId, []);
  });
});

describe("GET /api/push/voice-join", () => {
  const routes = voiceJoinPushRoutes(
    testServices({
      auth: memoryAuth(sessions),
      db,
      env: { MEETING_ROOM: env.MEETING_ROOM } as never,
    }),
  );

  async function fetchText(
    user: TestUser | null,
    channelId: string,
    users: string,
    count?: number,
  ) {
    const headers = new Headers();
    if (user) headers.set("authorization", `Bearer token-${user.id}`);
    const query = new URLSearchParams({ channel: channelId, users });
    if (count !== undefined) query.set("count", String(count));
    const response = await routes.GET({
      request: new Request(`https://yap.test/api/push/voice-join?${query}`, {
        headers,
      }),
    });
    return {
      status: response.status,
      cache: response.headers.get("cache-control"),
      body:
        response.status === 200
          ? ((await response.json()) as Record<string, unknown>)
          : await response.text(),
    };
  }

  it("answers the words of the push: names, channel, server and the first avatar", async () => {
    const ana = await newUser("ana", { tokens: 0 });
    const ben = await newUser("ben", { tokens: 0 });
    const cy = await newUser("cy", { tokens: 0 });
    const rae = await newUser("rae");
    const { serverId, channelId } = await voiceServer([ana, ben, cy, rae]);

    expect(await fetchText(rae, channelId, ana.id)).toMatchObject({
      status: 200,
      cache: "no-store",
      body: {
        channel_id: channelId,
        server_id: serverId,
        title: "ana Display joined",
        text: "Lounge · Ralph HQ",
        avatar_url: `/api/avatars/${ana.id}`,
        user_ids: [ana.id],
        count: 1,
      },
    });
    expect(
      (await fetchText(rae, channelId, `${ana.id},${ben.id}`)).body,
    ).toMatchObject({ title: "ana Display and ben Display joined", count: 2 });
    expect(
      (await fetchText(rae, channelId, `${ana.id},${ben.id},${cy.id}`, 5)).body,
    ).toMatchObject({
      title: "ana Display and 4 others joined",
      user_ids: [ana.id, ben.id, cy.id],
      count: 5,
    });
  });

  it("answers 204 with nothing when the device should draw nothing", async () => {
    const ana = await newUser("ana", { tokens: 0 });
    const ben = await newUser("ben", { tokens: 0 });
    const inChannel = await newUser("zed");
    const dnd = await newUser("uma", { status: "dnd" });
    const off = await newUser("wes", { voiceJoinNotify: 0 });
    const muted = await newUser("mel");
    const level = await newUser("vic");
    const blocker = await newUser("tia");
    const stranger = await newUser("xan");
    const { serverId, channelId } = await voiceServer([
      ana,
      ben,
      inChannel,
      dnd,
      off,
      muted,
      level,
      blocker,
    ]);
    await run(
      `INSERT INTO notification_settings (user_id, target_type, target_id, level, muted, updated_at)
       VALUES (?, 'channel', ?, NULL, 1, ?)`,
      muted.id,
      channelId,
      new Date().toISOString(),
    );
    await run(
      `INSERT INTO notification_settings (user_id, target_type, target_id, level, muted, updated_at)
       VALUES (?, 'channel', ?, 'none', 0, ?)`,
      level.id,
      channelId,
      new Date().toISOString(),
    );
    await block(blocker, ana);
    await roster(channelId, [inChannel]);

    for (const user of [inChannel, dnd, off, muted, level, blocker, stranger]) {
      const answer = await fetchText(user, channelId, ana.id);
      expect([user.username, answer.status, answer.body]).toEqual([
        user.username,
        204,
        "",
      ]);
    }
    // The blocked joiner is left out, not the whole push.
    expect(
      (await fetchText(blocker, channelId, `${ana.id},${ben.id}`)).body,
    ).toMatchObject({
      title: "ben Display joined",
      user_ids: [ben.id],
      count: 1,
    });
    // A joiner is told nothing of their own join.
    expect((await fetchText(ana, channelId, ana.id)).status).toBe(204);
    // Not a server channel.
    expect((await fetchText(ben, serverId, ana.id)).status).toBe(204);
  });

  it("names only members of the channel's server", async () => {
    const ana = await newUser("ana", { tokens: 0 });
    const outsider = await newUser("out", { tokens: 0 });
    const rae = await newUser("rae");
    const { channelId } = await voiceServer([ana, rae]);

    // Asking about a user who is no member of the server names nothing.
    const alone = await fetchText(rae, channelId, outsider.id);
    expect([alone.status, alone.body]).toEqual([204, ""]);
    // Mixed in with a member, the outsider is dropped like a blocked joiner.
    const mixed = await fetchText(
      rae,
      channelId,
      `${outsider.id},${ana.id}`,
      2,
    );
    expect(mixed).toMatchObject({
      status: 200,
      body: { title: "ana Display joined", user_ids: [ana.id], count: 1 },
    });
    expect(JSON.stringify(mixed.body)).not.toContain("out");
  });

  it("rejects a bad request and an unsigned caller", async () => {
    const rae = await newUser("rae");
    const { channelId } = await voiceServer([rae]);
    expect((await fetchText(null, channelId, "a")).status).toBe(401);
    expect((await fetchText(rae, "", "a")).status).toBe(400);
    expect((await fetchText(rae, channelId, "")).status).toBe(400);
    expect((await fetchText(rae, channelId, "a,b,c,d")).status).toBe(400);
    expect((await fetchText(rae, channelId, "a,b", 1)).status).toBe(400);
  });
});

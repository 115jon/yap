import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";
import { GatewayOp } from "../../src/lib/gateway-protocol";
import { deliverAccountWebhook } from "./account-webhook";

// Presence in a room (realtime/meeting-room.ts): what a person's own devices
// and what everyone else hears when a status changes or a device comes and goes.

type Frame = { op: number; d: any };
type Place = "global" | "room";

interface Client {
  socket: WebSocket;
  frames: Frame[];
  sessionId: string;
}

async function admissionHeaders(name: string, subject: string, place: Place) {
  const roomSlug = place === "global" ? "global-gateway" : name;
  const ticket = await issueSocketTicket(
    {
      accessMode: "authenticated",
      audience: place,
      expiresAt: Date.now() + 60_000,
      nonce: crypto.randomUUID(),
      roomSlug,
      subject,
    },
    env.CALLS_APP_SECRET,
  );
  const verification = await verifySocketTicket(ticket, env.CALLS_APP_SECRET, {
    accessMode: "authenticated",
    audience: place,
    now: Date.now(),
    roomSlug,
  });
  if (!verification.ok) throw new Error(`ticket for ${name}`);
  return appendRealtimeAdmissionHeaders(
    new Headers({
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": "ralph.realtime.v1",
    }),
    await createRealtimeAdmissionContext(verification.claims),
  );
}

function roomOf(name: string) {
  return env.MEETING_ROOM.get(env.MEETING_ROOM.idFromName(name));
}

/** Under the 5 s test timeout; the default 1 s is short on a busy machine. */
const SETTLE = { timeout: 4_000, interval: 5 };

async function waitForFrame(
  client: Client,
  predicate: (frame: Frame) => boolean,
  from = 0,
): Promise<Frame> {
  let found: Frame | undefined;
  await vi.waitFor(() => {
    found = client.frames.slice(from).find(predicate);
    expect(found).toBeDefined();
  }, SETTLE);
  return found as Frame;
}

/** Opens a socket and records every frame. */
async function open(
  name: string,
  userId: string,
  place: Place = "global",
): Promise<Client> {
  const response = await roomOf(name).fetch(
    place === "global"
      ? "https://internal/api/gateway?v=1"
      : `https://internal/api/channels/${name}/ws?v=1`,
    { headers: await admissionHeaders(name, userId, place) },
  );
  expect(response.status).toBe(101);
  const socket = response.webSocket;
  if (!socket) throw new Error("no socket");
  const client: Client = { socket, frames: [], sessionId: "" };
  socket.addEventListener("message", (event) => {
    client.frames.push(JSON.parse(event.data as string) as Frame);
  });
  socket.accept();
  await waitForFrame(client, (frame) => frame.op === GatewayOp.Hello);
  return client;
}

function send(client: Client, op: number, d: unknown) {
  client.socket.send(JSON.stringify({ op, d }));
}

async function connect(
  name: string,
  userId: string,
  place: Place = "global",
  identify: Record<string, unknown> = {},
): Promise<Client> {
  const client = await open(name, userId, place);
  send(client, GatewayOp.Identify, { name: userId, ...identify });
  const ready = await waitForFrame(
    client,
    (frame) => frame.op === GatewayOp.Ready,
  );
  client.sessionId = ready.d.participant_id;
  return client;
}

/** Comes back on a new socket for the session `client` had. */
async function resume(
  name: string,
  userId: string,
  client: Client,
  place: Place = "global",
  seqAck = 0,
): Promise<Client> {
  const back = await open(name, userId, place);
  send(back, GatewayOp.Resume, {
    session_id: client.sessionId,
    seq_ack: seqAck,
  });
  await waitForFrame(back, (frame) => frame.op === GatewayOp.Resumed);
  back.sessionId = client.sessionId;
  return back;
}

async function person(status: string) {
  const id = `u-${crypto.randomUUID()}`;
  await env.DB.prepare(
    "INSERT INTO users (id, username, status) VALUES (?, ?, ?)",
  )
    .bind(id, id, status)
    .run();
  return id;
}

/** Worded unlike the room's own read, which failStatusReads fails. */
async function storedStatus(userId: string) {
  const row = await env.DB.prepare("SELECT id, status FROM users WHERE id = ?")
    .bind(userId)
    .first<{ status: string }>();
  return row?.status;
}

async function storeStatus(userId: string, status: string) {
  await env.DB.prepare("UPDATE users SET status = ? WHERE id = ?")
    .bind(status, userId)
    .run();
}

const setStatus = (client: Client, status: string) =>
  send(client, GatewayOp.PresenceUpdate, { status });

/** What POST /api/presence tells the gateway; its answer. */
async function postStatus(name: string, userId: string, status: string) {
  const response = await roomOf(name).fetch("https://internal/broadcast", {
    method: "POST",
    body: JSON.stringify({
      target_user_id: userId,
      event: "PRESENCE_UPDATE",
      data: { user_id: userId, status },
    }),
  });
  const text = await response.text();
  return text.startsWith("{") ? JSON.parse(text).status : text;
}

/** PRESENCE_UPDATE data about `userId`, in order. */
function updates(client: Client, userId: string, from = 0) {
  return client.frames
    .slice(from)
    .filter(
      ({ d }) => d?.event === "PRESENCE_UPDATE" && d.data.user_id === userId,
    )
    .map(({ d }) => d.data);
}

const isUpdate = (userId: string, status: string) => (frame: Frame) =>
  frame.d?.event === "PRESENCE_UPDATE" &&
  frame.d.data.user_id === userId &&
  frame.d.data.status === status;

/** The entries for `userId` in the last PRESENCE_LIST. */
function listed(client: Client, userId: string) {
  const list = client.frames.findLast(({ d }) => d?.event === "PRESENCE_LIST")
    ?.d.data;
  return list.users.filter((user: any) => user.user_id === userId);
}

/** Every frame that names `userId`, whatever it is. */
const naming = (client: Client, userId: string, from = 0) =>
  client.frames
    .slice(from)
    .filter((frame) => JSON.stringify(frame).includes(userId));

/** A later join `client` heard of: all broadcasts before it have arrived. */
async function mark(name: string, client: Client) {
  const id = await person("online");
  const other = await connect(name, id);
  await waitForFrame(client, (frame) => frame.d?.data?.user_id === id);
  other.socket.close(1000, "done");
}

/** Whoever is in `users` has their stored status unreadable in this room. */
async function failStatusReads(name: string, users: Set<string>) {
  await runInDurableObject(roomOf(name), (instance) => {
    const room = instance as unknown as { env: { DB: D1Database } };
    room.env.DB = new Proxy(room.env.DB, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (key !== "prepare")
          return typeof value === "function" ? value.bind(target) : value;
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (sql !== "SELECT status FROM users WHERE id = ?") return statement;
          return {
            bind: (id: string) => ({
              first: async () => {
                if (users.has(id)) throw new Error("unavailable");
                return statement.bind(id).first();
              },
            }),
          };
        };
      },
    });
  });
}

/** Reads an unread status again after `ms` each; never when empty. */
async function setRetryDelays(name: string, ...ms: number[]) {
  await runInDurableObject(roomOf(name), (instance) => {
    (
      instance as unknown as { statusRetryDelaysMs: number[] }
    ).statusRetryDelaysMs = ms;
  });
}

/** Runs `during` while the room waits for `methodName` to finish. */
async function whileRoomAwaits(
  name: string,
  methodName: "restoreSessionSubscriptions" | "fetchProfile",
  start: () => Promise<Client>,
  during: () => Promise<unknown>,
): Promise<Client> {
  let reached = false;
  let released = false;
  await runInDurableObject(roomOf(name), (instance) => {
    const room = instance as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const original = room[methodName];
    room[methodName] = async function (...args) {
      reached = true;
      while (!released) await new Promise((resolve) => setTimeout(resolve, 5));
      room[methodName] = original;
      return original.apply(this, args);
    };
  });
  const started = start();
  await vi.waitFor(() => expect(reached).toBe(true), SETTLE);
  await during();
  released = true;
  return started;
}

/** The session of a closed socket is held for a resume. */
async function waitUntilHeld(name: string, client: Client) {
  await vi.waitFor(async () => {
    const held = await runInDurableObject(roomOf(name), (instance) =>
      (
        instance as unknown as { resumableSessions: Map<string, unknown> }
      ).resumableSessions.has(client.sessionId),
    );
    expect(held).toBe(true);
  }, SETTLE);
}

async function setActivityInterval(name: string, ms: number) {
  await runInDurableObject(roomOf(name), (instance) => {
    (
      instance as unknown as { gameActivity: { broadcastIntervalMs: number } }
    ).gameActivity.broadcastIntervalMs = ms;
  });
}

const STARTED_AT = Date.now() - 60_000;
const play = (client: Client, name: string) =>
  send(client, GatewayOp.ActivityUpdate, {
    game_activity: {
      kind: "playing",
      name,
      started_at: STARTED_AT,
      source: "manual",
    },
  });
const isPlaying = (userId: string, name: string) => (frame: Frame) =>
  frame.d?.event === "PRESENCE_UPDATE" &&
  frame.d.data.user_id === userId &&
  frame.d.data.game_activity?.name === name;

async function shareServer(...userIds: string[]) {
  const serverId = crypto.randomUUID();
  for (const userId of userIds) {
    await env.DB.prepare(
      "INSERT INTO server_members (server_id, user_id) VALUES (?, ?)",
    )
      .bind(serverId, userId)
      .run();
  }
  return serverId;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const gone = (userId: string) => ({
  user_id: userId,
  status: "offline",
  platforms: [],
});

/** A room with someone in it who hears what others hear. */
async function roomWithWatcher() {
  const name = crypto.randomUUID();
  const watcherId = await person("online");
  return { name, watcherId, watcher: await connect(name, watcherId) };
}

beforeAll(async () => {
  for (const sql of [
    "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, status TEXT, custom_status TEXT, updated_at TEXT, share_activity INTEGER NOT NULL DEFAULT 1)",
    "CREATE TABLE IF NOT EXISTS server_members (server_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (server_id, user_id))",
    "CREATE TABLE IF NOT EXISTS relationships (user_id TEXT NOT NULL, target_user_id TEXT NOT NULL, type INTEGER NOT NULL, PRIMARY KEY (user_id, target_user_id))",
    "CREATE TABLE IF NOT EXISTS dm_recipients (channel_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (channel_id, user_id))",
  ]) {
    await env.DB.prepare(sql).run();
  }
});

describe("MeetingRoom presence for others", () => {
  it("announces an online connect and lists it once per person", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    await connect(name, user);
    await connect(name, user);
    await mark(name, watcher);
    expect(updates(watcher, user)[0]).toEqual({
      user_id: user,
      status: "online",
      platforms: ["web"],
    });
    const later = await connect(name, await person("online"));
    expect(listed(later, user)).toMatchObject([
      { status: "online", platforms: ["web"] },
    ]);
  });

  it("sends nothing for an offline connect", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("offline");
    await connect(name, user);
    await mark(name, watcher);
    expect(naming(watcher, user)).toEqual([]);
  });

  it("lists only people who are present, and the viewer", async () => {
    const name = crypto.randomUUID();
    const user = await person("offline");
    const own = await connect(name, user);
    const later = await connect(name, await person("online"));
    expect(naming(later, user)).toEqual([]);
    expect(listed(own, user)).toMatchObject([
      { status: "offline", platforms: ["web"] },
    ]);
  });

  it("sends the same for a switch to offline as for the last close", async () => {
    const { name, watcher } = await roomWithWatcher();
    const [switched, closed] = [await person("online"), await person("online")];
    const one = await connect(name, switched);
    const two = await connect(name, closed);
    await mark(name, watcher);
    const from = watcher.frames.length;
    setStatus(one, "offline");
    two.socket.close(1000, "done");
    await waitForFrame(one, isUpdate(switched, "offline"));
    await mark(name, watcher);
    expect(updates(watcher, switched, from)).toEqual([gone(switched)]);
    expect(updates(watcher, closed, from)).toEqual([gone(closed)]);
  });

  it("sends nothing when offline devices close", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("offline");
    const one = await connect(name, user);
    const two = await connect(name, user);
    await mark(name, watcher);
    one.socket.close(1000, "done");
    await mark(name, watcher);
    two.socket.close(1000, "done");
    await mark(name, watcher);
    expect(naming(watcher, user)).toEqual([]);
  });

  it("announces someone whose sessions are all ended as offline", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    await connect(name, user);
    const held = await connect(name, user);
    held.socket.close(1000, "lost");
    await waitUntilHeld(name, held);
    const response = await roomOf(name).fetch(
      "https://internal/admin/disconnect-user",
      { method: "POST", body: JSON.stringify({ user_id: user }) },
    );
    expect(response.status).toBe(200);
    await mark(name, watcher);
    expect(updates(watcher, user).at(-1)).toEqual(gone(user));
    const later = await connect(name, await person("online"));
    expect(listed(later, user)).toEqual([]);
  });

  it("keeps a person online until their last device closes", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("dnd");
    const one = await connect(name, user);
    const two = await connect(name, user, "global", { platform: "desktop" });
    await mark(name, watcher);
    let from = watcher.frames.length;
    one.socket.close(1000, "done");
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([
      { user_id: user, status: "dnd", platforms: ["desktop"] },
    ]);
    from = watcher.frames.length;
    two.socket.close(1000, "done");
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([gone(user)]);
  });

  it("sends one event for offline while a game is shown", async () => {
    const { name, watcher, watcherId } = await roomWithWatcher();
    await setActivityInterval(name, 20);
    const user = await person("online");
    await shareServer(user, watcherId);
    const client = await connect(name, user);
    play(client, "Hades");
    await waitForFrame(watcher, isPlaying(user, "Hades"));
    const from = watcher.frames.length;
    setStatus(client, "offline");
    // The own devices hear the activity end: the flush has run.
    await waitForFrame(client, (frame) => {
      const data = frame.d?.data;
      return data?.status === "offline" && data.game_activity === null;
    });
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([gone(user)]);
  });

  it("shows the game again after a quick offline and online", async () => {
    const { name, watcher, watcherId } = await roomWithWatcher();
    await setActivityInterval(name, 400);
    const user = await person("online");
    await shareServer(user, watcherId);
    const client = await connect(name, user);
    play(client, "Hades");
    await waitForFrame(watcher, isPlaying(user, "Hades"));
    const from = watcher.frames.length;
    setStatus(client, "offline");
    setStatus(client, "online");
    await waitForFrame(watcher, isPlaying(user, "Hades"), from);
    expect(updates(watcher, user, from).map((data) => data.status)).toEqual([
      "offline",
      "online",
      "online",
    ]);
  });
});

describe("MeetingRoom presence across a person's devices", () => {
  it("gives a lost session the status chosen while it was away", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    const one = await connect(name, user);
    const two = await connect(name, user);
    one.socket.close(1000, "lost");
    await mark(name, watcher);
    const from = watcher.frames.length;
    setStatus(two, "offline");
    await waitForFrame(two, isUpdate(user, "offline"));
    two.socket.close(1000, "done");
    await mark(name, watcher);
    const back = await resume(name, user, one);
    await waitForFrame(back, (frame) => frame.d?.event === "PRESENCE_LIST");
    await mark(name, watcher);
    expect(updates(back, user).at(-1).status).toBe("offline");
    expect(listed(back, user)).toMatchObject([{ status: "offline" }]);
    expect(updates(watcher, user, from)).toEqual([gone(user)]);
  });

  it("takes the status of another session before the stored one", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    const one = await connect(name, user);
    setStatus(one, "dnd");
    await waitForFrame(watcher, isUpdate(user, "dnd"));
    await vi.waitFor(
      async () => expect(await storedStatus(user)).toBe("dnd"),
      SETTLE,
    );
    // As if the write were still on its way.
    await storeStatus(user, "online");
    const two = await connect(name, user);
    expect(listed(two, user)).toMatchObject([{ status: "dnd" }]);
    one.socket.close(1000, "lost");
    two.socket.close(1000, "lost");
    await mark(name, watcher);
    // Both only held for a resume now.
    const three = await connect(name, user);
    expect(listed(three, user)).toMatchObject([{ status: "dnd" }]);
    await mark(name, watcher);
    expect(updates(watcher, user).at(-1).status).toBe("dnd");
  });

  it("announces a resumed session again", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("idle");
    const client = await connect(name, user);
    client.socket.close(1000, "lost");
    await waitForFrame(watcher, isUpdate(user, "offline"));
    const from = watcher.frames.length;
    await resume(name, user, client);
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([
      { user_id: user, status: "idle", platforms: ["web"] },
    ]);
  });

  it("shows the game again after a resume", async () => {
    const { name, watcher, watcherId } = await roomWithWatcher();
    await setActivityInterval(name, 400);
    const user = await person("idle");
    await shareServer(user, watcherId);
    const client = await connect(name, user);
    play(client, "Hades");
    await waitForFrame(watcher, isPlaying(user, "Hades"));
    client.socket.close(1000, "lost");
    await waitForFrame(watcher, isUpdate(user, "offline"));
    const from = watcher.frames.length;
    const back = await resume(name, user, client);
    // Clients send their activity again after a resume.
    play(back, "Hades");
    await waitForFrame(watcher, isPlaying(user, "Hades"), from);
  });

  it("sends nothing for an offline resume", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("offline");
    const client = await connect(name, user);
    client.socket.close(1000, "lost");
    await mark(name, watcher);
    await resume(name, user, client);
    await mark(name, watcher);
    expect(naming(watcher, user)).toEqual([]);
  });

  it("sends nothing for a resumed standby", async () => {
    const name = crypto.randomUUID();
    const watcher = await connect(name, await person("online"), "room");
    const user = await person("online");
    const client = await connect(name, user, "room", { standby: true });
    client.socket.close(1000, "lost");
    await waitUntilHeld(name, client);
    await resume(name, user, client, "room");
    const last = await person("online");
    await connect(name, last, "room");
    await waitForFrame(watcher, isUpdate(last, "online"));
    expect(updates(watcher, user)).toEqual([]);
  });
});

describe("MeetingRoom presence with an unread status", () => {
  it("announces the person once the status is read", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("dnd");
    const failing = new Set([user]);
    await failStatusReads(name, failing);
    await setRetryDelays(name, ...Array(400).fill(25));
    const client = await connect(name, user);
    await mark(name, watcher);
    expect(naming(watcher, user)).toEqual([]);
    expect(listed(client, user)).toEqual([]);
    expect(updates(client, user)).toEqual([]);

    failing.clear();
    await waitForFrame(watcher, isUpdate(user, "dnd"));
    await waitForFrame(client, isUpdate(user, "dnd"));
    await mark(name, watcher);
    expect(updates(watcher, user)).toEqual([
      { user_id: user, status: "dnd", platforms: ["web"] },
    ]);
  });

  it("keeps a status sent before the read succeeds", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("dnd");
    const failing = new Set([user]);
    await failStatusReads(name, failing);
    await setRetryDelays(name, ...Array(400).fill(25));
    const client = await connect(name, user);
    setStatus(client, "idle");
    await waitForFrame(watcher, isUpdate(user, "idle"));
    await vi.waitFor(
      async () => expect(await storedStatus(user)).toBe("idle"),
      SETTLE,
    );
    await storeStatus(user, "dnd");
    failing.clear();
    await sleep(200);
    await mark(name, watcher);
    expect(updates(watcher, user).map((data) => data.status)).toEqual(["idle"]);
  });

  it("reads the status again at the room's regular check", async () => {
    const { name, watcher, watcherId } = await roomWithWatcher();
    await setActivityInterval(name, 20);
    const user = await person("dnd");
    await shareServer(user, watcherId);
    const failing = new Set([user]);
    await failStatusReads(name, failing);
    await setRetryDelays(name);
    const client = await connect(name, user);
    play(client, "Hades");
    await mark(name, watcher);
    expect(naming(watcher, user)).toEqual([]);

    failing.clear();
    await setRetryDelays(name, 5);
    await runInDurableObject(roomOf(name), (instance) => instance.alarm?.());
    await waitForFrame(watcher, isUpdate(user, "dnd"));
    // The game that could not be shown yet comes with it.
    await waitForFrame(watcher, isPlaying(user, "Hades"));
  });

  it("shares a status that was read with the person's other devices", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("dnd");
    const failing = new Set([user]);
    await failStatusReads(name, failing);
    await setRetryDelays(name);
    const one = await connect(name, user);
    failing.clear();
    const two = await connect(name, user);
    await waitForFrame(one, isUpdate(user, "dnd"));
    two.socket.close(1000, "done");
    await mark(name, watcher);
    expect(updates(watcher, user).at(-1)).toEqual({
      user_id: user,
      status: "dnd",
      platforms: ["web"],
    });
    one.socket.close(1000, "done");
    await mark(name, watcher);
    expect(updates(watcher, user).at(-1)).toEqual(gone(user));
  });

  it("shows everyone in a room as online there, with the field", async () => {
    const name = crypto.randomUUID();
    const watcher = await connect(name, await person("online"), "room");
    const [offline, unread, busy] = [
      await person("offline"),
      await person("dnd"),
      await person("dnd"),
    ];
    await failStatusReads(name, new Set([unread]));
    // No late try: its log line would land in a later test.
    await setRetryDelays(name);
    for (const user of [offline, unread, busy]) {
      await connect(name, user, "room");
    }
    const later = await open(name, await person("online"), "room");
    send(later, GatewayOp.Identify, { name: "later" });
    const ready = await waitForFrame(
      later,
      (frame) => frame.op === GatewayOp.Ready,
    );
    for (const [user, status] of [
      [offline, "online"],
      [unread, "online"],
      [busy, "dnd"],
    ]) {
      const joined = await waitForFrame(
        watcher,
        ({ op, d }) =>
          op === GatewayOp.VoiceStateUpdate && d.participant.user_id === user,
      );
      expect(joined.d.participant.status).toBe(status);
      expect(
        ready.d.participants.find((entry: any) => entry.user_id === user)
          .status,
      ).toBe(status);
    }
  });
});

describe("MeetingRoom presence from POST /api/presence", () => {
  it("applies the status to the person's sessions", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    const client = await connect(name, user);
    await mark(name, watcher);
    const from = watcher.frames.length;

    expect(await postStatus(name, user, "offline")).toBe("offline");
    await waitForFrame(client, isUpdate(user, "offline"));
    const during = await connect(name, await person("online"));
    expect(naming(during, user)).toEqual([]);

    expect(await postStatus(name, user, "online")).toBe("online");
    const after = await connect(name, await person("online"));
    expect(listed(after, user)).toMatchObject([{ status: "online" }]);

    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([
      gone(user),
      { user_id: user, status: "online", platforms: ["web"] },
    ]);
  });

  it("keeps the newer op 26 status over a request it overtook", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    const client = await connect(name, user);
    setStatus(client, "dnd");
    setStatus(client, "offline");
    await waitForFrame(client, isUpdate(user, "offline"));
    expect(await postStatus(name, user, "offline")).toBe("offline");
    const from = watcher.frames.length;
    await vi.waitFor(
      async () => expect(await storedStatus(user)).toBe("offline"),
      SETTLE,
    );

    // The route stores the status before it tells the gateway.
    await storeStatus(user, "dnd");
    expect(await postStatus(name, user, "dnd")).toBe("offline");
    await vi.waitFor(
      async () => expect(await storedStatus(user)).toBe("offline"),
      SETTLE,
    );
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([]);

    // One that repeats no earlier frame is a new choice, from another device.
    expect(await postStatus(name, user, "idle")).toBe("idle");
    await waitForFrame(watcher, isUpdate(user, "idle"), from);
  });

  it("takes the same status again as a new choice", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    const client = await connect(name, user);
    for (const status of ["offline", "online"]) {
      const from = client.frames.length;
      setStatus(client, status);
      await waitForFrame(client, isUpdate(user, status), from);
      expect(await postStatus(name, user, status)).toBe(status);
    }
    const from = watcher.frames.length;
    expect(await postStatus(name, user, "offline")).toBe("offline");
    await waitForFrame(client, isUpdate(user, "offline"));
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([gone(user)]);
  });

  it.each([
    ["online", "offline"],
    ["offline", "online"],
  ])("keeps a change from %s to %s made during a resume", async (was, now) => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person(was);
    const client = await connect(name, user);
    client.socket.close(1000, "lost");
    await waitUntilHeld(name, client);
    await whileRoomAwaits(
      name,
      "restoreSessionSubscriptions",
      () => resume(name, user, client),
      () => postStatus(name, user, now),
    );
    await mark(name, watcher);
    const later = await connect(name, await person("online"));
    expect(listed(later, user).map((entry: any) => entry.status)).toEqual(
      now === "online" ? ["online"] : [],
    );
    expect(updates(watcher, user).at(-1).status).toBe(now);
  });

  it.each([
    ["online", "offline"],
    ["offline", "online"],
  ])("keeps a change from %s to %s made during a connect", async (was, now) => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person(was);
    const client = await whileRoomAwaits(
      name,
      "fetchProfile",
      () => connect(name, user),
      () => postStatus(name, user, now),
    );
    await mark(name, watcher);
    expect(listed(client, user)).toMatchObject([{ status: now }]);
    expect(updates(watcher, user).map((data) => data.status)).toEqual(
      now === "online" ? ["online"] : [],
    );
  });
});

/** The user's status writes by the room; `write.before` can fail or hold one. */
async function watchStatusWrites(name: string, user: string) {
  const write = {
    tried: [] as string[],
    before: (_status: string): Promise<void> | void => {},
  };
  await runInDurableObject(roomOf(name), (instance) => {
    const room = instance as unknown as { env: { DB: D1Database } };
    room.env.DB = new Proxy(room.env.DB, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (key !== "prepare")
          return typeof value === "function" ? value.bind(target) : value;
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.startsWith("UPDATE users SET status = ?")) return statement;
          return {
            bind: (...values: string[]) => ({
              run: async () => {
                if (values.includes(user)) {
                  write.tried.push(values[0]);
                  await write.before(values[0]);
                }
                return statement.bind(...values).run();
              },
            }),
          };
        };
      },
    });
  });
  return write;
}

const unavailable = () => {
  throw new Error("unavailable");
};

const waitForStored = (userId: string, status: string) =>
  vi.waitFor(
    async () => expect(await storedStatus(userId)).toBe(status),
    SETTLE,
  );

/** The statuses the room keeps in storage because no write succeeded. */
const keptStatuses = (name: string) =>
  runInDurableObject(roomOf(name), async (_instance, state) => [
    ...(await state.storage.list({ prefix: "unsaved-status:" })).values(),
  ]);

const waitForKept = (name: string, ...statuses: string[]) =>
  vi.waitFor(
    async () => expect(await keptStatuses(name)).toEqual(statuses),
    SETTLE,
  );

/** What POST /api/presence writes before it tells the gateway. */
const storePosted = (userId: string, status: string, text: string) =>
  env.DB.prepare("UPDATE users SET custom_status = ?, status = ? WHERE id = ?")
    .bind(text, status, userId)
    .run();

const storedText = async (userId: string) =>
  (
    await env.DB.prepare("SELECT custom_status FROM users WHERE id = ?")
      .bind(userId)
      .first<{ custom_status: string }>()
  )?.custom_status;

/** Leaves no session of anyone and no recent choice, as after a while. */
const forgetSessions = (name: string) =>
  runInDurableObject(roomOf(name), (instance) => {
    const room = instance as unknown as {
      resumableSessions: Map<string, unknown>;
      chosenStatuses: Map<string, unknown>;
    };
    room.resumableSessions.clear();
    room.chosenStatuses.clear();
  });

describe("MeetingRoom status writes", () => {
  /** A connected person whose stored status is "online". */
  async function setUp(...retryDelays: number[]) {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("online");
    const client = await connect(name, user);
    await setRetryDelays(name, ...retryDelays);
    const write = await watchStatusWrites(name, user);
    return { name, watcher, user, client, write };
  }

  it("retries with the newest choice only", async () => {
    const { user, client, write } = await setUp(...Array(100).fill(25));
    write.before = unavailable;
    setStatus(client, "dnd");
    await vi.waitFor(
      () => expect(write.tried.length).toBeGreaterThan(1),
      SETTLE,
    );
    setStatus(client, "idle");
    await vi.waitFor(() => expect(write.tried).toContain("idle"), SETTLE);
    write.before = () => {};
    await waitForStored(user, "idle");
    await sleep(100);
    expect(write.tried.slice(write.tried.indexOf("idle"))).not.toContain("dnd");
    expect(await storedStatus(user)).toBe("idle");
  });

  it("ends on the last choice when the first write is slow", async () => {
    const { user, client, write } = await setUp();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    write.before = (status) => (status === "dnd" ? held : undefined);
    setStatus(client, "dnd");
    await vi.waitFor(() => expect(write.tried).toEqual(["dnd"]), SETTLE);
    setStatus(client, "offline");
    await waitForFrame(client, isUpdate(user, "offline"));
    await sleep(50);
    release();
    await waitForStored(user, "offline");
    await sleep(100);
    expect(await storedStatus(user)).toBe("offline");
  });

  it("leaves a newer status and text from POST /api/presence", async () => {
    const { name, user, client, write } = await setUp(...Array(100).fill(25));
    write.before = unavailable;
    setStatus(client, "dnd");
    await waitForKept(name, "dnd");
    await storePosted(user, "idle", "hello");
    expect(await postStatus(name, user, "idle")).toBe("idle");
    write.before = () => {};
    await waitForKept(name);
    await sleep(100);
    expect(await storedStatus(user)).toBe("idle");
    expect(await storedText(user)).toBe("hello");
  });

  it("puts a posted status back that a retry has just overwritten", async () => {
    const { name, user, client, write } = await setUp(...Array(100).fill(25));
    write.before = unavailable;
    setStatus(client, "dnd");
    await waitForKept(name, "dnd");
    await storePosted(user, "idle", "hello");
    write.before = () => {};
    await waitForStored(user, "dnd");
    // However long ago the choice was that the retry has written.
    await waitForKept(name);
    await forgetSessions(name);
    expect(await postStatus(name, user, "idle")).toBe("idle");
    await waitForStored(user, "idle");
    expect(await storedText(user)).toBe("hello");
  });

  it("saves the choice of someone who has left", async () => {
    const { name, user, client, write } = await setUp(...Array(100).fill(25));
    write.before = unavailable;
    setStatus(client, "offline");
    await waitForKept(name, "offline");
    client.socket.close(1000, "bye");
    await waitUntilHeld(name, client);
    await forgetSessions(name);
    write.before = () => {};
    await waitForStored(user, "offline");
    await waitForKept(name);
  });

  it("connects with the choice that is not saved yet", async () => {
    const { name, watcher, user, client, write } = await setUp();
    write.before = unavailable;
    setStatus(client, "offline");
    await waitForKept(name, "offline");
    client.socket.close(1000, "bye");
    await waitUntilHeld(name, client);
    await forgetSessions(name);
    await mark(name, watcher);
    const from = watcher.frames.length;

    const back = await connect(name, user);
    expect(listed(back, user)).toMatchObject([{ status: "offline" }]);
    expect(await storedStatus(user)).toBe("online");
    await mark(name, watcher);
    expect(naming(watcher, user, from)).toEqual([]);
  });

  it("keeps an unsaved choice across a restart of the object", async () => {
    const { name, user, client, write } = await setUp();
    write.before = unavailable;
    setStatus(client, "offline");
    await waitForKept(name, "offline");
    await runInDurableObject(roomOf(name), (_instance, state) => {
      state.abort("reset");
    }).catch(() => {});
    expect(await keptStatuses(name)).toEqual(["offline"]);
    expect(await storedStatus(user)).toBe("online");

    // The restarted object has the same `env`.
    write.before = () => {};
    const watcher = await connect(name, await person("online"));
    const back = await connect(name, user);
    expect(listed(back, user)).toMatchObject([{ status: "offline" }]);
    await waitForStored(user, "offline");
    await waitForKept(name);
    await mark(name, watcher);
    expect(naming(watcher, user)).toEqual([]);
  });

  it("replaces an older unsaved choice in storage at once", async () => {
    const { name, client, write } = await setUp();
    write.before = unavailable;
    setStatus(client, "dnd");
    await waitForKept(name, "dnd");
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    write.before = () => held;
    setStatus(client, "offline");
    await waitForKept(name, "offline");
    release();
    await waitForKept(name);
  });

  it("ends a retry when the sign-in service deletes the account", async () => {
    const name = "global-gateway";
    const user = await person("online");
    const client = await connect(name, user);
    await setRetryDelays(name, ...Array(100).fill(25));
    const write = await watchStatusWrites(name, user);
    write.before = unavailable;
    // The earlier "offline" must not make the webhook's look late.
    setStatus(client, "offline");
    setStatus(client, "dnd");
    await waitForKept(name, "dnd");
    expect(
      (await deliverAccountWebhook("user.deleted", { userId: user })).status,
    ).toBe(200);
    write.before = () => {};
    await waitForKept(name);
    await sleep(100);
    expect(await storedStatus(user)).toBe("offline");
  });

  it("stops after a few tries with one log line", async () => {
    const { name, user, client, write } = await setUp(5, 10, 15);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const lines = () =>
        error.mock.calls
          .map((call) => call.map(String).join(" "))
          .filter((line) => line.includes("status"));
      write.before = unavailable;
      setStatus(client, "dnd");
      await vi.waitFor(() => expect(lines()).toHaveLength(1), SETTLE);
      write.before = () => {};
      await sleep(100);
      expect(write.tried).toEqual(["dnd", "dnd", "dnd", "dnd"]);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).not.toContain(user);
      expect(await storedStatus(user)).toBe("online");
    } finally {
      error.mockRestore();
    }

    // The next connect or resume tries again.
    client.socket.close(1000, "lost");
    await waitUntilHeld(name, client);
    await resume(name, user, client);
    await waitForStored(user, "dnd");
    await waitForKept(name);
    expect(write.tried).toHaveLength(5);
  });

  it("leaves the row of a deleted account", async () => {
    const { name, user, client, write } = await setUp(...Array(100).fill(25));
    write.before = unavailable;
    setStatus(client, "dnd");
    await waitForKept(name, "dnd");
    await env.DB.prepare(
      "UPDATE users SET username = ?, status = 'offline' WHERE id = ?",
    )
      .bind(`deleted_user_${crypto.randomUUID().slice(0, 8)}`, user)
      .run();
    write.before = () => {};
    await waitForKept(name);
    setStatus(client, "idle");
    await vi.waitFor(() => expect(write.tried).toContain("idle"), SETTLE);
    await sleep(50);
    expect(await storedStatus(user)).toBe("offline");

    // A name that only looks like one is an account like any other.
    await env.DB.prepare("UPDATE users SET username = ? WHERE id = ?")
      .bind("deleted_user_gardener", user)
      .run();
    setStatus(client, "dnd");
    await waitForStored(user, "dnd");
  });
});

/** What POST /api/presence sends each of the user's servers. */
const sendText = (
  name: string,
  serverId: string,
  userId: string,
  status: string,
  text: string,
) =>
  roomOf(name).fetch("https://internal/broadcast", {
    method: "POST",
    body: JSON.stringify({
      server_id: serverId,
      event: "PRESENCE_UPDATE",
      data: { user_id: userId, status, custom_status: text },
    }),
  });

const hasText = (userId: string, text: string) => (frame: Frame) =>
  frame.d?.event === "PRESENCE_UPDATE" &&
  frame.d.data.user_id === userId &&
  frame.d.data.custom_status === text;

const texts = (client: Client, userId: string, from = 0) =>
  updates(client, userId, from)
    .filter((data) => "custom_status" in data)
    .map((data) => [data.status, data.custom_status]);

/** Two devices of one person and someone else, all in the same servers. */
async function sharedServers(status = "online", count = 1) {
  const { name, watcher, watcherId } = await roomWithWatcher();
  const user = await person(status);
  const servers: string[] = [];
  for (let i = 0; i < count; i++) {
    servers.push(await shareServer(watcherId, user));
  }
  const first = await connect(name, user);
  const second = await connect(name, user);
  for (const client of [watcher, first, second]) {
    for (const server_id of servers) {
      send(client, GatewayOp.ServerSubscribe, { server_id });
    }
  }
  await vi.waitFor(async () => {
    const counts = await runInDurableObject(roomOf(name), (instance) => {
      const { serverSubscriptions } = instance as unknown as {
        serverSubscriptions: Map<string, Set<WebSocket>>;
      };
      return servers.map((id) => serverSubscriptions.get(id)?.size);
    });
    expect(counts).toEqual(servers.map(() => 3));
  }, SETTLE);
  return { name, watcher, watcherId, user, servers, first, second };
}

describe("MeetingRoom custom status events", () => {
  it("reach everyone in the server while the person is present", async () => {
    const { name, watcher, user, servers, first } = await sharedServers();
    await sendText(name, servers[0], user, "online", "hello");
    for (const client of [watcher, first]) {
      await waitForFrame(client, hasText(user, "hello"));
      expect(texts(client, user)).toEqual([["online", "hello"]]);
    }
  });

  it("reach only the person's own devices while offline", async () => {
    const { name, watcher, user, servers, first, second } =
      await sharedServers("offline");
    await sendText(name, servers[0], user, "offline", "hello");
    await waitForFrame(first, hasText(user, "hello"));
    await waitForFrame(second, hasText(user, "hello"));
    await mark(name, watcher);
    expect(updates(watcher, user)).toEqual([]);
  });

  it("follow one plain offline with nothing", async () => {
    const { name, watcher, user, servers, first } = await sharedServers();
    const from = watcher.frames.length;
    await postStatus(name, user, "offline");
    await sendText(name, servers[0], user, "offline", "hello");
    await waitForFrame(first, hasText(user, "hello"));
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([gone(user)]);
  });

  it("carry the status that holds when they are sent", async () => {
    const { name, watcher, user, servers, first } = await sharedServers();
    setStatus(first, "dnd");
    await waitForFrame(first, isUpdate(user, "dnd"));
    await sendText(name, servers[0], user, "online", "late");
    for (const client of [watcher, first]) {
      await waitForFrame(client, hasText(user, "late"));
      expect(texts(client, user)).toEqual([["dnd", "late"]]);
    }
  });

  it("stop when the person leaves during the membership read", async () => {
    const { name, watcher, user, servers, first, second } =
      await sharedServers();
    const from = watcher.frames.length;
    let reached = false;
    let released = false;
    await runInDurableObject(roomOf(name), (instance) => {
      const room = instance as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const read = room.resolveServerMembership;
      room.resolveServerMembership = async function (...args) {
        const members = await read.apply(this, args);
        reached = true;
        while (!released) await sleep(5);
        return members;
      };
    });
    const sent = sendText(name, servers[0], user, "online", "late");
    await vi.waitFor(() => expect(reached).toBe(true), SETTLE);
    setStatus(first, "offline");
    await waitForFrame(first, isUpdate(user, "offline"));
    released = true;
    await sent;
    await waitForFrame(second, hasText(user, "late"));
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([gone(user)]);
    expect(texts(second, user)).toEqual([["offline", "late"]]);
  });

  it("bring a text written while offline once the person is back", async () => {
    const { name, watcher, user, servers, first } =
      await sharedServers("offline");
    await sendText(name, servers[0], user, "offline", "new");
    const from = watcher.frames.length;
    setStatus(first, "online");
    await waitForFrame(watcher, isUpdate(user, "online"), from);
    await postStatus(name, user, "online");
    await sendText(name, servers[0], user, "online", "new");
    await waitForFrame(watcher, hasText(user, "new"), from);
    expect(texts(watcher, user)).toEqual([["online", "new"]]);
  });

  it("wait for no one who was away while the person is offline", async () => {
    const { name, watcher, watcherId, user, servers, first } =
      await sharedServers();
    watcher.socket.close(1000, "lost");
    await waitUntilHeld(name, watcher);
    await sendText(name, servers[0], user, "online", "before");
    setStatus(first, "offline");
    await waitForFrame(first, isUpdate(user, "offline"));
    await sendText(name, servers[0], user, "offline", "after");
    await waitForFrame(first, hasText(user, "after"));
    const back = await resume(name, watcherId, watcher);
    await mark(name, back);
    expect(texts(back, user)).toEqual([["online", "before"]]);
    expect(updates(back, user).at(-1)).toEqual(gone(user));
  });

  it("reach own devices through every shared server", async () => {
    const { name, user, servers, first, second } = await sharedServers(
      "offline",
      2,
    );
    for (const server of servers) {
      await sendText(name, server, user, "offline", "hello");
    }
    for (const client of [first, second]) {
      await vi.waitFor(
        () =>
          expect(texts(client, user)).toEqual([
            ["offline", "hello"],
            ["offline", "hello"],
          ]),
        SETTLE,
      );
    }
  });

  it("announce nobody who has no open session", async () => {
    const { name, watcher, watcherId } = await roomWithWatcher();
    const user = await person("online");
    const server = await shareServer(watcherId, user);
    send(watcher, GatewayOp.ServerSubscribe, { server_id: server });
    await mark(name, watcher);
    await postStatus(name, user, "online");
    await sendText(name, server, user, "online", "hello");
    await mark(name, watcher);
    expect(naming(watcher, user)).toEqual([]);
  });
});

describe("MeetingRoom events while a resume finishes", () => {
  const CHANNEL = "voice-while-resuming";
  type Wait = "activity lookup" | "voice channel check";
  interface Internals {
    gameActivity: { prefetchAudience: (id?: string) => Promise<void> };
    canUserAccessVoiceChannel: (
      channelId: string,
      userId: string,
    ) => Promise<boolean>;
    handleResume: (...args: unknown[]) => Promise<void>;
    voiceChannelMembers: Map<string, Map<string, unknown>>;
    sessions: Map<WebSocket, { id: string }>;
  }

  async function inVoice(name: string, channelId: string, ...ids: string[]) {
    await runInDurableObject(roomOf(name), (instance) => {
      (instance as unknown as Internals).voiceChannelMembers.set(
        channelId,
        new Map(ids.map((id) => [id, { user_id: id, name: id }])),
      );
    });
  }

  /** The next `wait` stands still until `release`; the ones after it do not. */
  async function holdNext(name: string, wait: Wait) {
    let reached = false;
    let finished = false;
    let outcome: "ok" | "error" | undefined;
    const held = async () => {
      reached = true;
      while (!outcome) await sleep(5);
      if (outcome === "error") throw new Error("lookup failed");
    };
    await runInDurableObject(roomOf(name), (instance) => {
      const room = instance as unknown as Internals;
      const resumeSession = room.handleResume;
      room.handleResume = async (...args) => {
        room.handleResume = resumeSession;
        await resumeSession.apply(room, args);
        finished = true;
      };
      const allow = async () => true;
      room.canUserAccessVoiceChannel = allow;
      if (wait === "voice channel check") {
        room.canUserAccessVoiceChannel = async () => {
          room.canUserAccessVoiceChannel = allow;
          await held();
          return true;
        };
        return;
      }
      const activity = room.gameActivity;
      const original = activity.prefetchAudience;
      activity.prefetchAudience = async (id) => {
        activity.prefetchAudience = original;
        await held();
        return original.call(activity, id);
      };
    });
    return {
      reached: () => vi.waitFor(() => expect(reached).toBe(true), SETTLE),
      /** Resolves once the resume that waited has run to its end. */
      release: (how: "ok" | "error" = "ok") => {
        outcome = how;
        return vi.waitFor(() => expect(finished).toBe(true), SETTLE);
      },
    };
  }

  const say = (name: string, id: string) =>
    roomOf(name).fetch("https://internal/broadcast", {
      method: "POST",
      body: JSON.stringify({
        broadcast_all: true,
        event: "MESSAGE_CREATE",
        data: { id },
      }),
    });

  const isMessage = (id: string) => (frame: Frame) =>
    frame.d?.event === "MESSAGE_CREATE" && frame.d.data.id === id;
  const isVoiceSnapshot = (frame: Frame) =>
    frame.d?.event === "VOICE_CHANNEL_STATES";
  const messages = (client: Client) =>
    client.frames
      .filter(({ d }) => d?.event === "MESSAGE_CREATE")
      .map(({ d }) => d.data.id);

  /** Someone whose resume has said Resumed and now stands in `wait`. */
  async function resuming(wait: Wait) {
    const { name, watcher, watcherId } = await roomWithWatcher();
    const user = await person("idle");
    await inVoice(name, CHANNEL, watcherId);
    const client = await connect(name, user);
    client.socket.close(1000, "lost");
    await waitUntilHeld(name, client);
    await mark(name, watcher);
    const from = watcher.frames.length;
    const hold = await holdNext(name, wait);
    const back = await resume(name, user, client);
    await hold.reached();
    return { name, watcher, watcherId, user, from, hold, back };
  }

  const holders = (name: string, client: Client) =>
    runInDurableObject(
      roomOf(name),
      (instance) =>
        [...(instance as unknown as Internals).sessions.values()].filter(
          ({ id }) => id === client.sessionId,
        ).length,
    );

  const waits: Wait[] = ["activity lookup", "voice channel check"];

  it.each(waits)(
    "delivers what happens during the %s once, in order",
    async (wait) => {
      const { name, hold, back } = await resuming(wait);
      await say(name, "one");
      const other = await person("online");
      await connect(name, other);
      await say(name, "two");
      await hold.release();
      await waitForFrame(back, isVoiceSnapshot);
      await say(name, "after");
      await waitForFrame(back, isMessage("after"));

      const resumed = back.frames.findIndex(
        (frame) => frame.op === GatewayOp.Resumed,
      );
      const heard = back.frames
        .slice(resumed)
        .filter(({ d }) => typeof d?.seq === "number")
        .filter(
          (frame) =>
            frame.d.event === "MESSAGE_CREATE" ||
            isUpdate(other, "online")(frame),
        );
      expect(heard.map(({ d }) => d.data.id ?? d.data.user_id)).toEqual([
        "one",
        other,
        "two",
        "after",
      ]);
      const seqs = heard.map(({ d }) => d.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(messages(back)).toEqual(["one", "two", "after"]);
    },
  );

  it("never uses a number twice when events come during the checks", async () => {
    const { name, watcher } = await roomWithWatcher();
    const user = await person("idle");
    const client = await connect(name, user);
    client.socket.close(1000, "lost");
    await waitUntilHeld(name, client);
    await mark(name, watcher);
    const back = await whileRoomAwaits(
      name,
      "restoreSessionSubscriptions",
      () => resume(name, user, client),
      () => say(name, "early"),
    );
    await say(name, "late");
    await waitForFrame(back, isMessage("late"));
    const seqs = back.frames
      .filter(({ d }) => typeof d?.seq === "number")
      .map(({ d }) => d.seq);
    expect(new Set(seqs).size).toBe(seqs.length);

    // Lost on the way: the client only has the early one, and asks for more.
    const early = back.frames.find(isMessage("early"));
    back.socket.close(1000, "lost again");
    back.sessionId = client.sessionId;
    await waitUntilHeld(name, back);
    const again = await resume(name, user, back, "global", early?.d.seq);
    expect(messages(again)).toEqual(["late"]);
  });

  it.each(waits)(
    "ends the session when the %s fails and nobody took it over",
    async (wait) => {
      const { name, hold, back } = await resuming(wait);
      await hold.release("error");
      await waitForFrame(back, (frame) => frame.op === GatewayOp.Error);
      expect(await holders(name, back)).toBe(0);
    },
  );

  it("ends on the newest activity when one changes during the lookup", async () => {
    const { name, watcher, watcherId, user, hold, back } =
      await resuming("activity lookup");
    await setActivityInterval(name, 0);
    await shareServer(user, watcherId);
    play(watcher, "Hades");
    await waitForFrame(watcher, isPlaying(watcherId, "Hades"));
    play(watcher, "Celeste");
    await waitForFrame(watcher, isPlaying(watcherId, "Celeste"));
    await hold.release();
    await waitForFrame(back, isVoiceSnapshot);
    expect(listed(back, watcherId)).toMatchObject([
      { game_activity: { name: "Celeste" } },
    ]);
    const list = back.frames.findLastIndex(
      ({ d }) => d?.event === "PRESENCE_LIST",
    );
    expect(updates(back, watcherId, list)).toEqual([]);
  });

  it("sends the voice members as they are after the check", async () => {
    const { name, watcherId, user, hold, back } = await resuming(
      "voice channel check",
    );
    await inVoice(name, CHANNEL, watcherId, user);
    await inVoice(name, "voice-opened-meanwhile", user);
    await hold.release();
    const { d } = await waitForFrame(back, isVoiceSnapshot);
    expect(
      Object.fromEntries(
        Object.entries<{ user_id: string }[]>(d.data.voice_states).map(
          ([id, members]) => [id, members.map((member) => member.user_id)],
        ),
      ),
    ).toEqual({
      [CHANNEL]: [watcherId, user],
      "voice-opened-meanwhile": [user],
    });
  });

  it.each(
    waits.flatMap((wait) => [[wait, "ok"] as const, [wait, "error"] as const]),
  )("keeps a close during the %s a close (%s)", async (wait, outcome) => {
    const { name, watcher, user, from, hold, back } = await resuming(wait);
    back.socket.close(1000, "lost again");
    await waitUntilHeld(name, back);
    await say(name, "while away");
    await hold.release(outcome);
    await mark(name, watcher);
    expect(updates(watcher, user, from)).toEqual([
      { user_id: user, status: "idle", platforms: ["web"] },
      gone(user),
    ]);
    expect(await holders(name, back)).toBe(0);

    const again = await resume(name, user, back);
    expect(messages(again)).toEqual(["while away"]);
    await mark(name, watcher);
    expect(updates(watcher, user, from).at(-1)).toMatchObject({
      status: "idle",
    });
  });

  it.each(
    waits.flatMap((wait) => [[wait, "ok"] as const, [wait, "error"] as const]),
  )(
    "leaves a session taken over during the %s alone (%s)",
    async (wait, outcome) => {
      const { name, watcher, user, from, hold, back } = await resuming(wait);
      const next = await resume(name, user, back);
      await waitForFrame(next, isVoiceSnapshot);
      await say(name, "taken over");
      await hold.release(outcome);
      await mark(name, watcher);
      expect(await holders(name, next)).toBe(1);
      expect(messages(next)).toEqual(["taken over"]);
      // Online once, by the first resume; the second changes nothing.
      expect(updates(watcher, user, from)).toEqual([
        { user_id: user, status: "idle", platforms: ["web"] },
      ]);

      // Its replay buffer is still there as well.
      next.socket.close(1000, "lost again");
      await waitUntilHeld(name, next);
      const last = await resume(name, user, next);
      expect(messages(last)).toEqual(["taken over"]);
    },
  );
});

describe("MeetingRoom sessions that change during a lookup", () => {
  interface Stored {
    id: string;
    name: string;
    self_mute: boolean;
    voice_channel_id?: string | null;
    subscribed_channels: string[];
    subscribed_servers: string[];
    avatar_url?: string | null;
  }
  interface Internals {
    env: { DB: D1Database };
    sessions: Map<WebSocket, Stored>;
    channelSubscriptions: Map<string, Set<WebSocket>>;
    serverSubscriptions: Map<string, Set<WebSocket>>;
    resumableSessions: Map<string, { user_id: string }>;
    replayBuffers: Map<string, { seq: number }[]>;
    handleChannelSubscribe: (...args: unknown[]) => Promise<void>;
    handleServerSubscribe: (...args: unknown[]) => Promise<void>;
    gameActivity: { loadShare: (userId: string) => Promise<boolean> };
    canUserAccessVoiceChannel: (
      channelId: string,
      userId: string,
    ) => Promise<boolean>;
    resolveServerMembership: (
      serverId: string,
      userIds: string[],
    ) => Promise<Set<string>>;
    broadcastVoiceChannelState: (channelId: string) => Promise<void>;
    fetchProfile: (userId: string) => Promise<{ name: string } | null>;
  }
  type Held =
    | "channel"
    | "server"
    | "voice channel"
    | "subscribe"
    | "server subscribe"
    | "call"
    | "answer";
  /** The query each lookup makes that `holdLookup` stops at. */
  const QUERY: Partial<Record<Held, RegExp>> = {
    channel: /^SELECT id, .* FROM channels WHERE id = \?/,
    "server subscribe": /^SELECT 1 FROM server_members WHERE server_id = \?/,
    call: /^SELECT user_id FROM dm_recipients WHERE channel_id = \?/,
    answer: /^SELECT user_id FROM relationships\s+WHERE type = 1/,
  };

  beforeAll(async () => {
    for (const sql of [
      "CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, server_id TEXT, channel_type TEXT)",
      "CREATE TABLE IF NOT EXISTS roles (id TEXT PRIMARY KEY, permissions INTEGER NOT NULL, position INTEGER NOT NULL, is_default INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS member_roles (server_id TEXT NOT NULL, user_id TEXT NOT NULL, role_id TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS channel_permission_overrides (channel_id TEXT NOT NULL, target_id TEXT NOT NULL, target_type TEXT NOT NULL, allow INTEGER NOT NULL, deny INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, author_id TEXT NOT NULL)",
      "ALTER TABLE users ADD COLUMN display_name TEXT",
      "ALTER TABLE users ADD COLUMN dm_permission TEXT",
    ]) {
      await env.DB.prepare(sql).run();
    }
  });

  async function dm(...userIds: string[]) {
    const id = `dm-${crypto.randomUUID()}`;
    await env.DB.prepare(
      "INSERT INTO channels (id, server_id, channel_type) VALUES (?, NULL, 'dm')",
    )
      .bind(id)
      .run();
    for (const userId of userIds) {
      await env.DB.prepare(
        "INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?)",
      )
        .bind(id, userId)
        .run();
    }
    return id;
  }

  const inRoom = <T>(name: string, run: (room: Internals) => T) =>
    runInDurableObject(roomOf(name), (instance) =>
      run(instance as unknown as Internals),
    );

  const stored = (name: string, client: Client) =>
    inRoom(name, (room) => {
      const session = [...room.sessions.values()].find(
        ({ id }) => id === client.sessionId,
      );
      return session && structuredClone(session);
    });

  /** The next lookup of this kind that asks for `userId` stands still. */
  async function holdLookup(name: string, held: Held, userId: string) {
    let reached = false;
    let released = false;
    const stand = async () => {
      reached = true;
      while (!released) await sleep(5);
    };
    await inRoom(name, (room) => {
      if (held === "voice channel") {
        room.canUserAccessVoiceChannel = async (_channelId, id) => {
          if (id === userId && !reached) await stand();
          return true;
        };
        return;
      }
      if (held === "server") {
        const original = room.resolveServerMembership;
        room.resolveServerMembership = async (serverId, ids) => {
          if (!reached) await stand();
          return original.call(room, serverId, ids);
        };
        return;
      }
      room.env.DB = new Proxy(room.env.DB, {
        get(target, key) {
          if (key === "batch" && held === "subscribe") {
            return async (statements: D1PreparedStatement[]) => {
              if (!reached) await stand();
              return target.batch(statements);
            };
          }
          const query = QUERY[held];
          if (key === "prepare" && query) {
            return (sql: string) => {
              const statement = target.prepare(sql);
              if (reached || !query.test(sql)) return statement;
              return {
                bind: (...values: unknown[]) => ({
                  first: async () => {
                    await stand();
                    return statement.bind(...values).first();
                  },
                  all: async () => {
                    await stand();
                    return statement.bind(...values).all();
                  },
                }),
              };
            };
          }
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    return {
      reached: () => vi.waitFor(() => expect(reached).toBe(true), SETTLE),
      release: () => {
        released = true;
      },
    };
  }

  const post = (name: string, target: Record<string, unknown>, data: object) =>
    roomOf(name).fetch("https://internal/broadcast", {
      method: "POST",
      body: JSON.stringify({ ...target, event: "MESSAGE_CREATE", data }),
    });
  const isMessage = (id: string) => (frame: Frame) =>
    frame.d?.event === "MESSAGE_CREATE" && frame.d.data.id === id;
  const isVoiceUpdate = (frame: Frame) =>
    frame.d?.event === "VOICE_CHANNEL_STATE_UPDATE";
  const messages = (client: Client) =>
    client.frames
      .filter(({ d }) => d?.event === "MESSAGE_CREATE")
      .map(({ d }) => d.data.id);
  const seqs = (client: Client) =>
    client.frames
      .filter(({ d }) => typeof d?.seq === "number")
      .map(({ d }) => d.seq);

  /** An event for everyone; `client` has it when this resolves. */
  async function everyone(name: string, client: Client, id: string) {
    await post(name, { broadcast_all: true }, { id });
    await waitForFrame(client, isMessage(id));
  }

  /** Watches the next subscribe handler of this kind; wait for it to return. */
  async function watchHandler(name: string, held: Held) {
    if (held !== "subscribe" && held !== "server subscribe")
      return () => Promise.resolve();
    let done = false;
    await inRoom(name, (room) => {
      const key =
        held === "subscribe"
          ? "handleChannelSubscribe"
          : "handleServerSubscribe";
      const original = room[key];
      room[key] = async (...args) => {
        room[key] = original;
        await original.apply(room, args);
        done = true;
      };
    });
    return () => vi.waitFor(() => expect(done).toBe(true), SETTLE);
  }

  /** Someone in a DM and a server whose `held` lookup has begun. */
  async function during(held: Held) {
    const name = crypto.randomUUID();
    const user = await person("online");
    const channel_id = await dm(user);
    const left = await dm(user);
    const server_id = await shareServer(user);
    const client = await connect(name, user);
    for (const id of [channel_id, left]) {
      send(client, GatewayOp.ChannelSubscribe, { channel_id: id });
    }
    send(client, GatewayOp.ServerSubscribe, { server_id });
    await vi.waitFor(async () => {
      const session = await stored(name, client);
      expect(session?.subscribed_channels).toHaveLength(2);
      expect(session?.subscribed_servers).toEqual([server_id]);
    }, SETTLE);

    const joined = await dm(user);
    const more = await shareServer(user);
    const friend = await person("online");
    const callDm = await dm(user, friend);
    let callId = "";
    if (held === "call" || held === "answer") {
      const other = await connect(name, friend);
      if (held === "answer") {
        send(other, GatewayOp.CallInitiate, {
          target_user_id: user,
          channel_id: callDm,
        });
        const ring = await waitForFrame(
          client,
          (frame) => frame.d?.event === "CALL_RING",
        );
        callId = ring.d.data.call_id;
      }
    }
    const hold = await holdLookup(name, held, user);
    const returned = await watchHandler(name, held);
    let work: Promise<unknown> | undefined;
    if (held === "channel")
      work = post(name, { channel_id }, { id: "held", channel_id });
    else if (held === "server")
      work = post(name, { server_id }, { id: "held" });
    else if (held === "voice channel")
      work = inRoom(name, (room) => room.broadcastVoiceChannelState("voice"));
    else {
      if (held === "subscribe")
        send(client, GatewayOp.ChannelSubscribe, { channel_id: joined });
      else if (held === "server subscribe")
        send(client, GatewayOp.ServerSubscribe, { server_id: more });
      else if (held === "call")
        send(client, GatewayOp.CallInitiate, {
          target_user_id: friend,
          channel_id: callDm,
        });
      else send(client, GatewayOp.CallAccept, { call_id: callId });
    }
    await hold.reached();
    return {
      name,
      user,
      client,
      channel_id,
      left,
      joined,
      server_id,
      /** Lets the lookup answer and waits until its handler has returned. */
      release: async () => {
        hold.release();
        await work;
        await returned();
      },
      /** Lets the lookup answer and waits until its work is done. */
      finish: async () => {
        hold.release();
        await work;
        if (held === "subscribe") {
          await vi.waitFor(async () => {
            const session = await stored(name, client);
            expect(session?.subscribed_channels).toContain(joined);
          }, SETTLE);
        } else if (held === "server subscribe") {
          await vi.waitFor(async () => {
            const session = await stored(name, client);
            expect(session?.subscribed_servers).toContain(more);
          }, SETTLE);
        } else if (held === "call" || held === "answer") {
          await vi.waitFor(async () => {
            const session = await stored(name, client);
            expect(session?.voice_channel_id).toBe(callDm);
          }, SETTLE);
        } else if (held === "voice channel") {
          await waitForFrame(client, isVoiceUpdate);
        }
      },
    };
  }

  const all: Held[] = [
    "channel",
    "server",
    "voice channel",
    "subscribe",
    "server subscribe",
    "call",
    "answer",
  ];
  const broadcasts: Held[] = ["channel", "server"];

  it.each(all)("never uses a number twice (%s)", async (held) => {
    const { name, client, finish } = await during(held);
    await everyone(name, client, "one");
    await everyone(name, client, "two");
    await finish();
    await everyone(name, client, "three");
    const numbers = seqs(client);
    expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b));
    if (broadcasts.includes(held))
      expect(messages(client)).toEqual(["one", "two", "held", "three"]);
  });

  it("never uses a number twice after another connection took over", async () => {
    const { name, user, client, release } = await during("voice channel");
    const back = await resume(name, user, client);
    await everyone(name, back, "one");
    await release();
    await everyone(name, back, "two");
    const kept = await inRoom(name, (room) =>
      (room.replayBuffers.get(client.sessionId) ?? []).map(({ seq }) => seq),
    );
    expect(kept.length).toBeGreaterThan(1);
    expect(new Set(kept).size).toBe(kept.length);
  });

  it.each(all)("keeps an unmute (%s)", async (held) => {
    const { name, client, finish } = await during(held);
    await everyone(name, client, "one");
    send(client, GatewayOp.VoiceStateUpdate, { self_mute: false });
    await vi.waitFor(async () => {
      expect((await stored(name, client))?.self_mute).toBe(false);
    }, SETTLE);
    await finish();
    expect((await stored(name, client))?.self_mute).toBe(false);
  });

  it.each(broadcasts)(
    "keeps a channel joined after leaving one (%s)",
    async (held) => {
      const { name, client, left, joined, finish } = await during(held);
      await everyone(name, client, "one");
      send(client, GatewayOp.ChannelUnsubscribe, { channel_id: left });
      send(client, GatewayOp.ChannelSubscribe, { channel_id: joined });
      const has = async () =>
        expect((await stored(name, client))?.subscribed_channels).toContain(
          joined,
        );
      await vi.waitFor(has, SETTLE);
      await finish();
      await has();
    },
  );

  it.each(all)("keeps a channel left (%s)", async (held) => {
    const { name, client, left, finish } = await during(held);
    await everyone(name, client, "one");
    send(client, GatewayOp.ChannelUnsubscribe, { channel_id: left });
    const hasNot = async () =>
      expect((await stored(name, client))?.subscribed_channels).not.toContain(
        left,
      );
    await vi.waitFor(hasNot, SETTLE);
    await finish();
    await hasNot();
  });

  it.each(broadcasts)(
    "reaches a connection that came back meanwhile (%s)",
    async (held) => {
      const { name, user, client, finish } = await during(held);
      client.socket.close(1000, "lost");
      await waitUntilHeld(name, client);
      const back = await resume(name, user, client);
      await finish();
      await everyone(name, back, "after");
      expect(messages(back)).toEqual(["held", "after"]);
    },
  );

  it.each(broadcasts)(
    "reaches a connection that took over meanwhile (%s)",
    async (held) => {
      const { name, user, client, channel_id, server_id, finish } =
        await during(held);
      const back = await resume(name, user, client);
      await finish();
      // Still subscribed: the next one arrives as well.
      if (held === "channel")
        await post(name, { channel_id }, { id: "next", channel_id });
      else await post(name, { server_id }, { id: "next" });
      await everyone(name, back, "after");
      expect(messages(back)).toEqual(["held", "next", "after"]);
    },
  );

  it.each(broadcasts)(
    "keeps the subscription of a connection that moved before a no (%s)",
    async (held) => {
      const { name, user, client, channel_id, server_id, finish } =
        await during(held);
      const back = await resume(name, user, client);
      const [table, column, id] =
        held === "channel"
          ? ["dm_recipients", "channel_id", channel_id]
          : ["server_members", "server_id", server_id];
      await env.DB.prepare(
        `DELETE FROM ${table} WHERE ${column} = ? AND user_id = ?`,
      )
        .bind(id, user)
        .run();
      await finish();
      await everyone(name, back, "after");
      expect(messages(back)).toEqual(["after"]);
      const session = await stored(name, back);
      expect(
        held === "channel"
          ? session?.subscribed_channels
          : session?.subscribed_servers,
      ).toContain(id);
    },
  );

  it("shortens only what the socket stores, never the live session", async () => {
    const name = crypto.randomUUID();
    const client = await connect(name, await person("online"));
    const channels = Array.from({ length: 40 }, (_, i) => `channel-${i}`);
    const avatar_url = "x".repeat(17_000);
    await inRoom(name, (room) => {
      for (const session of room.sessions.values()) {
        session.subscribed_channels = [...channels];
        session.avatar_url = avatar_url;
      }
    });
    send(client, GatewayOp.VoiceStateUpdate, { self_mute: false });
    await vi.waitFor(async () => {
      expect((await stored(name, client))?.self_mute).toBe(false);
    }, SETTLE);
    const session = await stored(name, client);
    expect(session?.subscribed_channels).toEqual(channels);
    expect(session?.avatar_url).toBe(avatar_url);
    const attachment = await inRoom(
      name,
      (room) => [...room.sessions.keys()][0].deserializeAttachment() as Stored,
    );
    expect(attachment.subscribed_channels).toEqual(channels.slice(-32));
    expect(attachment.avatar_url).toBeNull();
  });

  it.each(broadcasts)("never reaches another person (%s)", async (held) => {
    const { name, client, finish } = await during(held);
    client.socket.close(1000, "lost");
    await waitUntilHeld(name, client);
    await inRoom(name, (room) => {
      const session = room.resumableSessions.get(client.sessionId);
      if (session) session.user_id = "someone else";
    });
    await finish();
    const kept = await inRoom(name, (room) =>
      JSON.stringify(room.replayBuffers.get(client.sessionId) ?? []),
    );
    expect(kept).not.toContain('"held"');
  });

  it.each(broadcasts)(
    "reaches a held session that came back meanwhile (%s)",
    async (held) => {
      const first = await during("voice channel");
      await first.finish();
      const { name, user, client, channel_id, server_id } = first;
      client.socket.close(1000, "lost");
      await waitUntilHeld(name, client);
      const hold = await holdLookup(name, held, user);
      const work =
        held === "channel"
          ? post(name, { channel_id }, { id: "held", channel_id })
          : post(name, { server_id }, { id: "held" });
      await hold.reached();
      const back = await resume(name, user, client);
      hold.release();
      await work;
      await everyone(name, back, "after");
      expect(messages(back)).toEqual(["held", "after"]);
    },
  );

  it.each(broadcasts)(
    "is there for a connection that comes back later (%s)",
    async (held) => {
      const { name, user, client, finish } = await during(held);
      await everyone(name, client, "one");
      client.socket.close(1000, "lost");
      await waitUntilHeld(name, client);
      await post(name, { broadcast_all: true }, { id: "away" });
      await finish();
      const back = await resume(
        name,
        user,
        client,
        "global",
        client.frames.find(isMessage("one"))?.d.seq,
      );
      await everyone(name, back, "after");
      expect(messages(back)).toEqual(["away", "held", "after"]);
      const numbers = seqs(back);
      expect(new Set(numbers).size).toBe(numbers.length);
    },
  );

  it.each(["subscribe", "server subscribe"] as const)(
    "leaves no subscription on a connection that is gone (%s)",
    async (held) => {
      const { name, user, client, joined, server_id, release } =
        await during(held);
      client.socket.close(1000, "lost");
      await waitUntilHeld(name, client);
      await release();
      const subscribed = await inRoom(name, (room) =>
        [
          ...room.channelSubscriptions.values(),
          ...room.serverSubscriptions.values(),
        ].reduce((sum, sockets) => sum + sockets.size, 0),
      );
      expect(subscribed).toBe(0);
      const back = await resume(name, user, client);
      const session = await stored(name, back);
      expect(session?.subscribed_channels).not.toContain(joined);
      expect(session?.subscribed_servers).toEqual([server_id]);
    },
  );

  it("shows an activity although an event came during its lookup", async () => {
    const { name, watcher, watcherId } = await roomWithWatcher();
    const user = await person("online");
    await shareServer(user, watcherId);
    const client = await connect(name, user);
    await setActivityInterval(name, 20);
    let asked = false;
    let released = false;
    await inRoom(name, (room) => {
      room.gameActivity.loadShare = async () => {
        asked = true;
        while (!released) await sleep(5);
        return true;
      };
    });
    play(client, "Hades");
    await vi.waitFor(() => expect(asked).toBe(true), SETTLE);
    await everyone(name, client, "one");
    released = true;
    await waitForFrame(watcher, isPlaying(user, "Hades"));
  });

  it("takes a new name although an event came during its lookup", async () => {
    const name = crypto.randomUUID();
    const user = await person("online");
    const client = await connect(name, user);
    let asked = false;
    let released = false;
    await inRoom(name, (room) => {
      room.fetchProfile = async () => {
        asked = true;
        while (!released) await sleep(5);
        return { name: "New name" };
      };
    });
    send(client, GatewayOp.ProfileRefresh, {});
    await vi.waitFor(() => expect(asked).toBe(true), SETTLE);
    await everyone(name, client, "one");
    released = true;
    await vi.waitFor(async () => {
      expect((await stored(name, client))?.name).toBe("New name");
    }, SETTLE);
  });
});

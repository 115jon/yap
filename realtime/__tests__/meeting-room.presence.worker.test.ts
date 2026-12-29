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
): Promise<Client> {
  const back = await open(name, userId, place);
  send(back, GatewayOp.Resume, { session_id: client.sessionId, seq_ack: 0 });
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
    "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, status TEXT, updated_at TEXT, share_activity INTEGER NOT NULL DEFAULT 1)",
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

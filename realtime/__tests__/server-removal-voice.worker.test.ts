import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import schema from "../../d1_schema.sql?raw";
import { DEFAULT_KOVA_AUTH_URL } from "../../src/lib/site-defaults";
import { PERMISSIONS } from "../../src/lib/permissions";
import { setTestRequestHeaders } from "../test-shims/react-start-server";
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import type { IceServer } from "../meeting-room/turn-credentials";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";
import { issuePartyTracksSessionCapability } from "../partytracks-proxy";

// Losing a server (kick, ban, leave, deletion) ends the person's calls in
// its voice rooms, and so does no longer seeing a channel, through the real
// route handlers, rooms and D1. Kova is faked at get-session:
// `Bearer <userId>` is that user.

type RouteModule = { Route: { options: unknown } };
const loadRoute = (path: string) =>
  import(/* @vite-ignore */ path) as Promise<RouteModule>;

const MemberRoute = (
  await loadRoute("../../src/routes/api/servers/$id/members/$userId")
).Route;
const BansRoute = (await loadRoute("../../src/routes/api/servers/$id/bans"))
  .Route;
const SettingsRoute = (
  await loadRoute("../../src/routes/api/servers/$id/settings")
).Route;
const ChannelRoute = (await loadRoute("../../src/routes/api/channels/$id"))
  .Route;
const OverrideRoute = (
  await loadRoute("../../src/routes/api/channels/$id/permissions/$targetId")
).Route;
const RoleRoute = (
  await loadRoute("../../src/routes/api/servers/$id/roles/$roleId")
).Route;
const MemberRolesRoute = (
  await loadRoute("../../src/routes/api/servers/$id/members/$userId/roles")
).Route;

// Each test opens up to ten sockets; room for a busy machine. A wait that
// succeeds returns at once.
const WAIT_MS = 10_000;

/** vi.waitFor gives up after 1 s, and the test runtime can deliver that late. */
const until = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: WAIT_MS });

vi.setConfig({ testTimeout: 30_000 });

const db = env.DB as unknown as D1Database;

type Handler = (args: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response>;

function handler(route: { options: unknown }, method: string): Handler {
  const handlers = (
    route.options as { server: { handlers: Record<string, Handler> } }
  ).server.handlers;
  const fn = handlers[method];
  if (!fn) throw new Error(`no ${method} handler`);
  return (args) => {
    setTestRequestHeaders(args.request.headers);
    return fn(args);
  };
}

const request = (method: string, userId: string, body?: unknown) =>
  new Request("https://yap.test/api/servers", {
    method,
    headers: {
      authorization: `Bearer ${userId}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

interface World {
  owner: string;
  member: string;
  mate: string;
  server: string;
  other: string;
  /** Voice room slugs: two in the server, one in another, one DM call. */
  lounge: Room;
  stage: Room;
  elsewhere: Room;
  dm: Room;
}

interface Room {
  slug: string;
  serverId?: string;
  channelId: string;
}

async function run(sql: string, ...binds: unknown[]) {
  await db
    .prepare(sql)
    .bind(...binds)
    .run();
}

/** A fresh world per test: ids (and so the rooms) never repeat. */
async function seed(): Promise<World> {
  const id = crypto.randomUUID().slice(0, 8);
  const [owner, member, mate] = ["owner", "member", "mate"].map(
    (name) => `${name}-${id}`,
  );
  const server = `srv-${id}`;
  const other = `other-${id}`;
  for (const user of [owner, member, mate]) {
    await run(
      `INSERT INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)`,
      user,
      user,
      user,
      new Date().toISOString(),
    );
  }
  for (const serverId of [server, other]) {
    await run(
      `INSERT INTO servers (id, name, owner_id) VALUES (?, ?, ?)`,
      serverId,
      serverId,
      owner,
    );
    await run(
      `INSERT INTO roles (id, server_id, name, permissions, is_default) VALUES (?, ?, '@everyone', 3840, 1)`,
      `everyone-${serverId}`,
      serverId,
    );
    await run(
      `INSERT INTO roles (id, server_id, name, permissions, position) VALUES (?, ?, 'owner', ?, 1)`,
      `owner-${serverId}`,
      serverId,
      PERMISSIONS.ADMINISTRATOR,
    );
    for (const user of [owner, member, mate]) {
      await run(
        `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
        serverId,
        user,
      );
      await run(
        `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
        serverId,
        user,
        `everyone-${serverId}`,
      );
    }
    await run(
      `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
      serverId,
      owner,
      `owner-${serverId}`,
    );
  }
  const voiceRoom = async (serverId: string, name: string): Promise<Room> => {
    const channelId = `${name}-${id}`;
    await run(
      `INSERT INTO channels (id, server_id, name, channel_type) VALUES (?, ?, ?, 'voice')`,
      channelId,
      serverId,
      name,
    );
    return { slug: `voice-${serverId}-${channelId}`, serverId, channelId };
  };
  const [first, second] = [member, mate].sort();
  return {
    owner,
    member,
    mate,
    server,
    other,
    lounge: await voiceRoom(server, "lounge"),
    stage: await voiceRoom(server, "stage"),
    elsewhere: await voiceRoom(other, "elsewhere"),
    dm: { slug: `dm-call-${first}-${second}`, channelId: `dm-${id}` },
  };
}

// ── Sockets ─────────────────────────────────────────────────────────────

async function admissionHeaders(
  room: Room,
  audience: "room" | "voice",
  subject: string,
  participantId: string,
) {
  const ticket = await issueSocketTicket(
    {
      accessMode: "authenticated",
      audience,
      expiresAt: Date.now() + 60_000,
      nonce: audience === "room" ? participantId : crypto.randomUUID(),
      roomSlug: room.slug,
      subject,
      channelId: room.channelId,
      ...(room.serverId ? { serverId: room.serverId } : {}),
      ...(audience === "voice" ? { participant: participantId } : {}),
    },
    env.CALLS_APP_SECRET,
  );
  const verification = await verifySocketTicket(ticket, env.CALLS_APP_SECRET, {
    accessMode: "authenticated",
    audience,
    now: Date.now(),
    roomSlug: room.slug,
  });
  if (!verification.ok) throw new Error("Expected test ticket to verify");
  return appendRealtimeAdmissionHeaders(
    new Headers({
      Upgrade: "websocket",
      ...(audience === "room"
        ? { "Sec-WebSocket-Protocol": "ralph.realtime.v1" }
        : {}),
    }),
    await createRealtimeAdmissionContext(verification.claims),
  );
}

interface Frame {
  op: number;
  d: Record<string, unknown>;
}

/** A socket with everything it received and how it closed. */
interface Client {
  socket: WebSocket;
  frames: Frame[];
  closed: { code: number; reason: string } | null;
}

function track(socket: WebSocket): Client {
  const client: Client = { socket, frames: [], closed: null };
  socket.addEventListener("message", (event) => {
    client.frames.push(JSON.parse(event.data as string) as Frame);
  });
  socket.addEventListener("close", (event) => {
    client.closed = { code: event.code, reason: event.reason };
  });
  socket.accept();
  opened.push(client);
  return client;
}

const opened: Client[] = [];

async function received(client: Client, op: number, from = 0): Promise<Frame> {
  return vi.waitFor(
    () => {
      const frame = client.frames.slice(from).find((f) => f.op === op);
      expect(frame).toBeDefined();
      return frame!;
    },
    { timeout: WAIT_MS, interval: 5 },
  );
}

/** The rooms that took sockets, drained before the file ends. */
const touched = new Set<DurableObjectStub>();

async function upgrade(
  namespace: DurableObjectNamespace,
  room: Room,
  path: "ws" | "voice",
  headers: Headers,
) {
  const stub = namespace.get(namespace.idFromName(room.slug));
  touched.add(stub);
  const response = await stub.fetch(
    `https://internal/api/channels/${room.slug}/${path}?v=1`,
    {
      headers,
    },
  );
  expect(response.status).toBe(101);
  const client = track(response.webSocket!);
  await received(client, 8);
  return client;
}

const openRoomSocket = async (
  room: Room,
  userId: string,
  participantId: string = crypto.randomUUID(),
) =>
  upgrade(
    env.MEETING_ROOM,
    room,
    "ws",
    await admissionHeaders(room, "room", userId, participantId),
  );

/** One person's two call sockets in a room. */
interface Call {
  userId: string;
  participantId: string;
  room: Client;
  voice: Client;
}

/** One participant's admissions, a ticket for each of its two sockets. */
async function tickets(room: Room, userId: string) {
  const participantId = crypto.randomUUID();
  return {
    participantId,
    room: await admissionHeaders(room, "room", userId, participantId),
    voice: await admissionHeaders(room, "voice", userId, participantId),
  };
}

/** Joined (identified on both sockets), or a warm standby (room only). */
async function call(
  room: Room,
  userId: string,
  options: {
    standby?: boolean;
    issued?: Awaited<ReturnType<typeof tickets>>;
  } = {},
): Promise<Call> {
  const issued = options.issued ?? (await tickets(room, userId));
  const { participantId } = issued;
  const main = await upgrade(env.MEETING_ROOM, room, "ws", issued.room);
  main.socket.send(
    JSON.stringify({
      op: 0,
      d: { name: userId, standby: options.standby === true },
    }),
  );
  const ready = (await received(main, 2)).d;
  const voice = await upgrade(env.VOICE_ROOM, room, "voice", issued.voice);
  if (!options.standby) {
    voice.socket.send(
      JSON.stringify({
        op: 100,
        d: { participant_id: participantId, voice_token: ready.voice_token },
      }),
    );
    await received(voice, 101);
  }
  return { userId, participantId, room: main, voice };
}

/** Closed for good: the client must not reconnect the room socket. */
async function expectEnded(...calls: Call[]) {
  await vi.waitFor(
    () => {
      for (const { room, voice } of calls) {
        expect(room.closed?.code).toBe(4008);
        expect(voice.closed).not.toBeNull();
      }
    },
    { timeout: WAIT_MS, interval: 5 },
  );
}

/**
 * What happens to a call from now on, step by step. This went red once under
 * load without a visible cause; the steps say where it stopped.
 */
async function stepsOf(room: Room, { room: main, voice }: Call) {
  const started = Date.now();
  const steps: string[] = [];
  const step = (name: string) =>
    steps.push(`${name} after ${Date.now() - started} ms`);
  const name = async (stub: DurableObjectStub, path: string, who: string) =>
    runInDurableObject(stub, (instance) => {
      const live = instance as unknown as {
        fetch: (request: Request) => Promise<Response>;
      };
      const answer = live.fetch.bind(instance);
      live.fetch = async (request) => {
        if (new URL(request.url).pathname !== path) return answer(request);
        step(`${who} asked`);
        const response = await answer(request);
        step(`${who} answered ${response.status}`);
        return response;
      };
    });
  await name(meetingRoom(room), "/admin/disconnect-user", "room");
  await name(
    env.VOICE_ROOM.get(env.VOICE_ROOM.idFromName(room.slug)),
    "/disconnect-participant",
    "media room",
  );
  main.socket.addEventListener("close", () => step("room socket closed"));
  voice.socket.addEventListener("close", () => step("media socket closed"));
  return {
    step,
    /** Adds the steps to the message of a failure. */
    explain: (error: Error) => {
      throw new Error(`${error.message}\nSteps: ${steps.join(", ")}`, {
        cause: error,
      });
    },
  };
}

/**
 * Still open: a heartbeat with a payload is not auto-answered, so its ack
 * comes from the room, after everything it was asked before.
 */
async function expectAlive(...clients: Client[]) {
  for (const client of clients) {
    const from = client.frames.length;
    client.socket.send(JSON.stringify({ op: 3, d: { settle: true } }));
    await received(client, 6, from);
    expect(client.closed).toBeNull();
  }
}

const both = (...calls: Call[]) => calls.flatMap((c) => [c.room, c.voice]);

function promote(standby: Call) {
  standby.room.socket.send(
    JSON.stringify({
      op: 15,
      d: { promote_standby: true, self_mute: false, self_deaf: false },
    }),
  );
}

const meetingRoom = (room: Room) =>
  env.MEETING_ROOM.get(env.MEETING_ROOM.idFromName(room.slug));

/** Lookups made to fail answer again after the test: its room asks later. */
const watched = new Set<{ mode: string }>();

/**
 * Watches the room's channel access lookups: counted, and failing or held on
 * request. A held one has read its answer already, so it can go out of date.
 * Plain flags: a promise made here cannot be awaited in the room.
 */
async function watchAccessLookups(
  room: Room,
  mode: "pass" | "fail" | "hold" = "pass",
) {
  const state = {
    mode,
    lookups: 0,
    released: false,
    /** Per lookup: who was asked about. */
    asked: [] as string[][],
    /** Per lookup: whether the room already held a session of them all. */
    held: [] as boolean[],
  };
  await runInDurableObject(meetingRoom(room), (instance) => {
    const live = instance as unknown as {
      env: { DB: D1Database };
      sessions: Map<WebSocket, { user_id?: string }>;
    };
    const real = live.env.DB;
    const DB = {
      prepare(sql: string) {
        const statement = real.prepare(sql);
        // A deleted channel is an answer of its own: nobody is looked up.
        if (/^SELECT id, server_id, channel_type FROM channels/.test(sql)) {
          return {
            bind: (...binds: unknown[]) => ({
              first: async () => {
                const row = await statement.bind(...binds).first();
                while (!row && state.mode === "hold" && !state.released) {
                  await new Promise((resolve) => setTimeout(resolve, 5));
                }
                return row;
              },
            }),
          };
        }
        if (!/FROM server_members AS sm\b/.test(sql)) return statement;
        return {
          bind: (...binds: unknown[]) => ({
            all: async () => {
              const users = binds.slice(2) as string[];
              const holding = [...live.sessions.values()].map((s) => s.user_id);
              state.lookups += 1;
              state.asked.push(users);
              state.held.push(users.every((user) => holding.includes(user)));
              if (state.mode === "fail") {
                throw new Error(`D1 is unavailable for ${users.join()}`);
              }
              const hold = state.mode === "hold";
              const answer = await statement.bind(...binds).all();
              while (hold && !state.released) {
                await new Promise((resolve) => setTimeout(resolve, 5));
              }
              return answer;
            },
          }),
        };
      },
      batch: real.batch.bind(real),
    } as unknown as D1Database;
    live.env = { ...live.env, DB };
  });
  watched.add(state);
  return state;
}

const realFetch = globalThis.fetch;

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
});

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(DEFAULT_KOVA_AUTH_URL)) {
      const userId =
        new Headers(init?.headers)
          .get("authorization")
          ?.replace(/^Bearer /, "") ?? "";
      return Response.json({
        user: { id: userId },
        session: { id: `session-${userId}` },
      });
    }
    return realFetch(input as RequestInfo, init);
  });
});

afterEach(() => {
  for (const watch of watched) watch.mode = "pass";
  watched.clear();
  for (const client of opened.splice(0)) {
    try {
      client.socket.close(1000, "test complete");
    } catch {
      // Already closed.
    }
  }
  setTestRequestHeaders(null);
  vi.restoreAllMocks();
});

// The runner looks the main module up again for every event a room gets, so
// one still arriving as the file ends is reported as a pending "resolve". Ask
// each room, and the gateway they report to, once more after the last closes:
// it answers behind the events already queued for it.
afterAll(async () => {
  const gateway = env.MEETING_ROOM.get(
    env.MEETING_ROOM.idFromName("global-gateway"),
  );
  // All rooms at once: one after the other takes too long on a busy machine.
  await Promise.all(
    [...touched].map((stub) => runInDurableObject(stub, () => {})),
  );
  await runInDurableObject(gateway, () => {});
});

const removals = {
  kick: (world: World) =>
    handler(
      MemberRoute,
      "DELETE",
    )({
      request: request("DELETE", world.owner),
      params: { id: world.server, userId: world.member },
    }),
  ban: (world: World) =>
    handler(
      BansRoute,
      "POST",
    )({
      request: request("POST", world.owner, { user_id: world.member }),
      params: { id: world.server },
    }),
  leave: (world: World) =>
    handler(
      MemberRoute,
      "DELETE",
    )({
      request: request("DELETE", world.member),
      params: { id: world.server, userId: "@me" },
    }),
};

const deleteServer = (world: World) =>
  handler(
    SettingsRoute,
    "DELETE",
  )({
    request: request("DELETE", world.owner),
    params: { id: world.server },
  });

/** Membership gone with no disconnect: it never arrived. */
const lose = (world: World) =>
  run(
    `DELETE FROM server_members WHERE server_id = ? AND user_id = ?`,
    world.server,
    world.member,
  );

describe.each(Object.entries(removals))("a %s", (_name, remove) => {
  it("ends the person's call and standby in the server, and nothing else", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const standby = await call(world.stage, world.member, { standby: true });
    const dm = await call(world.dm, world.member, { standby: true });
    const elsewhere = await call(world.elsewhere, world.member, {
      standby: true,
    });
    const mate = await call(world.lounge, world.mate);

    expect((await remove(world)).status).toBeLessThan(300);

    await expectEnded(joined, standby);
    await expectAlive(...both(mate, dm, elsewhere));
  });

  it("leaves a DM call running", async () => {
    const world = await seed();
    const dm = await call(world.dm, world.member);
    const standby = await call(world.lounge, world.member, { standby: true });

    expect((await remove(world)).status).toBeLessThan(300);

    await expectEnded(standby);
    await expectAlive(...both(dm));
  });

  it("leaves a call in another server running", async () => {
    const world = await seed();
    const elsewhere = await call(world.elsewhere, world.member);
    const standby = await call(world.lounge, world.member, { standby: true });
    const { step, explain } = await stepsOf(world.lounge, standby);

    expect((await remove(world)).status).toBeLessThan(300);
    step("removal answered");

    await expectEnded(standby).catch(explain);
    await expectAlive(...both(elsewhere));
  });
});

type Answer = (request: Request) => Promise<Response>;

/** `how` answers the room's next request to end someone's sessions. */
async function nextDisconnect(
  room: Room,
  how: (request: Request, answer: Answer) => Promise<Response>,
) {
  const seen = { asked: 0 };
  await runInDurableObject(meetingRoom(room), (instance) => {
    const live = instance as unknown as { fetch: Answer };
    const answer = live.fetch.bind(instance);
    live.fetch = async (request) => {
      if (new URL(request.url).pathname !== "/admin/disconnect-user") {
        return answer(request);
      }
      seen.asked += 1;
      return seen.asked === 1 ? how(request, answer) : answer(request);
    };
  });
  return seen;
}

describe("a room that is slow or fails while someone is removed", () => {
  it("ends a standby's media although the room's answer was lost", async () => {
    const world = await seed();
    const standby = await call(world.lounge, world.member, { standby: true });
    // Asked again, the room finds nobody and names nobody.
    const seen = await nextDisconnect(world.lounge, async (request, answer) => {
      await answer(request);
      throw new Error("connection lost");
    });

    expect((await removals.kick(world)).status).toBeLessThan(300);

    await expectEnded(standby);
    await vi.waitFor(() => expect(seen.asked).toBe(2), { timeout: WAIT_MS });
  });

  it("still ends the call when it was too slow the first time", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const seen = await nextDisconnect(world.lounge, async (request, answer) => {
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      return answer(request);
    });

    expect((await removals.kick(world)).status).toBeLessThan(300);

    await expectEnded(joined);
    expect(seen.asked).toBe(2);
  });

  it("is asked again when the request failed", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const mate = await call(world.lounge, world.mate);
    const seen = await nextDisconnect(world.lounge, async (request) => {
      // Not before the caller listens: that would count as unhandled.
      await request.text();
      throw new Error("room restarted");
    });

    expect((await removals.kick(world)).status).toBeLessThan(300);

    await expectEnded(joined);
    expect(seen.asked).toBe(2);
    await expectAlive(...both(mate));
  });

  it("is asked again when only its answer was lost", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const mate = await call(world.lounge, world.mate);
    const seen = await nextDisconnect(world.lounge, async (request, answer) => {
      await answer(request);
      throw new Error("answer lost");
    });

    expect((await removals.kick(world)).status).toBeLessThan(300);

    await expectEnded(joined);
    await vi.waitFor(() => expect(seen.asked).toBe(2), { timeout: 3_000 });
    await expectAlive(...both(mate));
  });

  it("is not asked again about someone who is back in the server", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const seen = await nextDisconnect(world.lounge, async () => {
      await run(
        `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
        world.server,
        world.member,
      );
      throw new Error("room restarted");
    });

    expect((await removals.kick(world)).status).toBeLessThan(300);

    // The second try would come after 1 s.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(seen.asked).toBe(1);
    await expectAlive(...both(joined));
  });
});

describe("deleting a server", () => {
  it("ends everyone's calls in its voice rooms only", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const mate = await call(world.lounge, world.mate);
    const standby = await call(world.stage, world.owner, { standby: true });
    const elsewhere = await call(world.elsewhere, world.member);

    expect((await deleteServer(world)).status).toBe(200);

    await expectEnded(joined, mate, standby);
    await expectAlive(...both(elsewhere));
  });
});

describe("a join still in progress at the removal", () => {
  it("does not become a session", async () => {
    const world = await seed();
    const turn = { calls: 0, released: false };
    await runInDurableObject(meetingRoom(world.lounge), (instance) => {
      const live = instance as unknown as {
        generateTurnCredentials(): Promise<IceServer[]>;
      };
      const generate = live.generateTurnCredentials.bind(live);
      live.generateTurnCredentials = async () => {
        turn.calls += 1;
        while (!turn.released) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return generate();
      };
    });
    const joining = await openRoomSocket(world.lounge, world.member);
    joining.socket.send(JSON.stringify({ op: 0, d: { name: "Joining" } }));
    await until(() => expect(turn.calls).toBe(1));

    await removals.kick(world);

    await vi.waitFor(() => expect(joining.closed?.code).toBe(4008), {
      timeout: WAIT_MS,
    });
    turn.released = true;
    expect(joining.frames.map((frame) => frame.op)).not.toContain(2);
  });
});

describe("a normal join", () => {
  it.each([
    ["kick", removals.kick],
    ["server deletion", deleteServer],
  ])(
    "with a ticket from before a %s, arriving after its disconnect, is ended",
    async (_name, remove) => {
      const world = await seed();
      // Ended by the disconnect: shows that it has been to the room.
      const standby = await call(world.lounge, world.member, { standby: true });
      const issued = await tickets(world.lounge, world.member);
      expect((await remove(world)).status).toBeLessThan(300);
      await expectEnded(standby);
      // Held, so both sockets are in before the lookup answers.
      const watch = await watchAccessLookups(world.lounge, "hold");

      const late = await call(world.lounge, world.member, { issued });
      watch.released = true;

      await expectEnded(late);
    },
  );

  it("looks up once, behind the join, and keeps a member", async () => {
    const world = await seed();
    const mate = await call(world.lounge, world.mate);
    const watch = await watchAccessLookups(world.lounge, "hold");
    const from = mate.room.frames.length;

    // Ready and the join broadcast arrive while the lookup is still waiting.
    const joined = await call(world.lounge, world.member);
    const join = await received(mate.room, 15, from);
    expect(join.d.action).toBe("join");
    await until(() => expect(watch.lookups).toBe(1));
    watch.released = true;

    await expectAlive(...both(joined));
    expect(watch.lookups).toBe(1);
  });

  it("is kept when the lookup fails twice, logged without the user", async () => {
    const world = await seed();
    await lose(world);
    await watchAccessLookups(world.lounge, "fail");
    const warn = vi.spyOn(console, "warn");

    const joined = await call(world.lounge, world.member);

    const line = await until(() => {
      const found = warn.mock.calls
        .map((args) => args.join(" "))
        .find((text) => text.includes("Access unknown after a second read"));
      expect(found).toBeDefined();
      return found!;
    });
    expect(line).not.toContain(world.member);
    await expectAlive(...both(joined));
  });

  // The lookup is issued only once the room holds the session, so a removal
  // either committed before it, and the lookup sees that, or sends its
  // disconnect afterwards, and that finds the session.
  it("is ended by a kick that lands while the lookup is still to run", async () => {
    const world = await seed();
    const watch = await watchAccessLookups(world.lounge, "hold");
    const joined = await call(world.lounge, world.member);
    await until(() => expect(watch.lookups).toBe(1));
    expect(watch.held).toEqual([true]);

    expect((await removals.kick(world)).status).toBeLessThan(300);

    await expectEnded(joined);
    watch.released = true;
  });

  it("is ended by the lookup when that kick's disconnect is missed", async () => {
    const world = await seed();
    const issued = await tickets(world.lounge, world.member);
    await lose(world);
    const watch = await watchAccessLookups(world.lounge, "hold");
    const joined = await call(world.lounge, world.member, { issued });
    await until(() => expect(watch.lookups).toBe(1));
    expect(watch.held).toEqual([true]);
    watch.released = true;

    await expectEnded(joined);
  });
});

/** The room socket drops without a leave: the session is held for a resume. */
async function drop(room: Room, dropped: Call) {
  dropped.room.socket.close();
  await vi.waitFor(
    () =>
      runInDurableObject(meetingRoom(room), (instance) => {
        const { resumableSessions } = instance as unknown as {
          resumableSessions: Map<string, unknown>;
        };
        expect(resumableSessions.has(dropped.participantId)).toBe(true);
      }),
    { timeout: WAIT_MS },
  );
}

/** The call with its room socket resumed on a new one. */
async function resume(room: Room, held: Call): Promise<Call> {
  const socket = await openRoomSocket(room, held.userId);
  socket.socket.send(
    JSON.stringify({
      op: 7,
      d: { session_id: held.participantId, seq_ack: 0 },
    }),
  );
  await received(socket, 9);
  return { ...held, room: socket };
}

describe("resuming after a reconnect", () => {
  it("ends it on both sockets when the person is no longer a member", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    await drop(world.lounge, joined);
    // The removal's disconnect never arrived.
    await lose(world);

    const resumed = await resume(world.lounge, joined);

    await expectEnded(resumed);
  });

  it("answers before the lookup does, and keeps a member", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    await drop(world.lounge, joined);
    const watch = await watchAccessLookups(world.lounge, "hold");

    const resumed = await resume(world.lounge, joined);

    await until(() => expect(watch.lookups).toBe(1));
    watch.released = true;
    await expectAlive(...both(resumed));
  });
});

/** Holds a removal's disconnect before it reads the server's voice rooms. */
function holdDisconnect() {
  const state = { asked: 0, released: false };
  const real = db.prepare.bind(db);
  vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
    const statement = real(sql);
    if (
      !/SELECT id FROM channels WHERE server_id = \? AND channel_/.test(sql)
    ) {
      return statement;
    }
    return {
      bind: (...binds: unknown[]) => ({
        all: async () => {
          state.asked += 1;
          while (!state.released) {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
          return statement.bind(...binds).all();
        },
      }),
    } as unknown as D1PreparedStatement;
  });
  return state;
}

describe("back in the server before the disconnect ran", () => {
  it.each([
    ["kick", removals.kick],
    ["leave", removals.leave],
  ])("keeps the new call after a %s", async (_name, remove) => {
    const world = await seed();
    const disconnect = holdDisconnect();
    expect((await remove(world)).status).toBeLessThan(300);
    await until(() => expect(disconnect.asked).toBe(1));
    await run(
      `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
      world.server,
      world.member,
    );
    await run(
      `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
      world.server,
      world.member,
      `everyone-${world.server}`,
    );
    const joined = await call(world.lounge, world.member);

    disconnect.released = true;
    // Time for the disconnect to reach the rooms, if it were still going to.
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(joined.room.closed).toBeNull();
    await expectAlive(...both(joined));
  });
});

describe("promoting a standby", () => {
  it("ends it after the join when the person is no longer a member", async () => {
    const world = await seed();
    const mate = await call(world.lounge, world.mate);
    const standby = await call(world.lounge, world.member, { standby: true });
    // The removal's disconnect never arrived.
    await lose(world);

    promote(standby);

    await expectEnded(standby);
    const actions = mate.room.frames
      .filter(
        (frame) =>
          frame.op === 15 &&
          (frame.d.participant as { id?: string }).id === standby.participantId,
      )
      .map((frame) => frame.d.action);
    expect(actions).toEqual(["join", "leave"]);
    await expectAlive(...both(mate));
  });

  it("keeps it when the lookup fails twice", async () => {
    const world = await seed();
    const standby = await call(world.lounge, world.member, { standby: true });
    await lose(world);
    const watch = await watchAccessLookups(world.lounge, "fail");

    promote(standby);

    await until(() => expect(watch.lookups).toBe(2));
    await expectAlive(...both(standby));
  });

  it("announces a member's join without waiting for the lookup, and keeps it", async () => {
    const world = await seed();
    const mate = await call(world.lounge, world.mate);
    const standby = await call(world.lounge, world.member, { standby: true });
    const watch = await watchAccessLookups(world.lounge, "hold");
    const from = mate.room.frames.length;

    promote(standby);

    const join = await received(mate.room, 15, from);
    expect(join.d.action).toBe("join");
    await until(() => expect(watch.lookups).toBe(1));
    watch.released = true;
    await expectAlive(...both(standby));
  });

  it("is looked up behind its own join, and again once promoted", async () => {
    const world = await seed();
    const watch = await watchAccessLookups(world.lounge);
    const standby = await call(world.lounge, world.member, { standby: true });
    await until(() => expect(watch.lookups).toBe(1));
    await expectAlive(...both(standby));
    expect(watch.lookups).toBe(1);

    promote(standby);

    await until(() => expect(watch.lookups).toBe(2));
  });

  it("is ended when it joins with a ticket from before a change", async () => {
    const world = await seed();
    const issued = await tickets(world.lounge, world.member);
    await deny(world);
    // Held, so both sockets are in before the lookup answers.
    const watch = await watchAccessLookups(world.lounge, "hold");

    const late = await call(world.lounge, world.member, {
      issued,
      standby: true,
    });
    watch.released = true;

    await expectEnded(late);
  });
});

describe("a DM call", () => {
  it("looks nothing up, joined, promoted or resumed", async () => {
    const world = await seed();
    const watch = await watchAccessLookups(world.dm);
    const joined = await call(world.dm, world.member);
    const standby = await call(world.dm, world.mate, { standby: true });

    promote(standby);
    await drop(world.dm, joined);
    const resumed = await resume(world.dm, joined);

    await expectAlive(...both(resumed, standby));
    expect(watch.lookups).toBe(0);
  });
});

// ── No longer seeing the channel ────────────────────────────────────────

const { VIEW_CHANNELS, CONNECT, ADMINISTRATOR } = PERMISSIONS;

/** Through a route, as the owner. */
async function owner(
  world: World,
  route: { options: unknown },
  method: string,
  params: Record<string, string>,
  body?: unknown,
) {
  const answer = await handler(
    route,
    method,
  )({ request: request(method, world.owner, body), params });
  expect(answer.status, await answer.clone().text()).toBeLessThan(300);
}

const override = (
  world: World,
  targetId: string,
  type: "role" | "user",
  allow: number,
  deny: number,
  room = world.lounge,
) =>
  owner(
    world,
    OverrideRoute,
    "PUT",
    { id: room.channelId, targetId },
    { target_type: type, allow, deny },
  );
const everyone = (world: World) => `everyone-${world.server}`;
const deny = (world: World) =>
  override(world, world.member, "user", 0, VIEW_CHANNELS);
const deleteLounge = (world: World) =>
  owner(world, ChannelRoute, "DELETE", { id: world.lounge.channelId });

/** From here only the "vip" role, held by the member, shows the lounge. */
async function vipOnly(world: World, permissions = 0): Promise<string> {
  const role = `vip-${world.server}`;
  await run(
    `INSERT INTO roles (id, server_id, name, permissions, position) VALUES (?, ?, 'vip', ?, 1)`,
    role,
    world.server,
    permissions,
  );
  await run(
    `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
    world.server,
    world.member,
    role,
  );
  await override(world, everyone(world), "role", 0, VIEW_CHANNELS);
  if (permissions === 0) await override(world, role, "role", VIEW_CHANNELS, 0);
  return role;
}

const lines = (spy: { mock: { calls: unknown[][] } }, text: string) =>
  spy.mock.calls
    .map((args) =>
      args
        .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
        .join(" "),
    )
    .filter((line) => line.includes(text));

const settled = () => new Promise((resolve) => setTimeout(resolve, 500));

describe("no longer seeing the channel", () => {
  const losses: Record<
    string,
    (world: World) => Promise<() => Promise<unknown>>
  > = {
    "an override for the person": async (world) => () => deny(world),
    "an override for the person taken away": async (world) => {
      await override(world, everyone(world), "role", 0, VIEW_CHANNELS);
      await override(world, world.member, "user", VIEW_CHANNELS, 0);
      return () =>
        owner(world, OverrideRoute, "DELETE", {
          id: world.lounge.channelId,
          targetId: world.member,
        });
    },
    "a role taken away": async (world) => {
      await vipOnly(world);
      return () =>
        owner(
          world,
          MemberRolesRoute,
          "PUT",
          { id: world.server, userId: world.member },
          { roleIds: [] },
        );
    },
    "a role that loses its permissions": async (world) => {
      const roleId = await vipOnly(world, ADMINISTRATOR);
      return () =>
        owner(
          world,
          RoleRoute,
          "PATCH",
          { id: world.server, roleId },
          { permissions: 0 },
        );
    },
    "a role deleted": async (world) => {
      const roleId = await vipOnly(world);
      return () =>
        owner(world, RoleRoute, "DELETE", { id: world.server, roleId });
    },
  };

  it.each(Object.entries(losses))(
    "through %s ends that person's call only",
    async (_name, prepare) => {
      const world = await seed();
      const loseIt = await prepare(world);
      const joined = await call(world.lounge, world.member);
      const stays = await call(world.lounge, world.owner);
      const stage = await call(world.stage, world.member, { standby: true });
      const elsewhere = await call(world.elsewhere, world.member, {
        standby: true,
      });
      const dm = await call(world.dm, world.member, { standby: true });

      await loseIt();

      await expectEnded(joined);
      expect(joined.room.closed?.reason).toBe(
        "You can no longer see this channel",
      );
      await expectAlive(...both(stays, stage, elsewhere, dm));
    },
  );

  it("for everyone ends all but who still sees it", async () => {
    const world = await seed();
    await run(
      `INSERT INTO roles (id, server_id, name, permissions, position) VALUES (?, ?, 'vip', 0, 1)`,
      `vip-${world.server}`,
      world.server,
    );
    await run(
      `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
      world.server,
      world.mate,
      `vip-${world.server}`,
    );
    await override(world, `vip-${world.server}`, "role", VIEW_CHANNELS, 0);
    const joined = await call(world.lounge, world.member);
    const throughRole = await call(world.lounge, world.mate);
    const administrator = await call(world.lounge, world.owner);
    const from = throughRole.room.frames.length;

    await override(world, everyone(world), "role", 0, VIEW_CHANNELS);

    await expectEnded(joined);
    await expectAlive(...both(throughRole, administrator));
    // Nothing about the two who stay: no gap in the call.
    const about = throughRole.room.frames
      .slice(from)
      .filter((frame) => frame.op === 15)
      .map((frame) => (frame.d.participant as { id: string }).id);
    expect(new Set(about)).toEqual(new Set([joined.participantId]));
  });

  it("ends a standby, a held session and a join in progress too", async () => {
    const world = await seed();
    const held = await call(world.lounge, world.member);
    await drop(world.lounge, held);
    const standby = await call(world.lounge, world.member, { standby: true });
    const joining = await openRoomSocket(world.lounge, world.member);

    await deny(world);

    await expectEnded(standby, { ...held, room: joining });
    await runInDurableObject(meetingRoom(world.lounge), (instance) => {
      const live = instance as unknown as {
        sessions: Map<unknown, unknown>;
        resumableSessions: Map<unknown, unknown>;
      };
      expect(live.sessions.size + live.resumableSessions.size).toBe(0);
    });
  });

  it("ends a join in progress when nothing else of the person is in", async () => {
    const world = await seed();
    const joining = await openRoomSocket(world.lounge, world.member);

    await deny(world);

    await until(() => expect(joining.closed?.code).toBe(4008));
  });

  it("ends the hold on someone a reset of the room dropped", async () => {
    const world = await seed();
    await call(world.lounge, world.member);
    await until(() =>
      runInDurableObject(
        meetingRoom(world.lounge),
        async (_instance, state) => {
          const roster = await state.storage.get<{ members: unknown[] }>(
            "vc:roster",
          );
          expect(roster?.members).toHaveLength(1);
        },
      ),
    );
    await runInDurableObject(meetingRoom(world.lounge), (_instance, state) => {
      state.abort("reset");
    }).catch(() => {});
    // A stub from before the reset only repeats its error.
    for (const stub of touched) {
      if (stub.id.equals(meetingRoom(world.lounge).id)) touched.delete(stub);
    }
    touched.add(meetingRoom(world.lounge));
    const held = () =>
      runInDurableObject(meetingRoom(world.lounge), (instance) => [
        ...(
          instance as unknown as { voiceRosterResetHeld: Map<string, unknown> }
        ).voiceRosterResetHeld.keys(),
      ]);
    expect(await held()).toEqual([world.member]);

    await deny(world);

    await until(async () => expect(await held()).toEqual([]));
  });

  it("ends a join with a ticket from before", async () => {
    const world = await seed();
    const issued = await tickets(world.lounge, world.member);
    await deny(world);
    // Held, so both sockets are in before the lookup answers.
    const watch = await watchAccessLookups(world.lounge, "hold");

    const late = await call(world.lounge, world.member, { issued });
    watch.released = true;

    await expectEnded(late);
  });

  it("ends a session resumed after it", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    await drop(world.lounge, joined);
    // The room was not asked again.
    await run(
      `INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny) VALUES (?, ?, ?, 'user', 0, ?)`,
      crypto.randomUUID(),
      world.lounge.channelId,
      world.member,
      VIEW_CHANNELS,
    );

    await expectEnded(await resume(world.lounge, joined));
  });
});

describe("a change that leaves the channel visible", () => {
  it("keeps the call, also without the right to join, and through a resume", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const watch = await watchAccessLookups(world.lounge);

    await override(world, world.member, "user", 0, CONNECT);
    await until(() => expect(watch.lookups).toBe(1));
    await settled();
    await expectAlive(...both(joined));

    await drop(world.lounge, joined);
    const resumed = await resume(world.lounge, joined);
    await until(() => expect(watch.lookups).toBe(2));
    await settled();
    await expectAlive(...both(resumed));
  });

  it("asks once per channel with a call, about the people in it", async () => {
    const world = await seed();
    const calls = [
      await call(world.lounge, world.member),
      await call(world.lounge, world.mate),
      await call(world.lounge, world.owner),
    ];
    const lounge = await watchAccessLookups(world.lounge);
    const stage = await watchAccessLookups(world.stage);
    const elsewhere = await watchAccessLookups(world.elsewhere);
    const roleId = everyone(world);
    const params = { id: world.server, roleId };

    await owner(world, RoleRoute, "PATCH", params, { color: "#ffffff" });
    await settled();
    expect(lounge.lookups).toBe(0);

    await owner(world, RoleRoute, "PATCH", params, { permissions: 3840 });
    await until(() => expect(lounge.lookups).toBe(1));
    expect(lounge.asked[0].sort()).toEqual(calls.map((c) => c.userId).sort());

    await owner(
      world,
      MemberRolesRoute,
      "PUT",
      { id: world.server, userId: world.member },
      { roleIds: [] },
    );
    await until(() => expect(lounge.lookups).toBe(2));
    expect(lounge.asked[1]).toEqual([world.member]);

    // Another channel of the server.
    await override(world, world.member, "user", 0, VIEW_CHANNELS, world.stage);
    await settled();
    expect(lounge.lookups).toBe(2);
    expect(stage.lookups + elsewhere.lookups).toBe(0);
    await expectAlive(...both(...calls));
  });
});

describe("denied, then allowed again", () => {
  it("keeps the call when the old lookup answers last", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const watch = await watchAccessLookups(world.lounge, "hold");
    await deny(world);
    await until(() => expect(watch.lookups).toBe(1));

    watch.mode = "pass";
    await override(world, world.member, "user", 0, 0);
    await until(() => expect(watch.lookups).toBe(2));
    watch.released = true;

    await settled();
    await expectAlive(...both(joined));
  });

  it("keeps someone who joined again during the old lookup", async () => {
    const world = await seed();
    const standby = await call(world.lounge, world.member, { standby: true });
    const watch = await watchAccessLookups(world.lounge, "hold");
    await deny(world);
    await until(() => expect(watch.lookups).toBe(1));

    watch.mode = "pass";
    // Allowed again, but the room has not been asked yet; the new socket is
    // in and has not identified.
    await run(
      `DELETE FROM channel_permission_overrides WHERE channel_id = ?`,
      world.lounge.channelId,
    );
    const back = await openRoomSocket(world.lounge, world.member);
    watch.released = true;

    await until(() => expect(watch.lookups).toBe(2));
    await settled();
    expect(back.closed).toBeNull();
    await expectAlive(...both(standby));
  });
});

describe("an unknown answer", () => {
  /** What the room stores about people whose access is unknown. */
  const stored = (room: Room) =>
    runInDurableObject(meetingRoom(room), async (_instance, state) => {
      const roster = await state.storage.get<{
        access_retries?: Record<string, { since: number; looks: number }>;
      }>("vc:roster");
      return roster?.access_retries ?? {};
    });

  const nextAlarm = (room: Room) =>
    runInDurableObject(meetingRoom(room), (_instance, state) =>
      state.storage.getAlarm(),
    );

  /** The room's alarm, `ms` after the access was first unknown. */
  async function alarmAfter(room: Room, ms: number) {
    await runInDurableObject(meetingRoom(room), (instance) => {
      const { entries } = (
        instance as unknown as {
          accessRetries: { entries: Map<string, { since: number }> };
        }
      ).accessRetries;
      for (const entry of entries.values()) entry.since = Date.now() - ms;
    });
    await runDurableObjectAlarm(meetingRoom(room));
  }

  /** Denied while nothing can be looked up. */
  async function denied(world: World) {
    const watch = await watchAccessLookups(world.lounge, "fail");
    await deny(world);
    await until(async () =>
      expect(await stored(world.lounge)).toMatchObject({
        [world.member]: { looks: 0 },
      }),
    );
    expect(watch.lookups).toBe(2);
    return watch;
  }

  /** The database again as before `deny`; the room is not told. */
  const allowQuietly = (world: World) =>
    run(
      `DELETE FROM channel_permission_overrides WHERE channel_id = ?`,
      world.lounge.channelId,
    );

  it("keeps the call, with one line that names nobody, and asks again until there is one", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const stays = await call(world.lounge, world.mate);
    const warn = vi.spyOn(console, "warn");
    const logged = () => lines(warn, "Access unknown after a second read");

    const watch = await denied(world);

    await settled();
    expect(logged()).toHaveLength(1);
    expect(logged()[0]).toContain("call access");
    expect(logged()[0]).not.toContain(world.member);
    await expectAlive(...both(joined, stays));
    const alarm = await nextAlarm(world.lounge);
    expect(alarm! - Date.now()).toBeLessThanOrEqual(10_000);

    // Not due yet: nothing is asked.
    await alarmAfter(world.lounge, 5_000);
    expect(watch.lookups).toBe(2);

    watch.mode = "pass";
    await alarmAfter(world.lounge, 10_001);
    await expectEnded(joined);
    expect(watch.lookups).toBe(3);
    await expectAlive(...both(stays));
    expect(await stored(world.lounge)).toEqual({});
  });

  it("is asked again for that person only", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const stays = await call(world.lounge, world.mate);
    const watch = await watchAccessLookups(world.lounge, "fail");
    await owner(
      world,
      MemberRolesRoute,
      "PUT",
      { id: world.server, userId: world.member },
      { roleIds: [] },
    );
    await until(async () =>
      expect(Object.keys(await stored(world.lounge))).toEqual([world.member]),
    );

    await alarmAfter(world.lounge, 10_001);

    expect(watch.asked).toEqual(Array(4).fill([world.member]));
    await expectAlive(...both(joined, stays));
  });

  it("stops after five minutes with one error line, and keeps the call", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const error = vi.spyOn(console, "error");
    const logged = () =>
      lines(error, "Call access still unknown after the last retry");
    const watch = await denied(world);

    await alarmAfter(world.lounge, 10_001);
    expect(watch.lookups).toBe(4);
    await alarmAfter(world.lounge, 50_000);
    expect(watch.lookups).toBe(4);
    await alarmAfter(world.lounge, 60_001);
    expect(watch.lookups).toBe(6);
    await alarmAfter(world.lounge, 290_000);
    expect(watch.lookups).toBe(6);
    expect(logged()).toEqual([]);
    await alarmAfter(world.lounge, 300_001);
    expect(watch.lookups).toBe(8);
    expect(logged()).toHaveLength(1);
    expect(logged()[0]).not.toContain(world.member);

    expect(await stored(world.lounge)).toEqual({});
    await alarmAfter(world.lounge, 600_000);
    expect(watch.lookups).toBe(8);
    await expectAlive(...both(joined));
  });

  it("is asked again after a reset of the room", async () => {
    const world = await seed();
    await call(world.lounge, world.member);
    await until(() =>
      runInDurableObject(
        meetingRoom(world.lounge),
        async (_instance, state) => {
          const roster = await state.storage.get<{ members: unknown[] }>(
            "vc:roster",
          );
          expect(roster?.members).toHaveLength(1);
        },
      ),
    );
    await denied(world);
    await runInDurableObject(meetingRoom(world.lounge), (_instance, state) => {
      state.abort("reset");
    }).catch(() => {});
    // A stub from before the reset only repeats its error.
    for (const stub of touched) {
      if (stub.id.equals(meetingRoom(world.lounge).id)) touched.delete(stub);
    }
    touched.add(meetingRoom(world.lounge));
    const held = () =>
      runInDurableObject(meetingRoom(world.lounge), (instance) => [
        ...(
          instance as unknown as { voiceRosterResetHeld: Map<string, unknown> }
        ).voiceRosterResetHeld.keys(),
      ]);
    expect(await held()).toEqual([world.member]);
    expect(await stored(world.lounge)).toHaveProperty(world.member);

    await alarmAfter(world.lounge, 10_001);

    await until(async () => expect(await held()).toEqual([]));
    expect(await stored(world.lounge)).toEqual({});
  });

  it("keeps someone who is allowed again by the time it is asked again", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const watch = await denied(world);
    await allowQuietly(world);

    watch.mode = "pass";
    await alarmAfter(world.lounge, 10_001);
    expect(watch.lookups).toBe(3);

    await settled();
    await expectAlive(...both(joined));
    expect(await stored(world.lounge)).toEqual({});
  });

  it("is not asked again once a later change was answered", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const watch = await denied(world);

    watch.mode = "pass";
    await override(world, world.member, "user", 0, 0);
    await until(async () => expect(await stored(world.lounge)).toEqual({}));
    expect(watch.lookups).toBe(3);

    await alarmAfter(world.lounge, 10_001);
    expect(watch.lookups).toBe(3);
    await expectAlive(...both(joined));
  });

  it("is not asked again about someone who left", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const watch = await denied(world);
    joined.room.socket.send(JSON.stringify({ op: 11, d: {} }));
    await until(() =>
      runInDurableObject(meetingRoom(world.lounge), (instance) => {
        const live = instance as unknown as { callUserIds(): Set<string> };
        expect(live.callUserIds().size).toBe(0);
      }),
    );

    // Forgotten by the next alarm, also when no retry is due yet.
    await alarmAfter(world.lounge, 5_000);

    expect(watch.lookups).toBe(2);
    expect(await stored(world.lounge)).toEqual({});
  });

  it("starts the retries over for a later change, once per person", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const watch = await denied(world);
    await alarmAfter(world.lounge, 10_001);
    expect(await stored(world.lounge)).toMatchObject({
      [world.member]: { looks: 1 },
    });

    await deny(world);
    await until(async () =>
      expect(await stored(world.lounge)).toMatchObject({
        [world.member]: { looks: 0 },
      }),
    );
    expect(Object.keys(await stored(world.lounge))).toEqual([world.member]);
    expect(watch.lookups).toBe(6);

    await alarmAfter(world.lounge, 10_001);
    expect(watch.lookups).toBe(8);
    await expectAlive(...both(joined));
  });

  it("to a later check drops an earlier no, and the retry ends the call", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const watch = await watchAccessLookups(world.lounge, "hold");
    await deny(world);
    await until(() => expect(watch.lookups).toBe(1));

    watch.mode = "fail";
    await deny(world);
    await until(async () =>
      expect(await stored(world.lounge)).toHaveProperty(world.member),
    );
    watch.released = true;
    await settled();
    await expectAlive(...both(joined));

    watch.mode = "pass";
    await alarmAfter(world.lounge, 10_001);
    await expectEnded(joined);
  });

  it("to a change during the last retry starts the retries over", async () => {
    const world = await seed();
    const joined = await call(world.lounge, world.member);
    const error = vi.spyOn(console, "error");
    const watch = await denied(world);
    await alarmAfter(world.lounge, 10_001);
    await alarmAfter(world.lounge, 60_001);
    expect(watch.lookups).toBe(6);

    watch.mode = "hold";
    const last = alarmAfter(world.lounge, 300_001);
    await until(() => expect(watch.lookups).toBe(7));
    watch.mode = "fail";
    await deny(world);
    await until(async () =>
      expect(await stored(world.lounge)).toMatchObject({
        [world.member]: { looks: 0 },
      }),
    );
    watch.released = true;
    await last;
    expect(lines(error, "Call access still unknown")).toEqual([]);
    await expectAlive(...both(joined));

    watch.mode = "pass";
    await alarmAfter(world.lounge, 10_001);
    await expectEnded(joined);
  });

  it("does not hold up the alarm while the media room is slow to end the call", async () => {
    const world = await seed();
    // A standby's media socket is closed by this request only.
    const standby = await call(world.lounge, world.member, { standby: true });
    const stays = await call(world.lounge, world.mate);
    const watch = await denied(world);
    const media = { asked: 0, released: false };
    await runInDurableObject(
      env.VOICE_ROOM.get(env.VOICE_ROOM.idFromName(world.lounge.slug)),
      (instance) => {
        const live = instance as unknown as {
          fetch: (request: Request) => Promise<Response>;
        };
        const answer = live.fetch.bind(instance);
        live.fetch = async (request) => {
          if (new URL(request.url).pathname === "/disconnect-participant") {
            media.asked += 1;
            while (!media.released) {
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          }
          return answer(request);
        };
      },
    );

    watch.mode = "pass";
    let finished = false;
    const alarm = alarmAfter(world.lounge, 10_001).then(() => {
      finished = true;
    });
    try {
      await until(() => expect(media.asked).toBe(1));
      await until(() => expect(finished).toBe(true));
      expect(await nextAlarm(world.lounge)).not.toBeNull();
      expect(standby.voice.closed).toBeNull();
    } finally {
      media.released = true;
      await alarm;
    }
    await expectEnded(standby);
    await expectAlive(...both(stays));
  });

  it("about someone still joining is asked again too, after an alarm with nothing due", async () => {
    const world = await seed();
    const joining = await openRoomSocket(world.lounge, world.member);
    const watch = await denied(world);

    await alarmAfter(world.lounge, 5_000);
    expect(watch.lookups).toBe(2);
    expect(await nextAlarm(world.lounge)).not.toBeNull();

    watch.mode = "pass";
    await alarmAfter(world.lounge, 10_001);
    await until(() => expect(joining.closed?.code).toBe(4008));
  });
});

describe("deleting the channel", () => {
  it("ends everyone's call in it and leaves nothing of it behind", async () => {
    const world = await seed();
    // The gateway takes rosters once it knows its name, from its first socket.
    await runInDurableObject(
      env.MEETING_ROOM.get(env.MEETING_ROOM.idFromName("global-gateway")),
      (instance) => {
        (instance as unknown as { roomSlug: string }).roomSlug =
          "global-gateway";
      },
    );
    const joined = await call(world.lounge, world.member);
    const administrator = await call(world.lounge, world.owner);
    const stage = await call(world.stage, world.mate);
    const track = {
      participant_id: joined.participantId,
      track_name: `screen-${joined.participantId}`,
      sfu_track_name: `sfu-screen-${joined.participantId}`,
      session_id: await issuePartyTracksSessionCapability(
        {
          roomSlug: world.lounge.slug,
          participantId: joined.participantId,
          sessionId: `sfu-${joined.participantId}`,
        },
        env.CALLS_APP_SECRET,
      ),
      kind: "video",
    };
    joined.voice.socket.send(
      JSON.stringify({ op: 12, d: { tracks: [track] } }),
    );
    await received(administrator.voice, 12);
    joined.room.socket.send(
      JSON.stringify({
        op: 15,
        d: {
          spatial_audio_state: {
            enabled: true,
            placementMode: "manual",
            roomSize: 10,
            distance: 4,
            arcAngle: 90,
            manualPositions: {},
            updatedAt: Date.now(),
          },
        },
      }),
    );
    const stageStates = () =>
      runInDurableObject(
        meetingRoom(world.lounge),
        async (_instance, state) =>
          (await state.storage.list({ prefix: "spatialAudio:" })).size,
      );
    await until(async () => expect(await stageStates()).toBe(1));
    const rows = () =>
      runInDurableObject(
        env.VOICE_ROOM.get(env.VOICE_ROOM.idFromName(world.lounge.slug)),
        (_instance, state) =>
          Object.fromEntries(
            ["participants", "tracks"].map((table) => [
              table,
              [...state.storage.sql.exec(`SELECT * FROM ${table}`)].length,
            ]),
          ),
      );
    expect(await rows()).toEqual({ participants: 2, tracks: 1 });
    const mirrored = () =>
      runInDurableObject(
        env.MEETING_ROOM.get(env.MEETING_ROOM.idFromName("global-gateway")),
        (instance) =>
          (
            instance as unknown as {
              voiceChannelMembers: Map<string, unknown>;
            }
          ).voiceChannelMembers.has(world.lounge.channelId),
      );
    await until(async () => expect(await mirrored()).toBe(true));

    await deleteLounge(world);

    await expectEnded(joined, administrator);
    expect(joined.room.closed?.reason).toBe("This channel was deleted");
    await expectAlive(...both(stage));
    await until(async () => {
      expect(await rows()).toEqual({ participants: 0, tracks: 0 });
      expect(await mirrored()).toBe(false);
      expect(await stageStates()).toBe(0);
    });
    await runInDurableObject(
      meetingRoom(world.lounge),
      async (_instance, state) => {
        const roster = await state.storage.get<{ members: unknown[] }>(
          "vc:roster",
        );
        expect(roster?.members).toEqual([]);
      },
    );
  });

  it("ends a join with a ticket from before", async () => {
    const world = await seed();
    const issued = await tickets(world.lounge, world.member);
    await deleteLounge(world);
    // Held, so both sockets are in before the lookup answers.
    const watch = await watchAccessLookups(world.lounge, "hold");

    const late = await call(world.lounge, world.member, { issued });
    watch.released = true;

    await expectEnded(late);
  });
});

import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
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

// Losing a server (kick, ban, leave, deletion) ends the person's calls in
// its voice rooms, through the real route handlers, rooms and D1. Kova is
// faked at get-session: `Bearer <userId>` is that user.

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

// Each test opens up to ten sockets; room for a busy machine. A wait that
// succeeds returns at once.
const WAIT_MS = 10_000;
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

/**
 * Watches the room's membership lookups: counted, and failing or held on
 * request. Plain flags: a promise made here cannot be awaited in the room.
 */
async function watchMembershipLookups(
  room: Room,
  mode: "pass" | "fail" | "hold" = "pass",
) {
  const state = {
    lookups: 0,
    released: false,
    /** Per lookup: whether the room already held a session of that user. */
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
        if (!/FROM server_members WHERE server_id = \? AND user_id/.test(sql)) {
          return statement;
        }
        return {
          bind: (...binds: unknown[]) => ({
            first: async () => {
              state.lookups += 1;
              state.held.push(
                [...live.sessions.values()].some((s) => s.user_id === binds[1]),
              );
              if (mode === "fail") {
                throw new Error(`D1 is unavailable for ${String(binds[1])}`);
              }
              while (mode === "hold" && !state.released) {
                await new Promise((resolve) => setTimeout(resolve, 5));
              }
              return statement.bind(...binds).first();
            },
          }),
        };
      },
      batch: real.batch.bind(real),
    } as unknown as D1Database;
    live.env = { ...live.env, DB };
  });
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
  for (const stub of [...touched, gateway]) {
    await runInDurableObject(stub, () => {});
  }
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
    await vi.waitFor(() => expect(turn.calls).toBe(1));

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
      const watch = await watchMembershipLookups(world.lounge, "hold");

      const late = await call(world.lounge, world.member, { issued });
      watch.released = true;

      await expectEnded(late);
    },
  );

  it("looks up once, behind the join, and keeps a member", async () => {
    const world = await seed();
    const mate = await call(world.lounge, world.mate);
    const watch = await watchMembershipLookups(world.lounge, "hold");
    const from = mate.room.frames.length;

    // Ready and the join broadcast arrive while the lookup is still waiting.
    const joined = await call(world.lounge, world.member);
    const join = await received(mate.room, 15, from);
    expect(join.d.action).toBe("join");
    await vi.waitFor(() => expect(watch.lookups).toBe(1));
    watch.released = true;

    await expectAlive(...both(joined));
    expect(watch.lookups).toBe(1);
  });

  it("is kept when the membership lookup fails, logged without the user", async () => {
    const world = await seed();
    await lose(world);
    await watchMembershipLookups(world.lounge, "fail");
    const warn = vi.spyOn(console, "warn");

    const joined = await call(world.lounge, world.member);

    const line = await vi.waitFor(() => {
      const found = warn.mock.calls
        .map((args) => args.join(" "))
        .find((text) => text.includes("membership check failed"));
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
    const watch = await watchMembershipLookups(world.lounge, "hold");
    const joined = await call(world.lounge, world.member);
    await vi.waitFor(() => expect(watch.lookups).toBe(1));
    expect(watch.held).toEqual([true]);

    expect((await removals.kick(world)).status).toBeLessThan(300);

    await expectEnded(joined);
    watch.released = true;
  });

  it("is ended by the lookup when that kick's disconnect is missed", async () => {
    const world = await seed();
    const watch = await watchMembershipLookups(world.lounge, "hold");
    const joined = await call(world.lounge, world.member);
    await vi.waitFor(() => expect(watch.lookups).toBe(1));

    await lose(world);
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
    const watch = await watchMembershipLookups(world.lounge, "hold");

    const resumed = await resume(world.lounge, joined);

    await vi.waitFor(() => expect(watch.lookups).toBe(1));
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
    await vi.waitFor(() => expect(disconnect.asked).toBe(1));
    await run(
      `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
      world.server,
      world.member,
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

  it("keeps it when the membership lookup fails", async () => {
    const world = await seed();
    const standby = await call(world.lounge, world.member, { standby: true });
    await lose(world);
    const watch = await watchMembershipLookups(world.lounge, "fail");

    promote(standby);

    await vi.waitFor(() => expect(watch.lookups).toBe(1));
    await expectAlive(...both(standby));
  });

  it("announces a member's join without waiting for the lookup, and keeps it", async () => {
    const world = await seed();
    const mate = await call(world.lounge, world.mate);
    const standby = await call(world.lounge, world.member, { standby: true });
    const watch = await watchMembershipLookups(world.lounge, "hold");
    const from = mate.room.frames.length;

    promote(standby);

    const join = await received(mate.room, 15, from);
    expect(join.d.action).toBe("join");
    await vi.waitFor(() => expect(watch.lookups).toBe(1));
    watch.released = true;
    await expectAlive(...both(standby));
  });

  it("is looked up only once promoted", async () => {
    const world = await seed();
    const watch = await watchMembershipLookups(world.lounge);
    const standby = await call(world.lounge, world.member, { standby: true });
    await expectAlive(...both(standby));
    expect(watch.lookups).toBe(0);

    promote(standby);

    await vi.waitFor(() => expect(watch.lookups).toBe(1));
  });
});

describe("a DM call", () => {
  it("looks nothing up, joined, promoted or resumed", async () => {
    const world = await seed();
    const watch = await watchMembershipLookups(world.dm);
    const joined = await call(world.dm, world.member);
    const standby = await call(world.dm, world.mate, { standby: true });

    promote(standby);
    await drop(world.dm, joined);
    const resumed = await resume(world.dm, joined);

    await expectAlive(...both(resumed, standby));
    expect(watch.lookups).toBe(0);
  });
});

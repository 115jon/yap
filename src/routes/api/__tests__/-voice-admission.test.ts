// /api/voice/admission on the Effect edge: the real route with a D1 stand-in
// and test layers for Kova and the rate limiter. No module mocks.

import { Effect, Layer } from "effect";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import { createMockD1, type MockD1 } from "@/lib/__tests__/mock-d1";
import { PERMISSIONS } from "@/lib/permissions";
import { verifySocketTicket } from "@/lib/voice/socket-ticket";
import { issueVoiceMoveGrant } from "@/lib/voice/voice-move-grant";
import type { WorkerBindings } from "@/server/bindings";
import { Unauthenticated } from "@/server/errors";
import { KovaAuth } from "@/server/kova-auth";
import {
  logSlowAdmission,
  voiceAdmissionRoutes,
} from "@/server/routes/voice-admission";
import { kovaWithoutAppSessions, testServices } from "@/server/testing";
import { serveWithTiming } from "@/server/timing";
import {
  clearTurnCredentialCacheForTests,
  TURN_CREDENTIAL_CACHE_MS,
} from "../../../../realtime/meeting-room/turn-credentials";
import { verifyVoiceToken } from "../../../../realtime/voice-token";

const ticketSecret = "test-realtime-ticket-secret";
const callsSecret = "test-calls-secret";
const TOKEN = "Bearer good-token";
const ROOM = "voice-server-1-channel-1";

let env: Partial<WorkerBindings>;
let db: MockD1;
let kovaLookups = 0;

/** Kova that knows TOKEN as user-123, counting every session lookup. */
const countingAuth = Layer.succeed(
  KovaAuth,
  KovaAuth.of({
    ...kovaWithoutAppSessions,
    lookup: (headers) =>
      Effect.suspend(() => {
        kovaLookups += 1;
        return headers.authorization === TOKEN
          ? Effect.succeed({
              user: { id: "user-123" },
              session: { id: "session-user-123" },
            })
          : Effect.fail(new Unauthenticated());
      }),
  }),
);

function admit(body: unknown, headers: Record<string, string> = {}) {
  return voiceAdmissionRoutes(
    testServices({ auth: countingAuth, db, env }),
  ).POST({
    request: new Request("https://meet.test/api/voice/admission", {
      method: "POST",
      headers: { authorization: TOKEN, ...headers },
      body: JSON.stringify(body),
    }),
  });
}

const join = {
  channelId: "channel-1",
  serverId: "server-1",
  roomSlug: ROOM,
};

/** channel-1: a voice channel in server-1 that user-123 may see and join. */
function voiceChannel(
  permissions = PERMISSIONS.VIEW_CHANNELS | PERMISSIONS.CONNECT,
) {
  // resolveChannelAccess reads these in one D1 batch, so each is a result set.
  db.mockQuery("SELECT id, server_id, channel_type FROM channels", {
    results: [
      { id: "channel-1", server_id: "server-1", channel_type: "voice" },
    ],
  });
  db.mockQuery("r.is_default AS is_default", {
    results: [{ id: "role-everyone", permissions, is_default: 1 }],
  });
}

type AdmissionBody = {
  access_mode: string;
  room_slug: string;
  expires_at: number;
  participant_id?: string;
  room_ticket?: string;
  voice_ticket?: string;
  media?: {
    participant_id: string;
    voice_token: string;
    ice_servers: Array<{ urls: string[] }>;
  };
};

async function verify(
  ticket: string | undefined,
  audience: "room" | "voice",
  now: number,
) {
  if (!ticket) throw new Error(`Expected a ${audience} ticket`);
  return verifySocketTicket(ticket, ticketSecret, {
    accessMode: "authenticated",
    audience,
    now,
    roomSlug: ROOM,
  });
}

describe("voice admission route", () => {
  beforeEach(() => {
    env = {
      CALLS_APP_SECRET: callsSecret,
      REALTIME_TICKET_SECRET: ticketSecret,
    };
    db = createMockD1();
    kovaLookups = 0;
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("proves the user once and returns both tickets, the voice token and TURN", async () => {
    voiceChannel();
    const before = Date.now();
    const response = await admit(join);
    const body = (await response.json()) as AdmissionBody;

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Server-Timing")).toMatch(/admission;dur=/);
    // One Kova session check and one channel-access read for the whole join.
    expect(kovaLookups).toBe(1);
    // ...in a single D1 round trip: one batch, and nothing outside it.
    expect(db.batches).toEqual([4]);
    expect(db.calls).toHaveLength(4);
    expect(db.getCalls("r.is_default AS is_default")).toHaveLength(1);

    // Short-lived: both tickets expire 60 s after issue.
    expect(body.expires_at).toBeGreaterThanOrEqual(before + 60_000);
    expect(body.expires_at).toBeLessThanOrEqual(Date.now() + 60_000);

    const room = await verify(body.room_ticket, "room", body.expires_at - 1);
    const voice = await verify(body.voice_ticket, "voice", body.expires_at - 1);
    if (!room.ok || !voice.ok) throw new Error("Expected verified tickets");

    // Bound to the user, the room and the participant (the room nonce).
    expect(room.claims).toMatchObject({
      subject: "user-123",
      roomSlug: ROOM,
      serverId: "server-1",
      channelId: "channel-1",
      media: "issued",
    });
    expect(body.participant_id).toBe(room.claims.nonce);
    expect(voice.claims).toMatchObject({
      subject: "user-123",
      roomSlug: ROOM,
      participant: room.claims.nonce,
    });
    // Two single-use nonces: spending one never spends the other.
    expect(voice.claims.nonce).not.toBe(room.claims.nonce);

    expect(body.media?.participant_id).toBe(room.claims.nonce);
    expect(body.media?.ice_servers).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
    ]);
    await expect(
      verifyVoiceToken({
        token: body.media?.voice_token ?? "",
        participantId: room.claims.nonce,
        roomSlug: ROOM,
        secret: callsSecret,
        expectedSubject: "user-123",
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("issues tickets that stop verifying after 60 s", async () => {
    voiceChannel();
    const body = (await (await admit(join)).json()) as AdmissionBody;
    await expect(
      verify(body.room_ticket, "room", body.expires_at),
    ).resolves.toEqual({ ok: false, reason: "expired" });
    await expect(
      verify(body.voice_ticket, "voice", body.expires_at),
    ).resolves.toEqual({ ok: false, reason: "expired" });
    // Each is for its own socket only.
    await expect(
      verify(body.room_ticket, "voice", body.expires_at - 1),
    ).resolves.toEqual({ ok: false, reason: "audience_mismatch" });
  });

  it("gives a reconnect only the ticket it asks for, minting nothing", async () => {
    voiceChannel();
    const room = (await (
      await admit({ ...join, sockets: ["room"], media: false })
    ).json()) as AdmissionBody;
    expect(room.voice_ticket).toBeUndefined();
    expect(room.media).toBeUndefined();
    expect(room.participant_id).toBeUndefined();
    const roomTicket = await verify(
      room.room_ticket,
      "room",
      room.expires_at - 1,
    );
    expect(roomTicket).toMatchObject({ ok: true, claims: { media: "held" } });

    const participantId = "11111111-2222-3333-4444-555555555555";
    const voice = (await (
      await admit({ ...join, sockets: ["voice"], participantId })
    ).json()) as AdmissionBody;
    expect(voice.room_ticket).toBeUndefined();
    expect(voice.media).toBeUndefined();
    expect(voice.participant_id).toBe(participantId);
    await expect(
      verify(voice.voice_ticket, "voice", voice.expires_at - 1),
    ).resolves.toMatchObject({
      ok: true,
      claims: { participant: participantId },
    });
    expect(kovaLookups).toBe(2);
  });

  it.each([
    [{ sockets: [] }],
    [{ sockets: ["room", "room"] }],
    [{ sockets: ["global"] }],
    [{ sockets: "room" }],
    [{ media: "yes" }],
    [{ sockets: ["voice"], media: true }],
    [{ participantId: "11111111-2222-3333-4444-555555555555" }],
    [{ sockets: ["voice"], participantId: "short" }],
    [{ sockets: ["voice"], participantId: "has spaces in it" }],
  ])("refuses an invalid admission request %j", async (extra) => {
    voiceChannel();
    const response = await admit({ ...join, ...extra });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "INVALID_ADMISSION",
    });
    expect(kovaLookups).toBe(0);
  });

  it("refuses without CONNECT", async () => {
    voiceChannel(PERMISSIONS.VIEW_CHANNELS);
    const response = await admit(join);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: "CONNECT_DENIED",
    });
  });

  it("refuses a channel the user cannot see", async () => {
    const response = await admit(join);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "Channel not found or access denied",
    });
  });

  it("refuses a spoofed server and a text channel", async () => {
    voiceChannel();
    const spoofed = await admit({ ...join, serverId: "other-server" });
    expect(spoofed.status).toBe(403);
    await expect(spoofed.json()).resolves.toMatchObject({
      code: "SERVER_MISMATCH",
    });

    db.mockQuery("SELECT id, server_id, channel_type FROM channels", {
      results: [
        { id: "channel-1", server_id: "server-1", channel_type: "text" },
      ],
    });
    const text = await admit(join);
    expect(text.status).toBe(400);
    await expect(text.json()).resolves.toMatchObject({
      code: "SERVER_VOICE_REQUIRED",
    });
  });

  it("answers 401 when Kova finds no session", async () => {
    const response = await admit(join, { authorization: "Bearer expired" });
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("answers 503 when the sign-in deadline cuts off the bearer fallback", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementation(() => new Promise<Response>(() => {}));
    const auth = KovaAuth.layerWith({
      url: "https://kova.test",
      publishableKey: "pk_test",
      timeout: "50 millis",
      fetch,
    });
    const response = await voiceAdmissionRoutes(
      testServices({ auth, db, env }),
    ).POST({
      request: new Request("https://meet.test/api/voice/admission", {
        method: "POST",
        headers: { authorization: TOKEN, cookie: "stale=1" },
        body: JSON.stringify(join),
      }),
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(response.status).toBe(503);
  });

  it("fails closed without the ticket or media secret", async () => {
    voiceChannel();
    env = { REALTIME_TICKET_SECRET: ticketSecret };
    const noMedia = await admit(join);
    expect(noMedia.status).toBe(503);
    await expect(noMedia.json()).resolves.toMatchObject({
      code: "CALLS_APP_SECRET_MISSING",
    });
    // A reconnect that mints nothing does not need the media secret.
    const reconnect = await admit({ ...join, sockets: ["room"], media: false });
    expect(reconnect.status).toBe(200);

    env = {};
    const noTickets = await admit(join);
    expect(noTickets.status).toBe(503);
    await expect(noTickets.json()).resolves.toMatchObject({
      code: "REALTIME_TICKET_SECRET_MISSING",
    });
  });

  it("lets a move grant stand in for CONNECT, spent once per use", async () => {
    voiceChannel(PERMISSIONS.VIEW_CHANNELS);
    const live = new Map<string, string>([["user-123", "move-c"]]);
    const spent = new Set<string>();
    const gatewayCalls: Array<{ use: string }> = [];
    env = {
      ...env,
      MEETING_ROOM: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (_url: string, init: RequestInit) => {
            const use = JSON.parse(String(init.body)) as {
              user_id: string;
              jti: string;
              use: string;
            };
            gatewayCalls.push(use);
            const key = `${use.jti}:${use.use}`;
            const ok = live.get(use.user_id) === use.jti && !spent.has(key);
            if (ok) spent.add(key);
            return Response.json({ ok });
          },
        }),
      },
    } as unknown as Partial<WorkerBindings>;
    const moveGrant = await issueVoiceMoveGrant(
      {
        jti: "move-c",
        subject: "user-123",
        serverId: "server-1",
        channelId: "channel-1",
        expiresAt: Date.now() + 60_000,
      },
      ticketSecret,
    );

    // The join: one request, both tickets, one spend.
    const first = await admit({ ...join, moveGrant });
    expect(first.status).toBe(200);
    const body = (await first.json()) as AdmissionBody;
    expect(body.room_ticket).toBeDefined();
    expect(body.voice_ticket).toBeDefined();
    expect(gatewayCalls).toEqual([
      expect.objectContaining({ jti: "move-c", use: "room" }),
    ]);

    // A voice reconnect spends the voice use once; then the grant is spent.
    const voice = await admit({ ...join, sockets: ["voice"], moveGrant });
    expect(voice.status).toBe(200);
    for (const again of [
      { ...join, moveGrant },
      { ...join, sockets: ["voice"], moveGrant },
    ]) {
      const refused = await admit(again);
      expect(refused.status).toBe(403);
      await expect(refused.json()).resolves.toMatchObject({
        code: "CONNECT_DENIED",
      });
    }
  });

  it("admits a public demo room for this browser's demo session", async () => {
    const response = await voiceAdmissionRoutes(
      testServices({ auth: countingAuth, db, env }),
    ).POST({
      request: new Request("https://meet.test/api/voice/admission", {
        method: "POST",
        headers: { origin: "https://meet.test" },
        body: JSON.stringify({ roomSlug: "demo-room" }),
      }),
    });
    const body = (await response.json()) as AdmissionBody;
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toBeTruthy();
    expect(body.access_mode).toBe("public-demo");
    expect(kovaLookups).toBe(0);
    const room = await verifySocketTicket(
      body.room_ticket ?? "",
      ticketSecret,
      {
        accessMode: "public-demo",
        audience: "room",
        now: body.expires_at - 1,
        roomSlug: "demo-room",
      },
    );
    expect(room).toMatchObject({ ok: true, claims: { media: "issued" } });
    expect(body.media?.participant_id).toBe(room.ok ? room.claims.nonce : "");
  });
  it("refuses cross-origin and reserved-slug public-demo requests", async () => {
    const demo = (origin: string, roomSlug: string) =>
      voiceAdmissionRoutes(testServices({ auth: countingAuth, db, env })).POST({
        request: new Request("https://meet.test/api/voice/admission", {
          method: "POST",
          headers: { origin },
          body: JSON.stringify({ roomSlug }),
        }),
      });

    const crossOrigin = await demo("https://attacker.test", "public-room");
    const reservedSlug = await demo(
      "https://meet.test",
      "voice-server-channel",
    );

    await expect(crossOrigin.json()).resolves.toMatchObject({
      code: "DEMO_ORIGIN_NOT_ALLOWED",
    });
    await expect(reservedSlug.json()).resolves.toMatchObject({
      code: "DEMO_ROOM_NOT_ALLOWED",
    });
  });
});

describe("voice admission: a direct call", () => {
  type Read = "access" | "room" | "block";
  const call = {
    channelId: "dm-1",
    roomSlug: "dm-call-user-123-user-456",
    media: false,
  };
  const noAccess = { error: "Channel not found or access denied" };
  const never = new Promise<void>(() => {});
  let started: Read[];
  /** A read waits for its promise before it answers. */
  let held: Partial<Record<Read, Promise<void>>>;
  let failing: Read | null;
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);

  function gate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { opened, open };
  }

  /** Lets everything that can run, run (an unhandled rejection included). */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  function dmChannel({ member = true, recipients = ["user-123", "user-456"] }) {
    db.mockQuery("SELECT id, server_id, channel_type FROM channels", {
      results: [{ id: "dm-1", server_id: null, channel_type: "dm" }],
    });
    db.mockQuery("SELECT 1 AS present FROM dm_recipients", {
      results: member ? [{ present: 1 }] : [],
    });
    db.mockQuery("SELECT user_id FROM dm_recipients", {
      results: recipients.map((user_id) => ({ user_id })),
    });
  }

  beforeEach(() => {
    env = {
      CALLS_APP_SECRET: callsSecret,
      REALTIME_TICKET_SECRET: ticketSecret,
    };
    db = createMockD1();
    started = [];
    held = {};
    failing = null;
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const read = async (name: Read) => {
      started.push(name);
      await held[name];
      if (failing === name) throw new Error("D1 unavailable");
    };
    const { prepare, batch } = db;
    db.prepare = (sql) => {
      const statement = prepare(sql);
      const name = sql.includes("SELECT user_id FROM dm_recipients")
        ? "room"
        : sql.includes("FROM relationships")
          ? "block"
          : null;
      if (name) {
        const { all } = statement;
        statement.all = async () => {
          await read(name);
          return all();
        };
      }
      return statement;
    };
    db.batch = async (statements) => {
      await read("access");
      return batch(statements);
    };
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    vi.restoreAllMocks();
  });

  it.each(["access", "room"] as const)(
    "reads access and the room together, then the block (%s last)",
    async (last) => {
      dmChannel({});
      const gates = { access: gate(), room: gate() };
      held = { access: gates.access.opened, room: gates.room.opened };
      const pending = admit(call);
      await settle();
      expect(started).toEqual(["access", "room"]);

      gates[last === "access" ? "room" : "access"].open();
      await settle();
      expect(started).toHaveLength(2);
      gates[last].open();

      const response = await pending;
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        access_mode: "authenticated",
        room_slug: call.roomSlug,
      });
      expect(started[2]).toBe("block");
      expect(started).toHaveLength(3);
    },
  );

  it.each<[string, () => void]>([
    ["the room is theirs", () => {}],
    ["the room read fails", () => void (failing = "room")],
    ["the room read never answers", () => void (held.room = never)],
    ["the access read fails", () => void (failing = "access")],
  ])("refuses without access, whatever the room: %s", async (_, arrange) => {
    dmChannel({ member: false });
    arrange();

    const response = await admit(call);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual(noAccess);
    expect(started).toEqual(["access", "room"]);
  });

  it("leaves no unhandled rejection when the room read fails first", async () => {
    dmChannel({ member: false });
    const access = gate();
    held.access = access.opened;
    failing = "room";
    const pending = admit(call);
    await settle();
    access.open();

    expect((await pending).status).toBe(403);
    await settle();
    expect(started).toEqual(["access", "room"]);
    expect(unhandled).toEqual([]);
  });

  it.each<Read>(["room", "block"])(
    "fails when access is fine and the %s read fails",
    async (name) => {
      dmChannel({});
      failing = name;

      const response = await admit(call);

      expect(response.status).toBe(500);
      expect(started.includes("block")).toBe(name === "block");
      await settle();
      expect(unhandled).toEqual([]);
    },
  );

  it.each([
    ["another pair's", ["user-123", "user-789"]],
    ["one without them", ["user-456", "user-789"]],
    ["a group's", ["user-123", "user-456", "user-789"]],
  ])("refuses a room that is %s", async (_, recipients) => {
    dmChannel({ recipients });

    const response = await admit(call);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      ...noAccess,
      code: "ROOM_NOT_ALLOWED",
    });
    expect(started).not.toContain("block");
  });

  it.each(["user-123", "user-456"])(
    "refuses the call when %s blocked the other",
    async (blocker) => {
      dmChannel({});
      db.mockQuery("FROM relationships", { results: [{ user_id: blocker }] });

      const response = await admit(call);

      expect(response.status).toBe(403);
      expect(started).toContain("block");
      await expect(response.json()).resolves.toMatchObject({
        error:
          blocker === "user-123"
            ? "You blocked this user. Unblock to call."
            : "You can't call this user.",
      });
    },
  );

  it("reads no room for a server voice channel", async () => {
    voiceChannel();
    expect((await admit(join)).status).toBe(200);
    expect(started).toEqual(["access"]);
  });

  it("reads nothing before the user is known", async () => {
    dmChannel({});
    const response = await admit(call, { authorization: "Bearer expired" });
    expect(response.status).toBe(401);
    expect(started).toEqual([]);
  });
});

describe("voice admission: slow requests and TURN", () => {
  const STUN = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
  const URL_ = "https://meet.test/api/voice/admission";
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    env = {
      CALLS_APP_SECRET: callsSecret,
      REALTIME_TICKET_SECRET: ticketSecret,
      TURN_TOKEN_ID: "turn-key",
      TURN_TOKEN_SECRET: "turn-secret",
    };
    db = createMockD1();
    voiceChannel();
    clearTurnCredentialCacheForTests();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The lines' own clock follows the fake one.
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** The lines about a slow admission, in order. */
  const slowLines = () =>
    warn.mock.calls
      .map(([line]) => String(line))
      .filter((line) => /still open|slow request ended/.test(line));

  const turnAnswer = (username: string) =>
    Response.json({
      iceServers: [
        {
          urls: ["turn:one.example:3478?transport=udp"],
          username,
          credential: "credential",
        },
      ],
    });

  /** A call that never answers, and a promise for when it is made. */
  function neverAnswers() {
    let asked!: () => void;
    const firstCall = new Promise<void>((resolve) => (asked = resolve));
    const call = vi.fn(() => {
      asked();
      return new Promise<Response>(() => {});
    });
    return { call, firstCall };
  }

  const usernames = async (response: Response) =>
    (
      (await response.json()) as {
        media: { ice_servers: Array<{ username?: string }> };
      }
    ).media.ice_servers.map((server) => server.username);

  it("writes no line for a fast join and leaves no timer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => turnAnswer("user-1")),
    );

    const response = await admit(join);

    expect(response.status).toBe(200);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(slowLines()).toEqual([]);
  });

  it("names the TURN step at 2 s, then says how the join ended", async () => {
    const turn = neverAnswers();
    vi.stubGlobal("fetch", turn.call);
    const pending = admit(join);
    await turn.firstCall;

    await vi.advanceTimersByTimeAsync(1_999);
    expect(slowLines()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(slowLines()).toHaveLength(1);
    expect(slowLines()[0]).toMatch(
      /^\[voice-admission\] still open after 2000 ms, open: turn \{/,
    );
    expect(slowLines()[0]).not.toMatch(/user-123|channel-1|server-1|Bearer/);

    await vi.advanceTimersByTimeAsync(1_000);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as AdmissionBody).media?.ice_servers,
    ).toEqual(STUN);
    expect(slowLines()).toHaveLength(2);
    expect(slowLines()[1]).toMatch(
      /slow request ended: status 200 at 3000 ms$/,
    );
    // Ended between the two looks: the later one never comes.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(slowLines()).toHaveLength(2);
  });

  /** A join whose body arrives only when `finish` is called. */
  function joinWithBodyHeld(payload: unknown) {
    let finish!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        finish = () => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)));
          controller.close();
        };
      },
    });
    const pending = voiceAdmissionRoutes(
      testServices({ auth: countingAuth, db, env }),
    ).POST({
      request: new Request(URL_, {
        method: "POST",
        headers: { authorization: TOKEN },
        body,
        duplex: "half",
      } as RequestInit),
    });
    return { pending, finish };
  }

  it("names a request body that never ends in both lines, with no end line", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => turnAnswer("user-1")),
    );
    const { pending, finish } = joinWithBodyHeld(join);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(slowLines()).toEqual([
      expect.stringContaining("still open after 2000 ms, open: body {"),
      expect.stringContaining("still open after 7500 ms, open: body {"),
    ]);

    finish();
    expect((await pending).status).toBe(200);
    expect(slowLines()).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  /** A moved user's join whose grant spend never answers. */
  async function movedJoinNeverSpent() {
    db = createMockD1();
    voiceChannel(PERMISSIONS.VIEW_CHANNELS);
    const spend = neverAnswers();
    env = {
      ...env,
      MEETING_ROOM: {
        idFromName: (name: string) => name,
        get: () => ({ fetch: spend.call }),
      },
    } as unknown as Partial<WorkerBindings>;
    const moveGrant = await issueVoiceMoveGrant(
      {
        jti: "move-c",
        subject: "user-123",
        serverId: "server-1",
        channelId: "channel-1",
        expiresAt: Date.now() + 60_000,
      },
      ticketSecret,
    );
    return { payload: { ...join, moveGrant }, spend };
  }

  it("names the same step in both lines when a join is stuck there", async () => {
    const { payload, spend } = await movedJoinNeverSpent();

    void admit(payload);
    await spend.firstCall;
    await vi.advanceTimersByTimeAsync(7_499);
    expect(slowLines()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(slowLines()).toEqual([
      expect.stringContaining("still open after 2000 ms, open: do {"),
      expect.stringContaining("still open after 7500 ms, open: do {"),
    ]);
  });

  it("names the step open at each line when a join has moved on", async () => {
    const { payload, spend } = await movedJoinNeverSpent();
    const { finish } = joinWithBodyHeld(payload);

    await vi.advanceTimersByTimeAsync(2_000);
    finish();
    await spend.firstCall;
    await vi.advanceTimersByTimeAsync(5_500);

    expect(slowLines()).toEqual([
      expect.stringContaining("still open after 2000 ms, open: body {"),
      expect.stringContaining("still open after 7500 ms, open: do {"),
    ]);
  });

  it("reads the collector of the Worker entry, as in production", async () => {
    const turn = neverAnswers();
    vi.stubGlobal("fetch", turn.call);
    const request = new Request(URL_, {
      method: "POST",
      headers: { authorization: TOKEN },
      body: JSON.stringify(join),
    });
    // The entry has the request 500 ms before the route's handler does.
    const served = serveWithTiming(request, async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return voiceAdmissionRoutes(
        testServices({ auth: countingAuth, db, env }),
      ).POST({ request });
    });

    await vi.advanceTimersByTimeAsync(500);
    await turn.firstCall;
    await vi.advanceTimersByTimeAsync(2_000);
    // Timed from the handler, with the entry's numbers.
    expect(slowLines()).toEqual([
      expect.stringMatching(
        /still open after 2000 ms, open: turn \{.*"totalMs":2500/,
      ),
    ]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect((await served).headers.get("Server-Timing")).toContain("turn;dur=");
  });

  it("clears the timer when the answer throws", async () => {
    await expect(
      logSlowAdmission(new Request(URL_), async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(slowLines()).toEqual([]);
  });

  it("says a slow request that threw did so", async () => {
    const answer = logSlowAdmission(
      new Request(URL_),
      () =>
        new Promise<Response>((_resolve, reject) => {
          setTimeout(() => reject(new Error("boom")), 2_500);
        }),
    );
    const rejected = expect(answer).rejects.toThrow("boom");
    await vi.advanceTimersByTimeAsync(2_500);
    await rejected;

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(slowLines()).toEqual([
      expect.stringContaining("open: none open {"),
      expect.stringMatching(/slow request ended: threw at 2500 ms$/),
    ]);
  });

  it("does not hold a join on another join's unanswered TURN request", async () => {
    const first = neverAnswers();
    const turnFetch = vi
      .fn()
      .mockImplementationOnce(first.call)
      .mockImplementation(async () => turnAnswer("user-2"));
    vi.stubGlobal("fetch", turnFetch);
    const stuck = admit(join);
    await first.firstCall;

    // No time passes: the second join asks for itself.
    expect(await usernames(await admit(join))).toEqual(["user-2"]);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(await usernames(await stuck)).toEqual(["user-2"]);
  });

  it("keeps a join's TURN servers when the API fails", async () => {
    const turnFetch = vi
      .fn()
      .mockImplementationOnce(async () => turnAnswer("user-1"))
      .mockImplementation(async () => new Response("no", { status: 503 }));
    vi.stubGlobal("fetch", turnFetch);
    await admit(join);

    vi.setSystemTime(Date.now() + TURN_CREDENTIAL_CACHE_MS);
    expect(await usernames(await admit(join))).toEqual(["user-1"]);
  });
});

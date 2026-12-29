// /api/bootstrap on the Effect edge: the real route and edge with test layers
// for Kova and the database. Two reads are checked. The route reads in two D1
// round trips; there the services' own statements and parsing run over a
// scripted database, and what is checked is how many round trips it takes,
// which server and channel open, and what the second one is told by the
// first. When a batch fails the route reads one service at a time; there the
// data services answer from fixtures (each has its own tests), and what is
// checked is the one auth check, which part carries which service's answer,
// and that a failure of the profile read is that endpoint's own answer.

import { Effect, Layer } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readMe: vi.fn(),
  fetchUserServers: vi.fn(),
  fetchVisibleChannels: vi.fn(),
  fetchServerMembers: vi.fn(),
  listMessages: vi.fn(),
  listNotifications: vi.fn(),
  listNotificationSettings: vi.fn(),
  listDMs: vi.fn(),
  listRelationships: vi.fn(),
  fetchReadStates: vi.fn(),
}));

// The reads that go one service at a time are replaced; the statements and
// parsing the two-trip read is made of are the real ones.
vi.mock("@/routes/api/users/me", () => ({ readMe: mocks.readMe }));
vi.mock("@/services/boot-reads.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/boot-reads.service")>()),
  fetchUserServers: mocks.fetchUserServers,
  fetchVisibleChannels: mocks.fetchVisibleChannels,
  fetchServerMembers: mocks.fetchServerMembers,
}));
vi.mock("@/services/message.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/message.service")>()),
  listMessages: mocks.listMessages,
}));
vi.mock("@/services/notification.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/notification.service")>()),
  listNotifications: mocks.listNotifications,
}));
vi.mock("@/services/notification-settings.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/notification-settings.service")
  >()),
  listNotificationSettings: mocks.listNotificationSettings,
}));
vi.mock("@/services/social.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/social.service")>()),
  listDMs: mocks.listDMs,
  listRelationships: mocks.listRelationships,
}));
vi.mock("@/services/user.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/user.service")>()),
  fetchReadStates: mocks.fetchReadStates,
}));

import { createMockD1 } from "@/lib/__tests__/mock-d1";
import { bootstrapRoutes, firstTextChannel } from "@/server/routes/bootstrap";
import { KovaAuth } from "@/server/kova-auth";
import { memoryAuth, testServices } from "@/server/testing";

const TOKEN = "Bearer good-token";
const SESSIONS = { [TOKEN]: "user-1" };

function request(query = ""): Request {
  return new Request(`https://meet.test/api/bootstrap${query}`, {
    headers: { authorization: TOKEN },
  });
}

/** A database whose batches all fail: the route reads one service at a time. */
function failingBatches() {
  const db = createMockD1();
  db.batch = async () => {
    throw new Error("no such column");
  };
  return db;
}

function routes(db: ReturnType<typeof createMockD1> = failingBatches()) {
  return bootstrapRoutes(
    testServices({ auth: memoryAuth(SESSIONS), db: db as never }),
  );
}

const CHANNELS = {
  categories: [
    { id: "cat-b", rank: 2 },
    { id: "cat-a", rank: 1 },
  ],
  channels: [
    { id: "voice-1", channel_type: "voice", category_id: null, position: 0 },
    { id: "late", channel_type: "text", category_id: "cat-b", position: 0 },
    { id: "second", channel_type: "text", category_id: "cat-a", position: 1 },
    { id: "first", channel_type: "text", category_id: "cat-a", position: 0 },
  ],
};

/** The parts of an answer the tests read. */
interface BootBody {
  notifySettings: { server_time: unknown };
  servers: unknown[];
  channelsByServer: Record<string, unknown>;
  active?: {
    serverId: string;
    channelId: string | null;
    messages: unknown;
  };
}

async function bodyOf(res: Response): Promise<BootBody> {
  // SAFETY: the route's own JSON, read for the fields BootBody names.
  return (await res.json()) as BootBody;
}

const PAGE = {
  messages: [{ id: "m1" }],
  hasMoreBefore: true,
  hasMoreAfter: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readMe.mockResolvedValue({ id: "user-1", username: "alice" });
  mocks.fetchUserServers.mockResolvedValue([
    { id: "srv-1", name: "One" },
    { id: "srv-2", name: "Two" },
  ]);
  mocks.fetchVisibleChannels.mockResolvedValue({ ...CHANNELS, isMember: true });
  mocks.fetchServerMembers.mockResolvedValue([{ user: { id: "user-1" } }]);
  mocks.listMessages.mockResolvedValue({ ...PAGE, mode: "latest" });
  mocks.listNotifications.mockResolvedValue({
    notifications: [],
    unread_count: 0,
  });
  mocks.listNotificationSettings.mockResolvedValue([]);
  mocks.listDMs.mockResolvedValue([{ id: "dm-1" }]);
  mocks.listRelationships.mockResolvedValue([{ type: 1 }]);
  mocks.fetchReadStates.mockResolvedValue({
    read_states: [],
    last_messages: [],
  });
});

describe("GET /api/bootstrap, when a batch fails and each service is read apart", () => {
  it("answers every part with its endpoint's body, and opens the first server", async () => {
    const res = await routes().GET({ request: request() });

    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body).toMatchObject({
      me: { id: "user-1", username: "alice" },
      servers: [{ id: "srv-1" }, { id: "srv-2" }],
      readStates: { read_states: [], last_messages: [] },
      notifications: { notifications: [], unread_count: 0 },
      dms: [{ id: "dm-1" }],
      friends: [{ type: 1 }],
      notifySettings: { settings: [] },
      channelsByServer: { "srv-1": CHANNELS, "srv-2": CHANNELS },
      active: {
        serverId: "srv-1",
        channelId: "first",
        channels: CHANNELS,
        members: [{ user: { id: "user-1" } }],
        messages: PAGE,
      },
    });
    expect(typeof body.notifySettings.server_time).toBe("string");
  });

  it("asks for what the individual endpoints ask for", async () => {
    await routes().GET({ request: request() });

    expect(mocks.listNotifications).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      { limit: 100, unreadOnly: true },
    );
    expect(mocks.listMessages).toHaveBeenCalledWith(
      expect.anything(),
      "first",
      "user-1",
      { limit: 50 },
    );
    expect(mocks.fetchVisibleChannels).toHaveBeenCalledWith(
      expect.anything(),
      "srv-1",
      "user-1",
    );
  });

  it("checks the session once, however many parts it answers", async () => {
    const lookup = vi.fn();
    const counting = Layer.effect(
      KovaAuth,
      Effect.gen(function* () {
        const real = yield* KovaAuth;
        return KovaAuth.of({
          ...real,
          // Counted when the lookup runs, not when it is built.
          lookup: (headers) =>
            Effect.suspend(() => {
              lookup();
              return real.lookup(headers);
            }),
        });
      }),
    ).pipe(Layer.provide(memoryAuth(SESSIONS)));

    const res = await bootstrapRoutes(
      testServices({ auth: counting, db: failingBatches() as never }),
    ).GET({ request: request() });

    expect(res.status).toBe(200);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("answers every server's tree, reading each once", async () => {
    const trees: Record<string, unknown> = {
      "srv-1": CHANNELS,
      "srv-2": { categories: [], channels: [CHANNELS.channels[2]] },
    };
    mocks.fetchVisibleChannels.mockImplementation(
      async (_db: unknown, serverId: string) => ({
        ...(trees[serverId] as object),
        isMember: true,
      }),
    );

    const res = await routes().GET({ request: request("?server=srv-2") });

    const body = await bodyOf(res);
    expect(body.channelsByServer).toEqual(trees);
    expect(body.active?.serverId).toBe("srv-2");
    expect(
      mocks.fetchVisibleChannels.mock.calls.map((c) => c[1]).sort(),
    ).toEqual(["srv-1", "srv-2"]);
  });

  it("leaves a server with no visible channel out of channelsByServer", async () => {
    mocks.fetchVisibleChannels.mockImplementation(
      async (_db: unknown, serverId: string) =>
        serverId === "srv-2"
          ? { categories: [{ id: "x" }], channels: [], isMember: true }
          : { ...CHANNELS, isMember: true },
    );

    const res = await routes().GET({ request: request() });

    expect(Object.keys((await bodyOf(res)).channelsByServer)).toEqual([
      "srv-1",
    ]);
  });

  it("opens the server named by ?server= and the channel named by ?channel=", async () => {
    const res = await routes().GET({
      request: request("?server=srv-2&channel=second"),
    });

    const body = await bodyOf(res);
    expect(body.active?.serverId).toBe("srv-2");
    expect(body.active?.channelId).toBe("second");
    expect(mocks.listMessages).toHaveBeenCalledWith(
      expect.anything(),
      "second",
      "user-1",
      { limit: 50 },
    );
  });

  it("opens the first text channel when ?channel= is not a text channel it can see", async () => {
    for (const channel of ["voice-1", "nope"]) {
      const res = await routes().GET({
        request: request(`?channel=${channel}`),
      });
      expect((await bodyOf(res)).active?.channelId).toBe("first");
    }
  });

  it("opens the first server when ?server= names one the caller is not in", async () => {
    const res = await routes().GET({ request: request("?server=elsewhere") });

    expect((await bodyOf(res)).active?.serverId).toBe("srv-1");
  });

  it("leaves active out when the tree read says the caller left", async () => {
    mocks.fetchVisibleChannels.mockResolvedValue({
      categories: [],
      channels: [],
      isMember: false,
    });

    const res = await routes().GET({ request: request() });

    const body = await bodyOf(res);
    expect(body.active).toBeUndefined();
    expect(body.servers).toHaveLength(2);
    expect(mocks.fetchServerMembers).not.toHaveBeenCalled();
  });

  it("leaves active out for a user in no server", async () => {
    mocks.fetchUserServers.mockResolvedValue([]);

    const res = await routes().GET({ request: request() });

    const body = await bodyOf(res);
    expect(body.active).toBeUndefined();
    expect(body.servers).toEqual([]);
    expect(body.channelsByServer).toEqual({});
    expect(mocks.fetchVisibleChannels).not.toHaveBeenCalled();
  });

  it("answers messages null when the server has no text channel", async () => {
    mocks.fetchVisibleChannels.mockResolvedValue({
      categories: [],
      channels: [CHANNELS.channels[0]],
      isMember: true,
    });

    const res = await routes().GET({ request: request() });

    const body = await bodyOf(res);
    expect(body.active?.channelId).toBeNull();
    expect(body.active?.messages).toBeNull();
    expect(mocks.listMessages).not.toHaveBeenCalled();
  });

  it("answers the profile read's own response when there is no profile", async () => {
    mocks.readMe.mockResolvedValue(
      Response.json({ error: "User profile not found." }, { status: 404 }),
    );

    const res = await routes().GET({ request: request() });

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: "User profile not found.",
    });
  });

  it("answers 401 Unauthorized when there is no session", async () => {
    const res = await routes().GET({
      request: new Request("https://meet.test/api/bootstrap"),
    });

    expect(res.status).toBe(401);
    expect(mocks.fetchUserServers).not.toHaveBeenCalled();
  });
});

describe("GET /api/bootstrap in two round trips", () => {
  const SERVER_1 = { id: "srv-1", name: "One", created_at: "2026-01-01" };
  const SERVER_2 = { id: "srv-2", name: "Two", created_at: "2026-01-02" };
  const everyone = (server: string) => ({
    server_id: server,
    id: `${server}-everyone`,
    permissions: 256,
    position: 0,
    is_default: 1,
  });
  const category = (server: string, id: string, rank: number) => ({
    id,
    server_id: server,
    name: id,
    rank,
  });
  const channel = (
    server: string,
    id: string,
    type: string,
    categoryId: string,
    position: number,
  ) => ({
    id,
    server_id: server,
    name: id,
    channel_type: type,
    category_id: categoryId,
    position,
  });
  const messageRow = (id: string, channelId: string) => ({
    id,
    channel_id: channelId,
    author_id: "user-1",
    content: `text of ${id}`,
    reply_to_id: null,
    is_pinned: 0,
    created_at: "2026-02-01T10:00:00.000Z",
    updated_at: null,
    author_username: "alice",
    author_display_name: null,
    author_avatar_url: null,
    author_avatar_display: null,
    embeds: "[]",
    reply_count: 0,
  });

  interface TwoTripBody {
    me: unknown;
    servers: Array<{ id: string }>;
    dms: unknown;
    friends: unknown;
    notifySettings: { settings: unknown };
    channelsByServer: Record<string, { channels: Array<{ id: string }> }>;
    active?: {
      serverId: string;
      channelId: string | null;
      members: unknown;
      messages: unknown;
    };
  }

  /** A database that answers every statement of both batches. */
  function scriptedDb(options: { servers?: unknown[] } = {}) {
    const servers = options.servers ?? [SERVER_1, SERVER_2];
    const db = createMockD1();
    db.mockQuery("FROM users WHERE id = ?", {
      results: [{ id: "user-1", username: "alice", created_at: "2026-01-01" }],
    });
    db.mockQuery("SELECT s.* FROM servers s", { results: servers });
    db.mockQuery("SELECT cat.* FROM server_members", {
      results: servers.length
        ? [
            category("srv-1", "cat-1", 0),
            category("srv-2", "cat-2a", 0),
            category("srv-2", "cat-2b", 1),
          ]
        : [],
    });
    db.mockQuery("SELECT ch.* FROM server_members", {
      results: servers.length
        ? [
            channel("srv-1", "one-voice", "voice", "cat-1", 0),
            channel("srv-1", "one-general", "text", "cat-1", 1),
            channel("srv-1", "one-staff", "text", "cat-1", 2),
            channel("srv-2", "two-first", "text", "cat-2a", 0),
            channel("srv-2", "two-second", "text", "cat-2b", 1),
          ]
        : [],
    });
    db.mockQuery("SELECT sm.server_id AS server_id, r.id", {
      results: servers.length ? [everyone("srv-1"), everyone("srv-2")] : [],
    });
    // `one-staff` is hidden from @everyone.
    db.mockQuery("SELECT c.server_id AS server_id, co.channel_id", {
      results: servers.length
        ? [
            {
              server_id: "srv-1",
              channel_id: "one-staff",
              target_id: "srv-1-everyone",
              target_type: "role",
              allow: 0,
              deny: 256,
            },
          ]
        : [],
    });
    db.mockQuery(/GROUP BY n\.channel_id/, {
      results: [
        { channel_id: "one-general", unread: 2 },
        { channel_id: "one-staff", unread: 5 },
        { channel_id: "dm-1", unread: 1 },
        { channel_id: "other-dm", unread: 7 },
      ],
    });
    db.mockQuery("FROM dm_recipients WHERE user_id = ?", {
      results: [{ channel_id: "dm-1" }],
    });
    db.mockQuery(/FROM dm_recipients me/, {
      results: [
        {
          id: "dm-1",
          name: null,
          channel_type: "dm",
          created_at: "2026-01-05",
          other_user_id: "friend",
          other_username: "bob",
        },
      ],
    });
    db.mockQuery("FROM relationships r", {
      results: [{ target_user_id: "friend", type: 0, username: "bob" }],
    });
    db.mockQuery("FROM notification_settings", { results: [] });
    db.mockQuery(/FROM notifications n\s+LEFT JOIN users/, {
      results: [
        { id: "n1", type: "mention", channel_id: "one-general", is_read: 0 },
      ],
    });
    db.mockQuery("sm.user_id,", {
      results: [
        {
          user_id: "user-1",
          username: "alice",
          status: "offline",
          roles_json: "[]",
        },
        {
          user_id: "user-2",
          username: "bob",
          status: "offline",
          roles_json: "[]",
        },
      ],
    });
    db.mockQuery("(SELECT COUNT(*) FROM messages r", {
      results: [messageRow("m1", "one-general")],
    });
    return db;
  }

  beforeEach(() => {
    // The profile comes from what the first batch read, as the real one does.
    mocks.readMe.mockImplementation(
      async (
        _request: Request,
        _db: unknown,
        _userId: string,
        load: () => Promise<{ profile: unknown }>,
      ) => (await load()).profile,
    );
  });

  async function boot(query = "", db = scriptedDb()) {
    const res = await routes(db).GET({ request: request(query) });
    // SAFETY: the route's own JSON, read for the fields TwoTripBody names.
    return { res, db, body: (await res.json()) as TwoTripBody };
  }

  it("answers every part from two batches, and reads no service on its own", async () => {
    const { res, db, body } = await boot();

    expect(res.status).toBe(200);
    expect(db.batches).toHaveLength(2);
    expect(db.batches[0]).toBeGreaterThan(db.batches[1]);
    expect(body.me).toMatchObject({ id: "user-1", username: "alice" });
    expect(body.servers.map((server) => server.id)).toEqual(["srv-1", "srv-2"]);
    expect(body.dms).toMatchObject([{ id: "dm-1", name: "bob" }]);
    expect(body.friends).toMatchObject([{ user: { username: "bob" } }]);
    expect(body.notifySettings.settings).toEqual([]);
    expect(body.active).toMatchObject({
      serverId: "srv-1",
      channelId: "one-general",
      messages: { messages: [{ id: "m1" }], hasMoreBefore: false },
    });
    expect(body.active?.members).toMatchObject([
      { user: { id: "user-1", status: "offline" } },
      { user: { id: "user-2", status: "online" } },
    ]);
    for (const read of [
      mocks.fetchUserServers,
      mocks.fetchVisibleChannels,
      mocks.fetchServerMembers,
      mocks.listMessages,
      mocks.listNotifications,
      mocks.listNotificationSettings,
      mocks.listDMs,
      mocks.listRelationships,
      mocks.fetchReadStates,
    ]) {
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("times the two round trips as boot1 and boot2 in Server-Timing", async () => {
    const { res } = await boot();

    expect(res.headers.get("server-timing")).toMatch(
      /boot1;dur=[\d.]+, boot2;dur=[\d.]+, total;dur=/,
    );
  });

  it("answers each server's tree with the hidden channel left out", async () => {
    const { body } = await boot();

    expect(body.channelsByServer["srv-1"].channels.map((c) => c.id)).toEqual([
      "one-voice",
      "one-general",
    ]);
    expect(body.channelsByServer["srv-2"].channels.map((c) => c.id)).toEqual([
      "two-first",
      "two-second",
    ]);
  });

  it("asks for the notifications of the channels the first batch showed readable", async () => {
    const { db } = await boot();

    const [page] = db.getCalls(/FROM notifications n\s+LEFT JOIN users/);
    // Every channel the caller can read (the open ones of both servers and
    // the caller's DM); not the hidden channel or a DM of someone else's.
    expect(JSON.parse(page.bindings[3] as string).sort()).toEqual([
      "dm-1",
      "one-general",
      "one-voice",
      "two-first",
      "two-second",
    ]);
    expect(page.bindings[4]).toBe(100);
  });

  it("opens the server and channel named by the query, reading that server's members and page", async () => {
    const { body, db } = await boot("?server=srv-2&channel=two-second");

    expect(body.active).toMatchObject({
      serverId: "srv-2",
      channelId: "two-second",
    });
    expect(db.getCalls("sm.user_id,")[0].bindings).toEqual(["srv-2"]);
    expect(db.getCalls("(SELECT COUNT(*) FROM messages r")[0].bindings[0]).toBe(
      "two-second",
    );
    expect(db.batches).toHaveLength(2);
  });

  it("opens the first text channel when the one asked for is the hidden one", async () => {
    const { body } = await boot("?channel=one-staff");

    expect(body.active?.channelId).toBe("one-general");
  });

  it("still takes two batches, and opens nothing, for a user in no server", async () => {
    const { body, db } = await boot("", scriptedDb({ servers: [] }));

    expect(db.batches).toHaveLength(2);
    expect(body.active).toBeUndefined();
    expect(body.servers).toEqual([]);
    expect(body.channelsByServer).toEqual({});
    expect(db.getCalls("sm.user_id,")).toHaveLength(0);
  });

  it("reads one service at a time when the first batch fails", async () => {
    const db = scriptedDb();
    const batch = db.batch.bind(db);
    let calls = 0;
    db.batch = async (statements) => {
      calls += 1;
      if (calls === 1) throw new Error("no such column");
      return batch(statements);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.fetchUserServers.mockResolvedValue([{ id: "srv-1" }]);
    mocks.fetchVisibleChannels.mockResolvedValue({
      ...CHANNELS,
      isMember: true,
    });
    mocks.fetchServerMembers.mockResolvedValue([]);
    mocks.listMessages.mockResolvedValue({ ...PAGE, mode: "latest" });
    mocks.listNotifications.mockResolvedValue({
      notifications: [],
      unread_count: 0,
    });
    mocks.listNotificationSettings.mockResolvedValue([]);
    mocks.listDMs.mockResolvedValue([]);
    mocks.listRelationships.mockResolvedValue([]);
    mocks.fetchReadStates.mockResolvedValue({
      read_states: [],
      last_messages: [],
    });
    mocks.readMe.mockResolvedValue({ id: "user-1" });

    const res = await routes(db).GET({ request: request() });

    expect(res.status).toBe(200);
    expect(mocks.fetchUserServers).toHaveBeenCalledTimes(1);
    expect(mocks.listNotifications).toHaveBeenCalledTimes(1);
    expect((await bodyOf(res)).servers).toEqual([{ id: "srv-1" }]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("does not read again, nor write again, when a batch fails for any other reason", async () => {
    const db = scriptedDb();
    db.batch = async () => {
      throw new Error("D1_ERROR: network connection lost");
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await routes(db).GET({ request: request() });

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(mocks.readMe).not.toHaveBeenCalled();
    expect(mocks.fetchUserServers).not.toHaveBeenCalled();
    expect(mocks.listNotifications).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not read apart when the profile read (which writes) fails for any other reason", async () => {
    mocks.readMe.mockRejectedValue(new Error("D1_ERROR: timed out"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await routes(scriptedDb()).GET({ request: request() });

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(mocks.readMe).toHaveBeenCalledTimes(1);
    expect(mocks.fetchUserServers).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("answers the profile read's own response when there is no profile", async () => {
    mocks.readMe.mockResolvedValue(
      Response.json({ error: "User profile not found." }, { status: 404 }),
    );

    const { res } = await boot();

    expect(res.status).toBe(404);
  });
});

describe("firstTextChannel", () => {
  it("orders by category rank, with no category first, then position", () => {
    expect(firstTextChannel(CHANNELS)).toBe("first");
    expect(
      firstTextChannel({
        categories: CHANNELS.categories,
        channels: [
          ...CHANNELS.channels,
          { id: "bare", channel_type: "text", category_id: null, position: 5 },
        ],
      }),
    ).toBe("bare");
  });

  it("is undefined without a text channel", () => {
    expect(firstTextChannel({ categories: [], channels: [] })).toBeUndefined();
  });
});

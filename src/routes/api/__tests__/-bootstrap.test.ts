// /api/bootstrap on the Effect edge: the real route and edge with test layers
// for Kova and the database. The data services answer from fixtures (each has
// its own tests); what is checked here is the one auth check, which part
// carries which service's answer, which server and channel open, and that a
// failure of the profile read is that endpoint's own answer.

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

vi.mock("@/routes/api/users/me", () => ({ readMe: mocks.readMe }));
vi.mock("@/services/boot-reads.service", () => ({
  fetchUserServers: mocks.fetchUserServers,
  fetchVisibleChannels: mocks.fetchVisibleChannels,
  fetchServerMembers: mocks.fetchServerMembers,
}));
vi.mock("@/services/message.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/message.service")>()),
  listMessages: mocks.listMessages,
}));
vi.mock("@/services/notification.service", () => ({
  listNotifications: mocks.listNotifications,
}));
vi.mock("@/services/notification-settings.service", () => ({
  listNotificationSettings: mocks.listNotificationSettings,
}));
vi.mock("@/services/social.service", () => ({
  listDMs: mocks.listDMs,
  listRelationships: mocks.listRelationships,
}));
vi.mock("@/services/user.service", () => ({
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

function routes() {
  return bootstrapRoutes(
    testServices({ auth: memoryAuth(SESSIONS), db: createMockD1() }),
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

describe("GET /api/bootstrap", () => {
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
      testServices({ auth: counting, db: createMockD1() }),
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

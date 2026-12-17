// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatReducer, initialState, type ChatState } from "@/lib/chat-reducer";
import { readBootstrapPayload } from "@/lib/bootstrap-payload";
import { resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";

// The real api client and auth record run, so a 401 goes through its session
// recovery.

const recovery = vi.hoisted(() => ({
  recoverAppSession: vi.fn<(token: string | null) => Promise<string | null>>(
    async () => null,
  ),
  state: "active" as "active" | "unverified" | "signed-out",
  listeners: new Set<() => void>(),
}));

vi.mock("@/lib/app-session-recovery", async () => {
  const auth = await import("@/lib/auth-state");
  const { getStoredKovaAuthSessionToken } = await import("@/lib/desktop-auth");
  // As the real ones: the bearer this tab holds, for the account it was sent
  // for, while the app session is active.
  const isActiveSessionProof = (proof: {
    token: string;
    account: AbortSignal;
  }) =>
    recovery.state === "active" &&
    auth.accountIsCurrent(proof.account) &&
    proof.token === getStoredKovaAuthSessionToken();
  return {
    noteVerifiedAppSession: vi.fn(async () => undefined),
    captureActiveSessionProof: (token: string) => {
      const proof = { token, account: auth.accountSignal() };
      return isActiveSessionProof(proof) ? proof : undefined;
    },
    isActiveSessionProof,
    recoverAppSession: recovery.recoverAppSession,
    getAppSessionState: () => recovery.state,
    subscribeAppSessionState: (listener: () => void) => {
      recovery.listeners.add(listener);
      return () => recovery.listeners.delete(listener);
    },
  };
});

vi.mock("@/lib/platform", () => ({
  apiUrl: (path: string) => `https://meet.test${path}`,
}));

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: null,
}));

vi.mock("@/lib/console-logger", () => ({
  clog: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("./useMediaSafetySettingsStore", () => ({
  useMediaSafetySettingsStore: {
    getState: () => ({ hydrateSettings: vi.fn(), setCurrentUser: vi.fn() }),
  },
}));

vi.mock("./useSoundSettingsStore", () => ({
  useSoundSettingsStore: {
    getState: () => ({ hydrateFromBackend: vi.fn() }),
  },
}));

import { createChatActions } from "./chat-actions";

const channel = (id: string, serverId: string) => ({
  id,
  server_id: serverId,
  name: id,
  channel_type: "text",
  position: 0,
  created_at: "2026-12-01T00:00:00.000Z",
});

function bootBody() {
  return {
    me: {
      id: "user-1",
      username: "jon",
      display_name: "Jon",
      avatar_url: null,
      theme_sync_enabled: 0,
      media_content_filter: "standard",
      status: "idle",
      custom_status: "heads down",
      sound_settings: {},
    },
    servers: [
      { id: "server-1", name: "One" },
      { id: "server-2", name: "Two" },
    ],
    readStates: {
      read_states: [
        { channel_id: "channel-1", last_read_at: "2026-12-01T00:00:00.000Z" },
      ],
      last_messages: [
        {
          channel_id: "channel-1",
          last_message_at: "2026-12-02T00:00:00.000Z",
        },
      ],
    },
    notifications: { notifications: [], unread_count: 0 },
    dms: [
      { id: "dm-1", name: "dm", recipient: { id: "user-2", username: "pal" } },
    ],
    friends: [
      {
        user: { id: "user-2", username: "pal" },
        type: 1,
        created_at: "2026-12-01T00:00:00.000Z",
      },
    ],
    notifySettings: {
      settings: [
        {
          target_type: "server",
          target_id: "server-2",
          level: null,
          muted: 1,
          muted_until: null,
        },
      ],
      server_time: "2026-12-12T00:00:00.000Z",
    },
    channelsByServer: {
      "server-1": {
        channels: [channel("channel-1", "server-1")],
        categories: [],
      },
      "server-2": {
        channels: [channel("channel-2", "server-2")],
        categories: [],
      },
    },
    active: {
      serverId: "server-1",
      channelId: "channel-1",
      channels: {
        channels: [channel("channel-1", "server-1")],
        categories: [],
      },
      members: [{ user: { id: "user-1", username: "jon" }, role: 2 }],
      messages: {
        messages: [
          {
            id: "message-1",
            channel_id: "channel-1",
            author_id: "user-2",
            content: "hello",
            created_at: "2026-12-02T00:00:00.000Z",
          },
        ],
        hasMoreBefore: false,
        hasMoreAfter: false,
      },
    },
  };
}

/** What each endpoint of the one-by-one load answers with. */
const FAN_OUT = new Map<string, unknown>([
  ["/api/users/me", bootBody().me],
  ["/api/servers", bootBody().servers],
  ["/api/read-states", bootBody().readStates],
  ["/api/notification-settings", bootBody().notifySettings],
  ["/api/presence", { status: "idle", custom_status: "heads down" }],
  ["/api/dms", bootBody().dms],
  ["/api/friends", bootBody().friends],
  ["/api/notifications", { notifications: [], unread_count: 0 }],
]);

/** The endpoints the bootstrap stands in for. */
const REPLACED = [
  "/api/users/me",
  "/api/servers",
  "/api/read-states",
  "/api/notification-settings",
  "/api/presence",
  "/api/dms",
  "/api/friends",
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

let requested: Array<{ path: string; auth: string | null }> = [];
let bootstrapAnswers: Array<() => Response | Promise<Response>> = [];

function paths() {
  return requested.map((request) => request.path);
}

function setup() {
  let state: ChatState = { ...initialState };
  const actions = createChatActions(
    () => state,
    (action) => {
      state = chatReducer(state, action);
    },
  );
  return { actions, state: () => state };
}

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  await acceptExplicitSignIn("test-token", "user-1");
  requested = [];
  bootstrapAnswers = [];
  recovery.state = "active";
  recovery.listeners.clear();
  recovery.recoverAppSession.mockReset();
  recovery.recoverAppSession.mockResolvedValue(null);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      requested.push({
        path: url.pathname,
        auth: headers.get("Authorization"),
      });
      if (url.pathname === "/api/bootstrap") {
        const answer = bootstrapAnswers.shift();
        if (!answer) throw new Error("unexpected bootstrap request");
        return answer();
      }
      if (FAN_OUT.has(url.pathname)) return json(FAN_OUT.get(url.pathname));
      return json({ error: "not found" }, 404);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("bootstrapChat from /api/bootstrap", () => {
  it("verifies theme identity only after bootstrap succeeds in the current generation", async () => {
    const { actions } = setup();
    const response = Promise.withResolvers<Response>();
    bootstrapAnswers.push(() => response.promise);
    const options = {
      expectedUserId: "user-1",
      startup: { serverId: null, channelId: null },
    };
    const bootstrap = actions.bootstrapChat(options);

    expect(actions.getVerifiedBootstrapSession("user-1")).toBeUndefined();
    response.resolve(json(bootBody()));
    await bootstrap;
    const verified = actions.getVerifiedBootstrapSession("user-1")?.signal;
    expect(verified?.aborted).toBe(false);

    const staleResponse = Promise.withResolvers<Response>();
    bootstrapAnswers.push(() => staleResponse.promise);
    const staleBootstrap = actions.bootstrapChat(options);
    actions.resetReadStateTracking("user-2");
    staleResponse.resolve(json(bootBody()));
    await staleBootstrap;
    expect(actions.getVerifiedBootstrapSession("user-1")).toBeUndefined();
    expect(verified?.aborted).toBe(true);
  });

  it("drops the verified session at once when the app session leaves active", async () => {
    const { actions } = setup();
    bootstrapAnswers.push(() => json(bootBody()));
    await actions.bootstrapChat({
      expectedUserId: "user-1",
      startup: { serverId: null, channelId: null },
    });
    const verified = actions.peekVerifiedBootstrapSession("user-1");
    expect(verified).toBeDefined();
    const heard = vi.fn();
    actions.subscribeVerifiedBootstrap(heard);

    recovery.state = "unverified";
    for (const listener of [...recovery.listeners]) listener();

    // Whatever waits on the verification (warm voice standby, held theme
    // writes) hears it is gone now, not on its next read.
    expect(heard).toHaveBeenCalled();
    expect(verified?.signal.aborted).toBe(true);
    recovery.state = "active";
    expect(actions.peekVerifiedBootstrapSession("user-1")).toBeUndefined();
  });

  it("starts a new verification when the same user returns in a later generation", async () => {
    const { actions } = setup();
    const response = Promise.withResolvers<Response>();
    bootstrapAnswers.push(
      () => response.promise,
      () => json(bootBody()),
    );
    const options = {
      expectedUserId: "user-1",
      startup: { serverId: null, channelId: null },
    };
    const first = actions.bootstrapChat(options);
    actions.resetReadStateTracking("user-2");
    const second = actions.bootstrapChat(options);
    response.resolve(json(bootBody()));
    await Promise.all([first, second]);

    expect(paths().filter((path) => path === "/api/bootstrap")).toHaveLength(2);
    expect(actions.getVerifiedBootstrapSession("user-1")?.signal.aborted).toBe(
      false,
    );
  });

  it("seeds every store from one request and calls none of the endpoints it replaces", async () => {
    bootstrapAnswers.push(() => json(bootBody()));
    const { actions, state } = setup();

    await actions.bootstrapChat({
      expectedUserId: "user-1",
      startup: { serverId: "server-1", channelId: "channel-1" },
    });

    const fetchMock = vi.mocked(fetch);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://meet.test/api/bootstrap?server=server-1&channel=channel-1",
    );
    // The inbox is the only part it does not carry.
    expect(paths()).toEqual(["/api/bootstrap", "/api/notifications"]);

    const s = state();
    expect(s.user).toMatchObject({
      id: "user-1",
      username: "jon",
      status: "idle",
      custom_status: "heads down",
    });
    expect(s.servers.map((server) => server.id)).toEqual([
      "server-1",
      "server-2",
    ]);
    expect(s.channelsLoadedByServerId).toEqual({
      "server-1": true,
      "server-2": true,
    });
    expect(s.channelsByServerId["server-2"]?.map((c) => c.id)).toEqual([
      "channel-2",
    ]);
    expect(s.membersLoadedByServerId).toEqual({ "server-1": true });
    expect(s.membersByServerId["server-1"]).toHaveLength(1);
    expect(s.messagesLoadedByChannelId).toEqual({ "channel-1": true });
    expect(s.messagesByChannelId["channel-1"]?.map((m) => m.id)).toEqual([
      "message-1",
    ]);
    expect(s.messageHasMoreBeforeByChannelId["channel-1"]).toBe(false);
    expect(s.readStates["channel-1"]).toBe("2026-12-01T00:00:00.000Z");
    expect(s.lastMessageAt["channel-1"]).toBe("2026-12-02T00:00:00.000Z");
    expect(s.dmChannels.map((dm) => dm.id)).toEqual(["dm-1"]);
    expect(s.relationships).toHaveLength(1);
    expect(Object.values(s.notificationSettings)).toEqual([
      expect.objectContaining({ target_id: "server-2", muted: true }),
    ]);

    // What opens next reads the cache, not the network.
    await actions.loadChannels("server-1");
    await actions.loadChannels("server-2");
    await actions.loadMembers("server-1");
    expect(paths()).toEqual(["/api/bootstrap", "/api/notifications"]);
    for (const path of REPLACED) expect(paths()).not.toContain(path);
  });

  it("leaves the page and members alone when the app opens somewhere else", async () => {
    bootstrapAnswers.push(() => json(bootBody()));
    const { actions, state } = setup();

    await actions.bootstrapChat({
      expectedUserId: "user-1",
      includeNotifications: false,
      startup: { serverId: "@me", channelId: null },
    });

    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toBe(
      "https://meet.test/api/bootstrap",
    );
    expect(paths()).toEqual(["/api/bootstrap"]);
    expect(state().channelsLoadedByServerId["server-1"]).toBe(true);
    expect(state().membersLoadedByServerId).toEqual({});
    expect(state().messagesLoadedByChannelId).toEqual({});
    expect(state().dmChannels).toHaveLength(1);
  });

  it("does not use the bootstrap without a startup place (reconnects)", async () => {
    const { actions } = setup();

    await actions.bootstrapChat({ expectedUserId: "user-1" });

    expect(paths()).not.toContain("/api/bootstrap");
    expect(paths()).toEqual(expect.arrayContaining(REPLACED));
  });

  it.each([
    ["a 5xx", () => json({ error: "boom" }, 503)],
    ["a 404", () => json({ error: "not found" }, 404)],
    [
      "a network failure",
      () => Promise.reject(new TypeError("Failed to fetch")),
    ],
  ])("falls back to the one-by-one load on %s", async (_label, answer) => {
    bootstrapAnswers.push(answer);
    const { actions, state } = setup();

    await actions.bootstrapChat({
      expectedUserId: "user-1",
      startup: { serverId: "server-1", channelId: "channel-1" },
    });

    expect(paths()[0]).toBe("/api/bootstrap");
    expect(paths()).toEqual(
      expect.arrayContaining([...REPLACED, "/api/notifications"]),
    );
    expect(paths().filter((p) => p === "/api/bootstrap")).toHaveLength(1);
    expect(state().user?.id).toBe("user-1");
    expect(state().servers).toHaveLength(2);
    expect(recovery.recoverAppSession).not.toHaveBeenCalled();
  });

  it.each([
    ["a body that is not an object", () => "nope"],
    [
      "a profile with no id",
      () => ({ ...bootBody(), me: { username: "jon" } }),
    ],
    ["servers that are not a list", () => ({ ...bootBody(), servers: {} })],
    [
      "a malformed open server",
      () => ({ ...bootBody(), active: { serverId: "server-1" } }),
    ],
    [
      "a read state with no channel",
      () => ({
        ...bootBody(),
        readStates: {
          read_states: [{ last_read_at: "2026-12-01T00:00:00.000Z" }],
          last_messages: [],
        },
      }),
    ],
  ])("falls back on %s", async (_label, body) => {
    bootstrapAnswers.push(() => json(body()));
    const { actions, state } = setup();

    await actions.bootstrapChat({
      expectedUserId: "user-1",
      startup: { serverId: "server-1", channelId: "channel-1" },
    });

    expect(paths()).toEqual(
      expect.arrayContaining(["/api/bootstrap", ...REPLACED]),
    );
    expect(state().servers).toHaveLength(2);
    // The fan-out never fetches a channel's page; nothing seeded one.
    expect(state().messagesLoadedByChannelId).toEqual({});
  });

  it("sends a 401 through session recovery and retries with the fresh token", async () => {
    bootstrapAnswers.push(
      () => json({ error: "Unauthorized" }, 401),
      () => json(bootBody()),
    );
    // Recovery takes the fresh bearer into the record, for the same user.
    recovery.recoverAppSession.mockImplementation(async () => {
      await acceptExplicitSignIn("fresh-token", "user-1");
      return "fresh-token";
    });
    const { actions, state } = setup();

    await actions.bootstrapChat({
      expectedUserId: "user-1",
      includeNotifications: false,
      startup: { serverId: "server-1", channelId: "channel-1" },
    });

    expect(recovery.recoverAppSession).toHaveBeenCalledWith("test-token");
    expect(requested).toEqual([
      { path: "/api/bootstrap", auth: "Bearer test-token" },
      { path: "/api/bootstrap", auth: "Bearer fresh-token" },
    ]);
    expect(state().servers).toHaveLength(2);
    expect(state().messagesLoadedByChannelId).toEqual({ "channel-1": true });
  });

  it("does not fall back when the session cannot be recovered", async () => {
    bootstrapAnswers.push(() => json({ error: "Unauthorized" }, 401));
    const { actions, state } = setup();

    await actions.bootstrapChat({
      expectedUserId: "user-1",
      startup: { serverId: "server-1", channelId: "channel-1" },
    });

    expect(recovery.recoverAppSession).toHaveBeenCalledOnce();
    expect(paths()).toEqual(["/api/bootstrap"]);
    expect(state().servers).toEqual([]);
  });
});

describe("readBootstrapPayload", () => {
  it("accepts an open server with no text channel", () => {
    const body = bootBody();
    const read = readBootstrapPayload({
      ...body,
      active: { ...body.active, channelId: null, messages: null },
    });
    expect(read?.active).toMatchObject({ channelId: null, messages: null });
  });

  it("accepts a body with no open server", () => {
    const { active: _active, ...body } = bootBody();
    expect(readBootstrapPayload(body)).toBeDefined();
    expect(readBootstrapPayload(body)?.active).toBeUndefined();
  });

  it("rejects a channel tree that is not one", () => {
    expect(
      readBootstrapPayload({
        ...bootBody(),
        channelsByServer: { "server-1": { channels: "nope" } },
      }),
    ).toBeUndefined();
  });
});

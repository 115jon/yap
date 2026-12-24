import { initialState, chatReducer, type ChatState } from "@/lib/chat-reducer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChatActions } from "./chat-actions";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  apiDelete: vi.fn(),
  apiGet: mocks.apiGet,
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
  apiPut: mocks.apiPut,
}));

vi.mock("./useMediaSafetySettingsStore", () => ({
  useMediaSafetySettingsStore: {
    getState: () => ({
      hydrateSettings: vi.fn(),
      setCurrentUser: vi.fn(),
    }),
  },
}));

vi.mock("./useSoundSettingsStore", () => ({
  useSoundSettingsStore: {
    getState: () => ({
      hydrateFromBackend: vi.fn(),
    }),
  },
}));

describe("chat actions read-state writes", () => {
  beforeEach(() => {
    mocks.apiGet.mockReset();
    mocks.apiPut.mockReset();
    mocks.apiGet.mockResolvedValue([]);
    mocks.apiPut.mockResolvedValue({});
  });

  it("does not write the same channel read state repeatedly", () => {
    let state: ChatState = {
      ...initialState,
      lastMessageAt: { "channel-1": "2026-07-16T00:00:00.000Z" },
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    actions.markChannelRead("channel-1");
    actions.markChannelRead("channel-1");

    expect(mocks.apiPut).toHaveBeenCalledTimes(1);
  });

  it("writes again when a newer message arrives", async () => {
    let state: ChatState = {
      ...initialState,
      lastMessageAt: { "channel-1": "2026-07-16T00:00:00.000Z" },
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    actions.markChannelRead("channel-1");
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    state = {
      ...state,
      lastMessageAt: { "channel-1": "2026-12-31T00:00:00.000Z" },
    };
    actions.markChannelRead("channel-1");

    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
  });

  it("allows a retry after a failed write", async () => {
    mocks.apiPut.mockRejectedValueOnce(new Error("offline"));
    let state: ChatState = {
      ...initialState,
      lastMessageAt: { "channel-1": "2026-07-16T00:00:00.000Z" },
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    actions.markChannelRead("channel-1");
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    actions.markChannelRead("channel-1");

    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
  });

  it("coalesces a newer message while a write is pending", async () => {
    let resolvePut!: () => void;
    mocks.apiPut.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePut = resolve;
        }),
    );
    let state: ChatState = {
      ...initialState,
      lastMessageAt: { "channel-1": "2026-07-16T00:00:00.000Z" },
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    actions.markChannelRead("channel-1");
    state = {
      ...state,
      lastMessageAt: { "channel-1": "2026-12-31T00:00:00.000Z" },
    };
    actions.markChannelRead("channel-1");
    expect(mocks.apiPut).toHaveBeenCalledTimes(1);

    resolvePut();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
  });

  it("ignores an older message response after a newer request completes", async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    mocks.apiGet
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    let state: ChatState = {
      ...initialState,
      activeChannelId: "channel-1",
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    const first = actions.loadMessages("channel-1");
    const second = actions.loadMessages("channel-1");

    resolveSecond({
      messages: [{ id: "new", created_at: "2026-07-16T00:00:02.000Z" }],
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
    await second;

    resolveFirst({
      messages: [{ id: "old", created_at: "2026-07-16T00:00:01.000Z" }],
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
    await first;

    expect(state.messages.map((message) => message.id)).toEqual(["new"]);
  });

  const loads = [
    ["loadMessages", ["channel-1", "cursor"]],
    ["loadMessagesAround", ["channel-1", "msg-1"]],
    ["loadMessagesAfter", ["channel-1", "cursor"]],
  ] as const;

  /** The answer of a load whose request fails. */
  function failedLoad(
    name: (typeof loads)[number][0],
    args: readonly [string, string],
    signal?: AbortSignal,
  ) {
    mocks.apiGet.mockRejectedValueOnce(new Error("offline"));
    let state: ChatState = { ...initialState, activeChannelId: "channel-1" };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );
    return actions[name](...args, { signal });
  }

  it.each(loads)("%s says that it failed", async (name, args) => {
    expect(await failedLoad(name, args)).toMatchObject({ failed: true });
  });

  it.each(loads)("%s does not call an abort a failure", async (name, args) => {
    const aborted = await failedLoad(name, args, AbortSignal.abort());
    expect(aborted.failed).toBeFalsy();
  });

  it.each(loads)(
    "%s, overtaken, says its failure is stale",
    async (name, pair) => {
      const args: readonly [string, string] = pair;
      mocks.apiGet
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce([]);
      let state: ChatState = { ...initialState, activeChannelId: "channel-1" };
      const actions = createChatActions(
        () => state,
        (action) => {
          state = chatReducer(state, action);
        },
      );
      const overtaken = actions[name](...args);
      await actions[name](...args);
      expect(await overtaken).toMatchObject({ stale: true });
    },
  );

  it("defers non-critical bootstrap requests", async () => {
    const requestedUrls: string[] = [];
    mocks.apiGet.mockImplementation((url: string) => {
      requestedUrls.push(url);
      if (url === "/api/users/me") {
        return Promise.resolve({
          id: "user-1",
          username: "user",
          display_name: "User",
          media_content_filter: "standard",
          theme_sync_enabled: 0,
        });
      }
      if (url === "/api/read-states") {
        return Promise.resolve({ read_states: [], last_messages: [] });
      }
      if (url === "/api/notifications") {
        return Promise.resolve({ notifications: [], unread_count: 0 });
      }
      return Promise.resolve([]);
    });

    let state: ChatState = {
      ...initialState,
      user: { id: "user-1" } as ChatState["user"],
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    await actions.bootstrapChat({
      expectedUserId: "user-1",
      deferNonCritical: true,
    });

    // Mutes are critical: they decide which unread badges show.
    expect(requestedUrls).toEqual([
      "/api/users/me",
      "/api/servers",
      "/api/read-states",
      "/api/notification-settings",
    ]);

    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(requestedUrls).toEqual(
      expect.arrayContaining([
        "/api/presence",
        "/api/dms",
        "/api/friends",
        "/api/notifications",
      ]),
    );
  });

  it("keeps the profile's shown connections on the current user", async () => {
    mocks.apiGet.mockImplementation((url: string) =>
      url === "/api/users/me"
        ? Promise.resolve({
            id: "user-1",
            username: "user",
            media_content_filter: "standard",
            theme_sync_enabled: 0,
            dm_permission: "nobody",
            connections: [
              {
                provider: "steam",
                display_name: "Gordon",
                profile_url:
                  "https://steamcommunity.com/profiles/76561197960287930",
                avatar_url: null,
              },
              { provider: "myspace", display_name: "Tom" },
              "junk",
            ],
          })
        : Promise.resolve([]),
    );
    let state: ChatState = {
      ...initialState,
      user: { id: "user-1" } as ChatState["user"],
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    expect(await actions.loadCurrentUser("user-1")).toBe(true);
    // "Who can DM you" comes from the account, so the picker shows it.
    expect(state.user?.dm_permission).toBe("nobody");
    expect(state.user?.connections).toEqual([
      {
        provider: "steam",
        display_name: "Gordon",
        profile_url: "https://steamcommunity.com/profiles/76561197960287930",
        avatar_url: null,
      },
    ]);
  });

  it("keeps the saved Share my activity setting after a load", async () => {
    const load = async (
      served: boolean | undefined,
      before: boolean | undefined,
    ) => {
      mocks.apiGet.mockImplementation((url: string) =>
        url === "/api/users/me"
          ? Promise.resolve({
              id: "user-1",
              username: "user",
              media_content_filter: "standard",
              theme_sync_enabled: 0,
              share_activity: served,
            })
          : Promise.resolve([]),
      );
      let state: ChatState = {
        ...initialState,
        user: { id: "user-1", username: "user", share_activity: before },
      };
      const actions = createChatActions(
        () => state,
        (action) => {
          state = chatReducer(state, action);
        },
      );
      expect(await actions.loadCurrentUser("user-1")).toBe(true);
      return state.user?.share_activity;
    };

    // SET_USER replaces the user, so the field has to be carried through
    // or the toggle falls back to its default after every reload.
    expect(await load(false, undefined)).toBe(false);
    expect(await load(true, false)).toBe(true);
    // A server that predates the setting leaves what the client already has.
    expect(await load(undefined, false)).toBe(false);
  });

  it("retries first-load AUTH_REQUIRED until the bearer lands", async () => {
    vi.useFakeTimers();
    const requestedUrls: string[] = [];
    let serverAttempts = 0;
    const authRequired = Object.assign(new Error("Authentication required"), {
      code: "AUTH_REQUIRED",
      status: 401,
    });
    mocks.apiGet.mockImplementation((url: string) => {
      requestedUrls.push(url);
      if (url === "/api/users/me") {
        return Promise.resolve({
          id: "user-1",
          username: "user",
          display_name: "User",
          media_content_filter: "standard",
          theme_sync_enabled: 0,
        });
      }
      if (url === "/api/servers") {
        serverAttempts += 1;
        if (serverAttempts === 1) return Promise.reject(authRequired);
        return Promise.resolve([{ id: "server-1", name: "Predator Island" }]);
      }
      if (url === "/api/read-states") {
        return Promise.resolve({ read_states: [], last_messages: [] });
      }
      return Promise.resolve([]);
    });

    let state: ChatState = {
      ...initialState,
      user: { id: "user-1" } as ChatState["user"],
    };
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
      },
    );

    const bootstrap = actions.bootstrapChat({ expectedUserId: "user-1" });
    await vi.advanceTimersByTimeAsync(250);
    await bootstrap;

    expect(serverAttempts).toBe(2);
    expect(state.servers).toEqual([
      { id: "server-1", name: "Predator Island" },
    ]);
    vi.useRealTimers();
  });
});

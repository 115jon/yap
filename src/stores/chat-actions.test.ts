import { resetAuthStateForTests } from "@/lib/auth-state";
import { initialState, chatReducer, type ChatState } from "@/lib/chat-reducer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChatActions } from "./chat-actions";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiPatch: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  apiDelete: vi.fn(),
  apiGet: mocks.apiGet,
  apiPatch: mocks.apiPatch,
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
    mocks.apiPatch.mockReset();
    mocks.apiGet.mockResolvedValue([]);
    mocks.apiPut.mockResolvedValue({});
  });

  function held() {
    const channel = "channel-1";
    const time = (n: number) =>
      new Date(Date.UTC(2026, 11, 20, 12, 0, n)).toISOString();
    let state: ChatState = {
      ...initialState,
      readStates: { [channel]: time(0) },
      lastMessageAt: { [channel]: time(1) },
    };
    const changes: string[] = [];
    const actions = createChatActions(
      () => state,
      (action) => {
        state = chatReducer(state, action);
        if (action.type === "UPDATE_READ_STATE") changes.push(action.timestamp);
      },
    );
    actions.resetReadStateTracking("reader");
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    mocks.apiPut
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const read = (n: number) => actions.markChannelRead(channel, time(n));
    const current = () => state.readStates[channel];
    const receive = (n: number) => actions.receiveReadState(channel, time(n));
    read(1);
    return {
      channel,
      time,
      read,
      current,
      first,
      second,
      actions,
      receive,
      changes,
    };
  }

  const drained = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it("advances all 20 local reads while sending only the first and newest", async () => {
    const { read, time, current, first, second } = held();
    for (let n = 2; n <= 20; n++) read(n);
    read(15);
    expect.soft(current()).toBe(time(20));
    expect(mocks.apiPut).toHaveBeenCalledOnce();
    first.resolve({});
    await drained();
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
    second.resolve({});
    await drained();
    read(20);
    expect(current()).toBe(time(20));
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    "rolls a failed follow-up back to the last confirmation (first succeeded: %s)",
    async (success) => {
      const { read, time, current, first, second, changes } = held();
      read(4);
      expect.soft(current()).toBe(time(4));
      if (success) first.resolve({ last_read_at: time(2) });
      else first.reject(new Error("offline"));
      await drained();
      expect.soft(changes).toEqual([time(1), time(4)]);
      expect(mocks.apiPut).toHaveBeenCalledTimes(2);
      second.reject(new Error("offline"));
      await drained();
      expect(current()).toBe(time(success ? 2 : 0));
      read(4);
      expect(mocks.apiPut).toHaveBeenCalledTimes(3);
    },
  );

  it("keeps a newer read from another device when the held request fails", async () => {
    const { read, receive, current, time, first } = held();
    read(2);
    receive(4);
    first.reject(new Error("offline"));
    await drained();
    expect(current()).toBe(time(4));
    expect(mocks.apiPut).toHaveBeenCalledOnce();
  });

  it("keeps an intermediate acknowledgement as the rollback point", async () => {
    const { read, receive, current, time, first, second } = held();
    read(5);
    receive(3);
    expect(current()).toBe(time(5));
    first.resolve({ last_read_at: time(2) });
    await drained();
    expect(current()).toBe(time(5));
    second.reject(new Error("offline"));
    await drained();
    expect(current()).toBe(time(3));
  });

  it("ignores an older PUT echo after a newer confirmation while queued", async () => {
    const { read, receive, current, time, first, second } = held();
    read(5);
    receive(3);
    receive(2);
    expect.soft(current()).toBe(time(5));
    first.resolve({ last_read_at: time(2) });
    await drained();
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
    second.reject(new Error("offline"));
    await drained();
    expect(current()).toBe(time(3));
  });

  it("does not let an older send confirmation undo another device's read", async () => {
    const { read, receive, current, time, first } = held();
    receive(6);
    read(4);
    expect.soft(current()).toBe(time(6));
    first.resolve({ last_read_at: time(2) });
    await drained();
    expect(current()).toBe(time(6));
    expect(mocks.apiPut).toHaveBeenCalledOnce();
  });

  it("still accepts a lower untagged mark outside a held PUT", async () => {
    const { first, receive, current, time } = held();
    first.resolve({ last_read_at: time(3) });
    await drained();
    receive(1);
    expect(current()).toBe(time(1));
  });

  it("waits for both mark-unread requests before a new read", async () => {
    const { channel, actions, read, time, first, second } = held();
    first.resolve({});
    await drained();
    const a = Promise.withResolvers<unknown>();
    const b = Promise.withResolvers<unknown>();
    mocks.apiPatch
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise);
    const one = actions.markChannelUnread(channel, "m1", time(1));
    const two = actions.markChannelUnread(channel, "m2", time(2));
    a.resolve({ last_read_at: time(0) });
    await one;
    await drained();
    expect(mocks.apiPatch).toHaveBeenCalledTimes(2);
    read(4);
    expect.soft(mocks.apiPut).toHaveBeenCalledOnce();
    b.resolve({ last_read_at: time(1) });
    await two;
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
    second.resolve({});
    await drained();
  });

  it.each(["before", "after"])(
    "keeps a local mark unread with the PUT echo %s the PATCH",
    async (order) => {
      const { channel, actions, read, time, first, receive, current } = held();
      read(4);
      mocks.apiPatch.mockResolvedValue({ last_read_at: time(0) });
      const patch = actions.markChannelUnread(channel, "m1", time(1));
      if (order === "before") receive(2);
      first.resolve({ last_read_at: time(2) });
      await patch;
      if (order === "after") receive(2);
      expect(current()).toBe(time(0));
      expect(mocks.apiPut).toHaveBeenCalledOnce();
    },
  );

  it.each(["before PATCH response", "during PUT", "after PUT"])(
    "applies a local unread only once when its echo arrives %s",
    async (order) => {
      const { actions, channel, time, read, current, first, second, receive } =
        held();
      first.resolve({});
      await drained();
      const patch = Promise.withResolvers<unknown>();
      mocks.apiPatch.mockReturnValueOnce(patch.promise);
      const pending = actions.markChannelUnread(channel, "m2", time(2));
      const mark = new Date(Date.parse(time(2)) - 1).toISOString();
      const echo = () => actions.receiveReadState(channel, mark, true);
      read(4);
      if (order === "before PATCH response") echo();
      patch.resolve({ last_read_at: mark });
      await pending;
      expect(mocks.apiPut).toHaveBeenCalledTimes(2);
      if (order === "during PUT") echo();
      expect.soft(current()).toBe(time(4));
      second.resolve({ last_read_at: time(5) });
      await drained();
      if (order === "after PUT") echo();
      receive(5);
      expect(current()).toBe(time(5));
      // The next identical mark can be a deliberate unread on another device.
      echo();
      expect(current()).toBe(mark);
    },
  );

  it("consumes one delayed echo per overlapping local unread", async () => {
    const { actions, channel, time, read, current, first, second } = held();
    first.resolve({});
    await drained();
    const a = Promise.withResolvers<unknown>();
    const b = Promise.withResolvers<unknown>();
    mocks.apiPatch
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise);
    const one = actions.markChannelUnread(channel, "m2", time(2));
    const two = actions.markChannelUnread(channel, "m3", time(3));
    a.resolve({ last_read_at: time(1) });
    await one;
    await drained();
    read(4);
    b.resolve({ last_read_at: time(2) });
    await two;
    actions.receiveReadState(channel, time(2), true);
    actions.receiveReadState(channel, time(1), true);
    second.resolve({ last_read_at: time(5) });
    await drained();
    expect(current()).toBe(time(5));
    actions.receiveReadState(channel, time(1), true);
    expect(current()).toBe(time(1));
  });

  it("sends reads again after a new sign-in with the same user id", async () => {
    const { actions, read, current, time, first, second, changes } = held();
    read(3);
    const before = changes.length;
    // Like a storage notification after sign-out and sign-in in another tab,
    // this rotates the account signal without showing an intermediate user.
    resetAuthStateForTests();
    actions.resetReadStateTracking("reader");
    first.reject(new Error("aborted"));
    await drained();
    expect(changes).toHaveLength(before);
    read(5);
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
    second.resolve({ last_read_at: time(6) });
    await drained();
    expect(current()).toBe(time(6));
  });

  it.each(["PATCH", "preceding PUT"])(
    "clears an unread barrier across a same-user sign-in while waiting for the %s",
    async (stage) => {
      const { actions, channel, read, current, time, first, second } = held();
      const patch = Promise.withResolvers<unknown>();
      mocks.apiPatch.mockReturnValueOnce(patch.promise);
      if (stage === "PATCH") {
        first.resolve({});
        await drained();
      }
      const pending = actions.markChannelUnread(channel, "m2", time(2));
      read(7);
      expect(mocks.apiPatch).toHaveBeenCalledTimes(stage === "PATCH" ? 1 : 0);
      resetAuthStateForTests();
      if (stage === "PATCH") patch.reject(new Error("aborted"));
      else first.reject(new Error("aborted"));
      await pending;
      read(4);
      expect(mocks.apiPut).toHaveBeenCalledTimes(2);
      second.resolve({ last_read_at: time(5) });
      await drained();
      expect(current()).toBe(time(5));
      expect(mocks.apiPut).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps the new sign-in's pending PUT when the old one exits", async () => {
    const { actions, read, current, time, first, second } = held();
    resetAuthStateForTests();
    actions.resetReadStateTracking("reader");
    read(3);
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
    first.reject(new Error("aborted"));
    await drained();
    read(4);
    expect(current()).toBe(time(4));
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
    second.resolve({ last_read_at: time(5) });
    await drained();
    expect(current()).toBe(time(5));
  });

  it("does not match the previous sign-in's unread echo on the new signal", async () => {
    const { actions, channel, time, first, receive, current } = held();
    first.resolve({});
    await drained();
    mocks.apiPatch.mockResolvedValue({ last_read_at: time(0) });
    await actions.markChannelUnread(channel, "m1", time(1));
    resetAuthStateForTests();
    receive(6);
    actions.receiveReadState(channel, time(0), true);
    expect(current()).toBe(time(0));
  });

  it("forgets expected unread echoes on account change", async () => {
    const { actions, channel, time, first, receive, current } = held();
    first.resolve({});
    await drained();
    mocks.apiPatch.mockResolvedValue({ last_read_at: time(0) });
    await actions.markChannelUnread(channel, "m1", time(1));
    actions.resetReadStateTracking("another");
    receive(6);
    actions.receiveReadState(channel, time(0), true);
    expect(current()).toBe(time(0));
  });

  it("skips the follow-up when the server has already read through it", async () => {
    const { read, current, time, first } = held();
    read(3);
    first.resolve({ last_read_at: time(4) });
    await drained();
    expect(current()).toBe(time(4));
    expect(mocks.apiPut).toHaveBeenCalledOnce();
  });

  it("keeps another device's later read when a follow-up fails", async () => {
    const { read, current, time, receive, first, second } = held();
    read(3);
    first.resolve({ last_read_at: time(2) });
    await drained();
    receive(6);
    second.reject(new Error("offline"));
    await drained();
    expect(current()).toBe(time(6));
    expect(mocks.apiPut).toHaveBeenCalledTimes(2);
  });

  it("leaves a new account alone when the old account's PUT fails", async () => {
    const { actions, read, current, time, first, receive, changes } = held();
    read(2);
    actions.resetReadStateTracking("another");
    receive(2);
    const before = changes.length;
    first.reject(new Error("offline"));
    await drained();
    expect(current()).toBe(time(2));
    expect(changes).toHaveLength(before);
    expect(mocks.apiPut).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "lets mark unread cancel the queued read (PATCH succeeded: %s)",
    async (success) => {
      const { channel, actions, read, current, time, first } = held();
      read(4);
      const patch = Promise.withResolvers<unknown>();
      mocks.apiPatch.mockReturnValueOnce(patch.promise);
      const pending = actions.markChannelUnread(channel, "m3", time(3));
      expect(mocks.apiPatch).not.toHaveBeenCalled();
      first.resolve({ last_read_at: time(2) });
      await drained();
      expect(mocks.apiPatch).toHaveBeenCalledOnce();
      if (success) patch.resolve({ last_read_at: time(0) });
      else patch.reject(new Error("offline"));
      await pending;
      expect(current()).toBe(time(success ? 0 : 2));
      expect(mocks.apiPut).toHaveBeenCalledOnce();
    },
  );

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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatReducer,
  initialState,
  type ChatAction,
  type ChatState,
} from "@/lib/chat-reducer";

vi.mock("@/lib/desktop-auth", () => ({
  getDesktopAuthHandoffToken: vi.fn(() => null),
  getStoredKovaAuthSessionToken: vi.fn(() => "test-token"),
  waitForDesktopToken: vi.fn(async () => "test-token"),
}));
vi.mock("@/lib/app-session-recovery", () => ({
  captureActiveSessionProof: (token: string) => ({
    token,
    account: new AbortController().signal,
  }),
  isActiveSessionProof: () => true,
  recoverAppSession: async () => null,
  noteVerifiedAppSession: async () => {},
  getAppSessionState: () => "active",
  subscribeAppSessionState: () => () => undefined,
}));
vi.mock("@/lib/platform", () => ({
  apiUrl: (path: string) => `https://meet.test${path}`,
}));
vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: null,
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
import { isChatSeedOpen } from "./chat-seed";
import { makeBody } from "./bootstrap-fixture";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const startup = { serverId: "server-1", channelId: "ch-server-1-0" };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      // The seed holds the store back, so it must not wait on the network.
      if (isChatSeedOpen()) throw new Error("network request inside a seed");
      const { pathname } = new URL(String(input));
      if (pathname === "/api/bootstrap") return json(makeBody());
      return json({ notifications: [], unread_count: 0 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A store that counts how many times its subscribers would be told. */
function setup() {
  let state: ChatState = { ...initialState };
  const dispatched: ChatAction[] = [];
  let notifications = 0;
  const actions = createChatActions(
    () => state,
    (action) => {
      dispatched.push(action);
      state = chatReducer(state, action);
      notifications++;
    },
  );
  return {
    actions,
    state: () => state,
    dispatched,
    notifications: () => notifications,
  };
}

describe("bootstrap seed", () => {
  it("tells subscribers once, and the one update carries the whole payload", async () => {
    const store = setup();

    await store.actions.bootstrapChat({
      expectedUserId: "user-1",
      includeNotifications: false,
      startup,
    });

    expect(store.notifications()).toBe(1);
    expect(store.dispatched.map((action) => action.type)).toEqual([
      "BOOTSTRAP_SEED",
    ]);
    const s = store.state();
    expect(s.user?.id).toBe("user-1");
    expect(s.servers).toHaveLength(5);
    expect(Object.keys(s.channelsByServerId)).toHaveLength(5);
    expect(s.membersByServerId["server-1"]).toHaveLength(30);
    expect(s.messagesByChannelId["ch-server-1-0"]).toHaveLength(50);
    expect(s.dmChannels).toHaveLength(10);
    expect(s.relationships).toHaveLength(15);
    expect(Object.keys(s.readStates).length).toBeGreaterThan(0);
  });

  it("ends in the state the separate updates left", async () => {
    const store = setup();
    await store.actions.bootstrapChat({
      expectedUserId: "user-1",
      includeNotifications: false,
      startup,
    });
    const [seed] = store.dispatched;
    if (seed?.type !== "BOOTSTRAP_SEED") throw new Error("no seed");
    expect(seed.actions.length).toBeGreaterThan(5);

    let sequential: ChatState = { ...initialState };
    for (const action of seed.actions) {
      sequential = chatReducer(sequential, action);
    }

    expect(store.state()).toEqual(sequential);
  });

  it("leaves the inbox as a later update of its own", async () => {
    const store = setup();
    await store.actions.bootstrapChat({
      expectedUserId: "user-1",
      startup,
    });
    expect(store.dispatched.map((action) => action.type)).toEqual([
      "BOOTSTRAP_SEED",
      "SET_NOTIFICATIONS",
    ]);
  });

  it("splits the deferred part into a second update", async () => {
    const store = setup();
    await store.actions.bootstrapChat({
      expectedUserId: "user-1",
      includeNotifications: false,
      deferNonCritical: true,
      startup,
    });
    expect(store.notifications()).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(store.dispatched.map((action) => action.type)).toEqual([
      "BOOTSTRAP_SEED",
      "BOOTSTRAP_SEED",
    ]);
    expect(store.state().dmChannels).toHaveLength(10);
  });
});

describe("bootstrap seed and the network", () => {
  it("makes no request while the seed is open", async () => {
    const store = setup();
    await store.actions.bootstrapChat({
      expectedUserId: "user-1",
      startup,
    });
    // The bootstrap and the inbox both went out, outside the seed.
    expect(
      vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url)).pathname),
    ).toEqual(["/api/bootstrap", "/api/notifications"]);
    expect(isChatSeedOpen()).toBe(false);
  });
});

describe("bootstrap seed for a different expected user", () => {
  it("commits what the sequential load committed, and no profile", async () => {
    const store = setup();
    await store.actions.bootstrapChat({
      expectedUserId: "someone-else",
      includeNotifications: false,
      startup,
    });
    expect(isChatSeedOpen()).toBe(false);

    // The sequential load skipped the profile on a mismatch and applied the
    // rest of the payload: the trees, the page, then the lists.
    const [seed] = store.dispatched;
    if (seed?.type !== "BOOTSTRAP_SEED") throw new Error("no seed");
    const types = seed.actions.map((action) => action.type);
    expect(types).not.toContain("SET_USER");
    expect(types).not.toContain("UPDATE_MEMBER_PROFILE");
    expect(types).toEqual([
      ...Array<string>(5).fill("SET_CHANNELS_AND_CATEGORIES"),
      "SET_MEMBERS",
      "SET_MESSAGES",
      "SET_SERVERS",
      "SET_READ_STATES",
      "SET_NOTIFICATION_SETTINGS",
      "SET_STATUS",
      "SET_DM_CHANNELS",
      "SET_RELATIONSHIPS",
    ]);

    let sequential: ChatState = { ...initialState };
    for (const action of seed.actions) {
      sequential = chatReducer(sequential, action);
    }
    expect(store.state()).toEqual(sequential);
    expect(store.state().user).toBeNull();
  });
});

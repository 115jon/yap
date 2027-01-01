// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState } from "@/lib/chat-reducer";
import { makeBody } from "@/stores/bootstrap-fixture";
import { createChatActions } from "@/stores/chat-actions";
import { useChatStore } from "@/stores/chat-store";
import { useChatPageLogic } from "../useChatPageLogic";

// The real store, reducer and startup load run: only the network, the signed-in
// user and the router are stand-ins.

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn(async () => {}) }));

vi.mock("@kova/react", () => {
  const user = { id: "user-1" };
  return { useUser: () => ({ user }) };
});
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("@/lib/desktop-auth", () => ({
  getDesktopAuthHandoffToken: vi.fn(() => "test-token"),
  getStoredKovaAuthSessionToken: vi.fn(() => "test-token"),
  subscribeDesktopTokenChanges: vi.fn(() => () => undefined),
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
vi.mock("@/lib/platform", async (original) => ({
  ...(await original<typeof import("@/lib/platform")>()),
  apiUrl: (path: string) => `https://meet.test${path}`,
}));
vi.mock("@/lib/kova-auth-config", () => ({ KOVA_AUTH_PUBLISHABLE_KEY: null }));
vi.mock("@/lib/media-pass", () => ({ startMediaPass: () => () => undefined }));

const body = makeBody();
const DM = body.dms[0].id;
type Place = [serverId: string, channelId: string];
const HERE: Place = ["server-1", "ch-server-1-0"];
const THERE: Place = ["server-2", "ch-server-2-3"];
const VOICE = "ch-server-2-4";

/** Answers the channel list of server 2, which the first load left out. */
let listServer2: () => void;
let page: { result: { current: ReturnType<typeof useChatPageLogic> } };

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 2));
  });
const active = () => {
  const { activeServerId, activeChannelId } = useChatStore.getState();
  return [activeServerId, activeChannelId];
};
/** What the inbox sends for a click; `serverId` is null for a DM. */
const click = async (detail: {
  channelId: string;
  messageId: string;
  serverId?: string | null;
}) => {
  act(() => {
    window.dispatchEvent(new CustomEvent("navigate-channel", { detail }));
  });
  await settle();
};
const expectJumpTo = ([serverId, channelId]: Place, messageId: string) => {
  expect(active()).toEqual([serverId, channelId]);
  expect(page.result.current.ui.pendingJump).toEqual({ channelId, messageId });
  expect(page.result.current.ui.voiceJoinOnSelectChannelId).toBeNull();
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      to: `/chat/${encodeURIComponent(serverId)}/${channelId}?message=${messageId}`,
    }),
  );
};

async function openAt(path: string, server2Loaded = true) {
  const load = makeBody();
  const { "server-2": tree2, ...others } = load.channelsByServer;
  if (!server2Loaded)
    load.channelsByServer = others as typeof others & {
      "server-2": typeof tree2;
    };
  const list = Promise.withResolvers<Response>();
  listServer2 = () => list.resolve(Response.json(tree2));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "https://meet.test");
      if (pathname === "/api/bootstrap") return Response.json(load);
      if (pathname === "/api/servers/server-2/channels") return list.promise;
      return Response.json({ error: "unavailable" }, { status: 503 });
    }),
  );
  window.history.replaceState(null, "", path);
  page = renderHook(() => useChatPageLogic());
  await waitFor(() => expect(useChatStore.getState().user?.id).toBe("user-1"));
  await settle();
}

beforeEach(() => {
  localStorage.clear();
  navigate.mockClear();
  const { getState, setState } = useChatStore;
  setState({
    ...initialState,
    actions: createChatActions(getState, getState().dispatch),
  });
});

afterEach(async () => {
  await settle();
  cleanup();
  vi.unstubAllGlobals();
});

describe("a notification in the inbox", () => {
  it.each<[string, Place, Place]>([
    ["another server", HERE, THERE],
    ["a server, from a direct message", ["@me", DM], THERE],
    ["a direct message, from a server", HERE, ["@me", DM]],
    ["another channel of the open server", HERE, ["server-1", "ch-server-1-2"]],
    ["the open channel", HERE, HERE],
  ])("opens its message in %s", async (_, from, to) => {
    await openAt(`/chat/${from.join("/")}`);
    expect(active()).toEqual(from);
    act(() =>
      page.result.current.uiDispatch({ type: "SET_SIDEBAR", open: true }),
    );
    await click({
      channelId: to[1],
      messageId: "m-1",
      serverId: to[0] === "@me" ? null : to[0],
    });
    expectJumpTo(to, "m-1");
    expect(page.result.current.ui.sidebarOpen).toBe(false);
  });

  it("opens its message in a server whose channels are not loaded yet", async () => {
    await openAt(`/chat/${HERE.join("/")}`, false);
    await click({ channelId: THERE[1], messageId: "m-1", serverId: THERE[0] });
    expectJumpTo(THERE, "m-1");
    await act(async () => listServer2());
    await settle();
    expect(useChatStore.getState().channels).toHaveLength(20);
    expectJumpTo(THERE, "m-1");
  });

  it.each([
    ["loaded", true],
    ["not loaded yet", false],
  ])("opens the text chat of a voice channel (%s)", async (_, loaded) => {
    await openAt(`/chat/${HERE.join("/")}`, loaded);
    await click({ channelId: VOICE, messageId: "m-1", serverId: "server-2" });
    await act(async () => listServer2());
    await settle();
    expectJumpTo(["server-2", VOICE], "m-1");
    expect(page.result.current.ui.showVoiceTextChat).toBe(true);
  });

  it("still opens that text chat when the messages came before the channels", async () => {
    await openAt(`/chat/${HERE.join("/")}`, false);
    await click({ channelId: VOICE, messageId: "m-1", serverId: "server-2" });
    // The plain chat shown meanwhile has made the jump.
    act(() =>
      page.result.current.uiDispatch({ type: "SET_PENDING_JUMP", jump: null }),
    );
    await act(async () => listServer2());
    await settle();
    expectJumpTo(["server-2", VOICE], "m-1");
    expect(page.result.current.ui.showVoiceTextChat).toBe(true);
  });

  it("leaves another channel alone when the channels arrive after we moved on", async () => {
    await openAt(`/chat/${HERE.join("/")}`, false);
    await click({ channelId: VOICE, messageId: "m-1", serverId: "server-2" });
    await click({ channelId: HERE[1], messageId: "m-2", serverId: HERE[0] });
    await act(async () => listServer2());
    await settle();
    expectJumpTo(HERE, "m-2");
    expect(page.result.current.ui.showVoiceTextChat).toBe(false);
  });

  it("jumps in place in the open channel", async () => {
    await openAt(`/chat/${HERE.join("/")}`);
    const jumped = vi.fn();
    window.addEventListener("jump-to-message", jumped);
    await click({ channelId: HERE[1], messageId: "m-1", serverId: HERE[0] });
    window.removeEventListener("jump-to-message", jumped);
    expect(jumped).toHaveBeenCalledTimes(1);
  });

  it("stays put when we are no longer in its server", async () => {
    await openAt(`/chat/${HERE.join("/")}`);
    await click({ channelId: "ch-gone", messageId: "m-1", serverId: "gone" });
    expect(active()).toEqual(HERE);
    expect(page.result.current.ui.pendingJump).toBeNull();
  });
});

it("a search result without a server opens in the open one", async () => {
  await openAt(`/chat/${THERE.join("/")}`);
  await click({ channelId: VOICE, messageId: "m-1" });
  expectJumpTo(["server-2", VOICE], "m-1");
  expect(page.result.current.ui.showVoiceTextChat).toBe(true);
});

it("the open chat of a voice channel stays when you join it, and closes when you pick another channel", async () => {
  await openAt(`/chat/${THERE.join("/")}`);
  await click({ channelId: VOICE, messageId: "m-1" });
  act(() =>
    page.result.current.handleSelectChannel(VOICE, { forceVoiceJoin: true }),
  );
  expect(page.result.current.ui.showVoiceTextChat).toBe(true);
  act(() => page.result.current.handleSelectChannel(THERE[1]));
  expect(page.result.current.ui.showVoiceTextChat).toBe(false);
});

it("picking another channel closes the chat for good, the chat button opens it again", async () => {
  await openAt(`/chat/${THERE.join("/")}`);
  await click({ channelId: VOICE, messageId: "m-1" });
  act(() => page.result.current.handleSelectChannel(THERE[1]));
  // As the command menu does.
  act(() =>
    useChatStore.getState().dispatch({
      type: "SWITCH_SERVER",
      serverId: THERE[0],
      channelId: VOICE,
    }),
  );
  expect(page.result.current.ui.showVoiceTextChat).toBe(false);
  act(() => page.result.current.handleToggleVoiceTextChat());
  expect(page.result.current.ui.showVoiceTextChat).toBe(true);
});

it("the chat button ends closed when it is pressed twice at once", async () => {
  await openAt(`/chat/${THERE.join("/")}`);
  await click({ channelId: VOICE, messageId: "m-1" });
  act(() => {
    page.result.current.handleToggleVoiceTextChat();
    page.result.current.handleToggleVoiceTextChat();
  });
  expect(page.result.current.ui.showVoiceTextChat).toBe(false);
});

describe("a copied link to a message in a voice channel", () => {
  const LINK = `/chat/server-2/${VOICE}?message=m-1`;
  const ui = () => page.result.current.ui;
  const channelsArrive = async () => {
    await act(async () => listServer2());
    await settle();
    expect(useChatStore.getState().channels.length).toBeGreaterThan(0);
  };
  const go = (serverId: string, channelId: string) =>
    act(() =>
      useChatStore
        .getState()
        .dispatch({ type: "SWITCH_SERVER", serverId, channelId }),
    );
  /** What the store holds before the page opens: this place, with channels. */
  const startAt = ([activeServerId, activeChannelId]: Place) =>
    useChatStore.setState({
      servers: body.servers as never,
      activeServerId,
      activeChannelId,
      channels: body.channelsByServer[activeServerId]!.channels as never,
      channelsByServerId: {
        [activeServerId]: body.channelsByServer[activeServerId]!.channels,
      } as never,
    });
  const expectChatWithJump = () => {
    expect(active()).toEqual(["server-2", VOICE]);
    expect(ui().showVoiceTextChat).toBe(true);
    expect(ui().pendingJump).toEqual({ channelId: VOICE, messageId: "m-1" });
    expect(ui().voiceJoinOnSelectChannelId).toBeNull();
  };

  // A list still asked for would be shared with the next test.
  afterEach(async () => {
    await act(async () => listServer2());
    await settle();
  });

  it("opens its chat and jumps", async () => {
    await openAt(LINK);
    expectChatWithJump();
  });

  it("opens its chat once the channels are there", async () => {
    await openAt(LINK, false);
    expect(ui().showVoiceTextChat).toBe(false);
    await channelsArrive();
    expectChatWithJump();
  });

  it("waits for its own server while another one's channels are there", async () => {
    startAt(HERE);
    await openAt(LINK, false);
    expect(ui().showVoiceTextChat).toBe(false);
    await channelsArrive();
    expectChatWithJump();
  });

  it("opens its chat when the channel is open from the start", async () => {
    startAt(["server-2", VOICE]);
    await openAt(LINK, false);
    expectChatWithJump();
    await channelsArrive();
    expectChatWithJump();
  });

  it.each([
    ["a text channel's message", `/chat/${THERE.join("/")}?message=m-1`],
    ["a voice channel without a message", `/chat/server-2/${VOICE}`],
  ])("opens no voice chat for %s", async (_, path) => {
    await openAt(path);
    expect(window.location.pathname).toBe(path.split("?")[0]);
    expect(ui().showVoiceTextChat).toBe(false);
    expect(ui().voiceJoinOnSelectChannelId).toBeNull();
  });

  it("shows the chat on that channel only", async () => {
    await openAt(LINK);
    expectChatWithJump();
    go("server-2", "ch-server-2-9");
    expect(ui().showVoiceTextChat).toBe(false);
  });

  it.each<[string, Place]>([
    ["another server", HERE],
    ["a direct message", ["@me", DM]],
  ])(
    "is over when %s opens before the channels are there",
    async (_, place) => {
      await openAt(LINK, false);
      go(...place);
      go("server-2", VOICE);
      await channelsArrive();
      expect(active()).toEqual(["server-2", VOICE]);
      expect(ui().showVoiceTextChat).toBe(false);
      expect(ui().pendingJump).toBeNull();
    },
  );

  it("is over when another channel opens just as the channels come", async () => {
    await openAt(LINK, false);
    act(() => {
      const { dispatch } = useChatStore.getState();
      dispatch({
        type: "SET_CHANNELS",
        serverId: "server-2",
        channels: body.channelsByServer["server-2"]!.channels as never,
      });
      dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: THERE[1] });
    });
    await channelsArrive();
    go("server-2", VOICE);
    expect(ui().showVoiceTextChat).toBe(false);
    expect(ui().pendingJump).toBeNull();
  });

  it("is over when the server has no channels to show", async () => {
    await openAt(LINK, false);
    const arrive = (channels: unknown[]) =>
      act(() =>
        useChatStore.getState().dispatch({
          type: "SET_CHANNELS",
          serverId: "server-2",
          channels: channels as never,
        }),
      );
    arrive([]);
    arrive(body.channelsByServer["server-2"]!.channels);
    expect(active()).toEqual(["server-2", VOICE]);
    expect(ui().showVoiceTextChat).toBe(false);
    expect(ui().pendingJump).toBeNull();
  });

  it.each([
    ["at once", true],
    ["later", false],
  ])(
    "is over when the channel is not among those that come %s",
    async (_, loaded) => {
      await openAt("/chat/server-2/ch-gone?message=m-1", loaded);
      await channelsArrive();
      expect(active()).toEqual(["server-2", "ch-server-2-0"]);
      const { dispatch } = useChatStore.getState();
      act(() =>
        dispatch({
          type: "UPSERT_CHANNEL",
          channel: {
            ...body.channelsByServer["server-2"]!.channels[4]!,
            id: "ch-gone",
          } as never,
        }),
      );
      go("server-2", "ch-gone");
      expect(active()).toEqual(["server-2", "ch-gone"]);
      expect(ui().showVoiceTextChat).toBe(false);
      expect(ui().pendingJump).toBeNull();
    },
  );

  it("leaves a chat closed by hand closed when a channel is renamed", async () => {
    await openAt(LINK);
    act(() => page.result.current.handleToggleVoiceTextChat());
    const { channels, dispatch } = useChatStore.getState();
    act(() =>
      dispatch({
        type: "UPSERT_CHANNEL",
        channel: { ...channels[4]!, name: "renamed" },
      }),
    );
    expect(useChatStore.getState().channels[4]!.name).toBe("renamed");
    expect(ui().showVoiceTextChat).toBe(false);
  });
});

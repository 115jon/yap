// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState } from "@/lib/chat-reducer";
import { makeBody } from "@/stores/bootstrap-fixture";
import { createChatActions } from "@/stores/chat-actions";
import { useChatStore } from "@/stores/chat-store";
import { sayJumpFailed } from "../jumpToast";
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
vi.mock("../jumpToast", () => ({
  sayJumpFailed: vi.fn(),
  clearJumpToast: vi.fn(),
}));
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
  vi.mocked(sayJumpFailed).mockClear();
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
    // Until the list is here we do not know that there is such a channel.
    expect(active()).toEqual(HERE);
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

describe("a jump to a chat we cannot open", () => {
  const NOTICE = "That chat isn't available.";
  const GONE = "ch-gone";
  const ui = () => page.result.current.ui;
  const notices = () => vi.mocked(sayJumpFailed).mock.calls.flat();
  const requests = () =>
    vi
      .mocked(fetch)
      .mock.calls.map(
        ([input]) => new URL(String(input), "https://meet.test").pathname,
      );
  /** The channels of `serverId` as the server would list them now. */
  const answerChannels = (
    serverId: string,
    answer: () => Response | Promise<Response>,
  ) => {
    const before = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).endsWith(`/api/servers/${serverId}/channels`)
        ? answer()
        : before(input, init),
    );
    vi.mocked(fetch).mockClear();
  };
  const treeWith = (serverId: string, ...ids: string[]) => {
    const tree = body.channelsByServer[serverId]!;
    return Response.json({
      ...tree,
      channels: [
        ...tree.channels,
        ...ids.map((id) => ({ ...tree.channels[0]!, id })),
      ],
    });
  };
  /** Everything a refused jump must leave as it was. */
  const place = () => ({
    active: active(),
    ui: { ...ui() },
    path: window.location.href,
    channels: useChatStore.getState().channels,
  });

  // An open sidebar, and a voice channel with its chat, and no jump left.
  const openVoiceChat = async (server2Loaded = true) => {
    await openAt(`/chat/server-1/ch-server-1-4`, server2Loaded);
    act(() => {
      page.result.current.handleToggleVoiceTextChat();
      page.result.current.uiDispatch({ type: "SET_SIDEBAR", open: true });
    });
    expect(ui().showVoiceTextChat).toBe(true);
    navigate.mockClear();
  };

  it.each<[string, string | null, string]>([
    ["a server we are not in", "gone", GONE],
    ["a conversation we do not have", null, GONE],
  ])(
    "says so and stays put, without a request (%s)",
    async (_, serverId, channelId) => {
      await openVoiceChat();
      const before = place();
      vi.mocked(fetch).mockClear();
      await click({ serverId, channelId, messageId: "m-1" });
      expect(place()).toEqual(before);
      expect(notices()).toEqual([NOTICE]);
      expect(requests()).toEqual([]);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["another server", "server-2"],
    ["the open server", "server-1"],
  ])(
    "says so and stays put when %s does not list the channel",
    async (_, serverId) => {
      await openVoiceChat();
      const before = place();
      answerChannels(serverId, () => treeWith(serverId));
      await click({ serverId, channelId: GONE, messageId: "m-1" });
      expect({ ...place(), channels: null }).toEqual({
        ...before,
        channels: null,
      });
      expect(notices()).toEqual([NOTICE]);
      // The list alone: nothing that names the channel or the message.
      expect(requests()).toEqual([`/api/servers/${serverId}/channels`]);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["another server", "server-2"],
    ["the open server", "server-1"],
  ])("opens a channel of %s that our list had missed", async (_, serverId) => {
    await openAt(`/chat/${HERE.join("/")}`);
    answerChannels(serverId, () => treeWith(serverId, "ch-new"));
    await click({ serverId, channelId: "ch-new", messageId: "m-1" });
    expectJumpTo([serverId, "ch-new"], "m-1");
    expect(notices()).toEqual([]);
  });

  it.each([
    ["another server", "server-2"],
    ["the open server", "server-1"],
  ])(
    "opens the chat of a voice channel of %s that our list had missed",
    async (_, serverId) => {
      await openAt(`/chat/${HERE.join("/")}`);
      answerChannels(serverId, () => {
        const tree = body.channelsByServer[serverId]!;
        const added = { id: "vc-new", channel_type: "voice" as const };
        return Response.json({
          ...tree,
          channels: [...tree.channels, { ...tree.channels[0]!, ...added }],
        });
      });
      await click({ serverId, channelId: "vc-new", messageId: "m-1" });
      expectJumpTo([serverId, "vc-new"], "m-1");
      expect(ui().showVoiceTextChat).toBe(true);
      expect(notices()).toEqual([]);
    },
  );

  it("does not call it unavailable when the list cannot be read", async () => {
    await openAt(`/chat/${HERE.join("/")}`);
    answerChannels("server-2", () => new Response(null, { status: 503 }));
    await click({ serverId: "server-2", channelId: GONE, messageId: "m-1" });
    expect(active()).toEqual(HERE);
    expect(notices()).toEqual(["Couldn't jump to that message."]);
  });

  it.each<[string, () => Promise<void> | void, Place]>([
    [
      "another jump",
      () =>
        click({ serverId: THERE[0], channelId: THERE[1], messageId: "m-2" }),
      THERE,
    ],
    [
      "another channel",
      () => page.result.current.handleSelectChannel("ch-server-1-2"),
      ["server-1", "ch-server-1-2"],
    ],
  ])("is over when %s comes first", async (_, move, to) => {
    await openAt(`/chat/${HERE.join("/")}`);
    const list = Promise.withResolvers<Response>();
    answerChannels("server-2", () => list.promise);
    await click({
      serverId: "server-2",
      channelId: "ch-new",
      messageId: "m-1",
    });
    await act(async () => move());
    await act(async () => list.resolve(treeWith("server-2", "ch-new")));
    await settle();
    expect(active()).toEqual(to);
    expect(notices()).toEqual([]);
  });

  it("leaves a jump already under way alone", async () => {
    await openAt(`/chat/${HERE.join("/")}`);
    await click({ channelId: VOICE, messageId: "m-1", serverId: "server-2" });
    await click({ channelId: GONE, messageId: "m-2", serverId: "gone" });
    expectJumpTo(["server-2", VOICE], "m-1");
    expect(ui().showVoiceTextChat).toBe(true);
    expect(notices()).toEqual([NOTICE]);
  });

  it("leaves a jump still looking for its channel alone", async () => {
    await openAt(`/chat/${HERE.join("/")}`);
    const list = Promise.withResolvers<Response>();
    answerChannels("server-2", () => list.promise);
    await click({
      serverId: "server-2",
      channelId: "ch-new",
      messageId: "m-1",
    });
    await click({ serverId: "gone", channelId: GONE, messageId: "m-2" });
    await act(async () => list.resolve(treeWith("server-2", "ch-new")));
    await settle();
    expectJumpTo(["server-2", "ch-new"], "m-1");
    expect(notices()).toEqual([NOTICE]);
  });

  it.each<[string, () => Response]>([
    ["other channels", () => treeWith("server-2")],
    ["nothing", () => Response.json({ channels: [], categories: [] })],
  ])(
    "says so and stays put when a list read for the first time has %s",
    async (_, answer) => {
      await openVoiceChat(false);
      const before = place();
      answerChannels("server-2", answer);
      await click({ serverId: "server-2", channelId: GONE, messageId: "m-1" });
      expect(place()).toEqual(before);
      expect(notices()).toEqual([NOTICE]);
      expect(requests()).toEqual(["/api/servers/server-2/channels"]);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it("tries without a list that was never here and cannot be read", async () => {
    await openAt(`/chat/${HERE.join("/")}`, false);
    answerChannels("server-2", () => new Response(null, { status: 503 }));
    await click({
      serverId: "server-2",
      channelId: THERE[1],
      messageId: "m-1",
    });
    expectJumpTo(THERE, "m-1");
    expect(notices()).toEqual([]);
  });

  it("tries a conversation while the list of them is not here", async () => {
    await openAt(`/chat/${HERE.join("/")}`);
    act(() =>
      useChatStore.setState({ dmChannels: [], dmChannelsUserId: null }),
    );
    await click({ serverId: null, channelId: DM, messageId: "m-1" });
    expectJumpTo(["@me", DM], "m-1");
    expect(notices()).toEqual([]);
  });

  it("does not call a server unavailable while the list of them is not here", async () => {
    await openAt(`/chat/${HERE.join("/")}`);
    act(() => useChatStore.setState({ servers: [] }));
    await click({
      serverId: "server-2",
      channelId: THERE[1],
      messageId: "m-1",
    });
    expect(active()).toEqual(HERE);
    expect(notices()).toEqual(["Couldn't jump to that message."]);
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

// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MobileTabBar } from "@/components/chat/mobile/MobileTabBar";
import { useChatArea } from "@/components/chat/useChatArea";
import {
  GatewayOp,
  type ChatGatewayServerMessage,
} from "@/lib/gateway-protocol";
import type {
  RealtimeSocketOptions,
  SocketTicket,
} from "@/lib/realtime-socket";
import type { Message } from "@/lib/types";
import { createChatActions } from "./chat-actions";
import { createChatGateway } from "./chat-gateway";
import { useChatStore } from "./chat-store";

import { isMobileViewport } from "@/hooks/useMediaQuery";
import { ConnectionOverlay } from "@/components/chat/ConnectionOverlay";
import ChatPage from "@/components/chat/ChatPageClient";
import {
  adminRoles,
  seedServer,
} from "@/components/chat/__tests__/member-removal-fixture";

import ChatArea from "@/components/chat/ChatArea";
import ChannelSettingsModal from "@/components/chat/ChannelSettingsModal";
import { SettingsHost } from "@/components/chat/SettingsHost";
import {
  openSettings,
  closeSettings,
} from "@/components/chat/settings/settings-links";
import { useCallStore } from "./useCallStore";
import { useCallVoiceStore } from "./useCallVoiceStore";

vi.mock("@kova/react", async (original) => ({
  ...(await original<typeof import("@kova/react")>()),
  useUser: () => ({ isLoaded: true, user: null }),
  useAuth: () => ({ signOut: vi.fn() }),
  useLinkedAccounts: () => ({ accounts: [], isLoaded: true, error: null }),
}));
vi.mock("@/components/chat/SettingsAccountTab", () => ({
  default: () => null,
}));
vi.mock("@/components/voice/VoiceGrid", () => ({ VoiceGrid: () => null }));
vi.mock("@/components/voice/VoiceControls", () => ({
  VoiceControls: ({
    toggleChatHidden,
    toggleFs,
  }: {
    toggleChatHidden: () => void;
    toggleFs: () => void;
  }) => (
    <>
      <button onClick={toggleChatHidden}>chat-hidden</button>
      <button onClick={toggleFs}>expanded</button>
    </>
  ),
}));
vi.mock("@/components/chat/useChatPageLogic", () => ({
  silentPush: vi.fn(),
  useChatPageLogic: () => {
    const [ui, setUI] = useState({ sidebarOpen: false, activeModal: "none" });
    return {
      ui,
      uiDispatch: (action: {
        type: string;
        modal?: string;
        open?: boolean;
      }) => {
        if (action.type === "SET_SIDEBAR")
          setUI({ ...ui, sidebarOpen: !!action.open });
        if (action.type === "OPEN_MODAL")
          setUI({ ...ui, activeModal: action.modal! });
        if (action.type === "CLOSE_MODAL")
          setUI({ ...ui, activeModal: "none" });
      },
      voiceState: { joined: false, participants: [] },
      isDmMode: false,
      bootstrapSettled: false,
    };
  },
}));
vi.mock("@/components/chat/ChannelSidebar", () => ({
  default: ({ onSettingsClick }: { onSettingsClick: () => void }) => (
    <button onClick={onSettingsClick}>Settings test</button>
  ),
}));
vi.mock("@/components/chat/ChatHeader", () => ({
  ChatHeader: ({ onMenuClick }: { onMenuClick: () => void }) => (
    <button onClick={onMenuClick}>Menu test</button>
  ),
}));
vi.mock("@/components/chat/ServerList", () => ({ default: () => null }));
vi.mock("@/components/chat/UserPanel", () => ({ default: () => null }));
vi.mock("@/components/chat/ProfileModalHost", () => ({ default: () => null }));
import ProfileStudioHost from "@/components/chat/ProfileStudioHost";
import ProfileEditorModal from "@/components/chat/ProfileEditorModal";
import { CollectiblePicker } from "@/components/chat/collectibles/CollectiblePicker";
import { dispatchOpenProfileStudioEvent } from "@/lib/profile-studio-events";
vi.mock("@/components/profile-board/ProfileStudio", () => ({
  default: () => null,
}));
vi.mock("@/components/chat/MessageInput", () => ({
  default: () => null,
  ComposerReadOnly: () => null,
}));
vi.mock("@/components/chat/VoiceStandbyLauncher", () => ({
  VoiceStandbyLauncher: () => null,
}));
vi.mock("@/components/chat/SiteAnnouncementBanner", () => ({
  SiteAnnouncementBanner: () => null,
}));
vi.mock("@/components/chat/AppTitleBar", () => ({
  WebAppTitleBar: () => null,
}));

// Deliver a decoded Dispatch through the real chat gateway without opening a
// socket. Keep the store, reducer, read coalescing and chat view hook together.
const wire = vi.hoisted(() => ({
  receive: (_frame: ChatGatewayServerMessage): void => {
    throw new Error("Chat gateway did not register a message handler");
  },
  get: vi.fn(),
  put: vi.fn(async (_path: string, _body: unknown, _options?: unknown) => ({})),
}));

vi.mock("react-dom", async (original) => {
  const real = await original<typeof import("react-dom")>();
  return { ...real, flushSync: vi.fn(real.flushSync) };
});

vi.mock("@/lib/realtime-socket", async (original) => {
  const real = await original<typeof import("@/lib/realtime-socket")>();
  return {
    ...real,
    RealtimeSocket: class extends real.RealtimeSocket<ChatGatewayServerMessage> {
      constructor(
        options: RealtimeSocketOptions<ChatGatewayServerMessage, SocketTicket>,
      ) {
        super(options);
        if (options.label === "ChatGW") wire.receive = options.hooks.message;
      }
    },
  };
});

vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  apiGet: wire.get,
  apiPut: wire.put,
}));
vi.mock("@/lib/reconnect-sound-guard", async (original) => ({
  ...(await original<typeof import("@/lib/reconnect-sound-guard")>()),
  areReconnectSoundsSuppressed: () => true,
}));

const id = "read-on-arrival";
const path = `/api/channels/${id}/read-state`;
const before = useChatStore.getState();

function row(n: number, author = "other"): Message {
  return {
    id: `m${n}`,
    author_id: author,
    channel_id: id,
    is_pinned: false,
    content: `Message ${n}`,
    created_at: new Date(Date.UTC(2026, 11, 20, 12, 0, n)).toISOString(),
  };
}

function open() {
  const view = renderHook(() => useChatArea({ channelId: id }));
  act(() => view.result.current.handleAtBottom(true, "opened"));
  return view;
}

function readAt() {
  return useChatStore.getState().readStates[id];
}

async function deliver(
  message: Message,
  source: "gateway" | "backfill" = "gateway",
) {
  await act(async () => {
    if (source === "gateway") {
      wire.receive({
        op: GatewayOp.Dispatch,
        d: { event: "MESSAGE_CREATE", data: message },
      });
    } else {
      const { dispatch, messages } = useChatStore.getState();
      dispatch({
        type: "SET_MESSAGES",
        channelId: id,
        messages: [...messages, message],
      });
      // loadMessages can win the race with the separate channel summary.
    }
  });
  // Let a read scheduled for after placement run before checking for no PUT.
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
  });
  // A missing frame or a stale store must never count as an unread success.
  expect(useChatStore.getState().messages.at(-1)?.id).toBe(message.id);
  expect(useChatStore.getState().lastMessageAt[id]).toBe(
    source === "gateway" ? message.created_at : row(1).created_at,
  );
}

function unread() {
  expect.soft(wire.put).not.toHaveBeenCalled();
  expect.soft(readAt()).toBe(row(1).created_at);
}

async function readOnce(message: Message) {
  await waitFor(() => expect(readAt()).toBe(message.created_at));
  expect(wire.put).toHaveBeenCalledTimes(1);
  expect(wire.put).toHaveBeenCalledWith(
    path,
    {},
    expect.objectContaining({
      signal: expect.anything(),
    }),
  );
}

describe("reading the open channel on arrival", () => {
  let hidden = false;

  beforeEach(() => {
    vi.mocked(flushSync).mockClear();
    vi.spyOn(console, "error");
    wire.put.mockClear();
    wire.get.mockReset();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    hidden = false;
    const { dispatch } = before;
    const actions = createChatActions(useChatStore.getState, dispatch);
    const gateway = createChatGateway(useChatStore.getState, dispatch, actions);
    const first = row(1);
    useChatStore.setState({
      actions,
      gateway,
      activeChannelId: id,
      user: { id: "self", username: "reader" },
      channels: [
        {
          id,
          name: "Chat",
          channel_type: "text",
          position: 0,
          created_at: first.created_at,
        },
      ],
      messages: [first],
      messagesByChannelId: { [id]: [first] },
      messagesLoadedByChannelId: { [id]: true },
      lastMessageAt: { [id]: first.created_at },
      readStates: { [id]: first.created_at },
      scrollPositions: {},
      jumpAnchors: {},
    });
  });

  afterEach(() => {
    cleanup();
    useChatStore.setState(before, true);
    const errors = vi.mocked(console.error).mock.calls;
    vi.restoreAllMocks();
    expect(errors.flat().join(" ")).not.toContain("flushSync");
  });

  describe.each(["gateway", "backfill"] as const)("%s", (source) => {
    it("keeps a blurred arrival unread until focus and keeps the separator", async () => {
      const view = open();
      vi.mocked(document.hasFocus).mockReturnValue(false);
      fireEvent(window, new Event("blur"));
      const next = row(2);
      await deliver(next, source);
      unread();
      expect(view.result.current.localState.unreadCount).toBe(1);
      vi.mocked(document.hasFocus).mockReturnValue(true);
      fireEvent(window, new Event("focus"));
      await readOnce(next);
      expect(view.result.current.localState.unreadCount).toBe(0);
      expect(view.result.current.localState.unreadSeparatorId).toBe(next.id);
    });

    it("keeps a focused reader's arrival unread above the end", async () => {
      const view = open();
      act(() => view.result.current.handleAtBottom(false));
      const next = row(2);
      await deliver(next, source);
      unread();
      act(() => view.result.current.handleAtBottom(true));
      await readOnce(next);
    });

    it("reads a focused arrival at the end without another scroll", async () => {
      const view = open();
      act(() => view.result.current.handleInitialScrollSettled());
      const next = row(2);
      await deliver(next, source);
      await readOnce(next);
    });
  });

  it.each(["first", "last"])(
    "reads the backfill once when its summary arrives %s",
    async (order) => {
      open();
      const next = row(2);
      const { actions } = useChatStore.getState();
      let answer!: (result: unknown) => void;
      wire.get.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const summary = actions.loadReadStates();
      const finish = () =>
        act(async () => {
          answer({
            read_states: [{ channel_id: id, last_read_at: row(1).created_at }],
            last_messages: [
              { channel_id: id, last_message_at: next.created_at },
            ],
          });
          await summary;
        });
      if (order === "first") {
        await finish();
        unread();
      }
      wire.get.mockResolvedValueOnce([row(1), next]);
      await act(async () => {
        await actions.loadMessages(id);
      });
      await readOnce(next);
      if (order === "last") await finish();
      expect(useChatStore.getState().lastMessageAt[id]).toBe(next.created_at);
      await readOnce(next);
    },
  );

  it("waits for a loaded jump even before the list starts moving", async () => {
    const view = open();
    act(() => {
      void view.result.current.handleJumpToMessage(row(1).id);
    });
    await deliver(row(2));
    unread();
  });

  it.each(["first frame", "returning focus"])(
    "waits for an older page on %s",
    async (when) => {
      const view = open();
      let answer!: () => void;
      wire.get.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = () => resolve([]);
        }),
      );
      const next = row(2);
      if (when === "returning focus") {
        vi.mocked(document.hasFocus).mockReturnValue(false);
        fireEvent(window, new Event("blur"));
      }
      act(() => {
        wire.receive({
          op: GatewayOp.Dispatch,
          d: { event: "MESSAGE_CREATE", data: next },
        });
      });
      let pending!: Promise<void>;
      act(() => {
        pending = view.result.current.handleLoadMore();
      });
      expect(wire.get).toHaveBeenCalledOnce();
      if (when === "returning focus") {
        vi.mocked(document.hasFocus).mockReturnValue(true);
        fireEvent(window, new Event("focus"));
      }
      await act(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
      });
      unread();
      await act(async () => {
        answer();
        await pending;
      });
      await readOnce(next);
    },
  );

  it("does not read after the reader leaves before placement", async () => {
    const view = open();
    act(() => {
      wire.receive({
        op: GatewayOp.Dispatch,
        d: { event: "MESSAGE_CREATE", data: row(2) },
      });
    });
    view.unmount();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    unread();
  });

  it("does not read while the document is hidden even with focus", async () => {
    open();
    hidden = true;
    fireEvent(document, new Event("visibilitychange"));
    const next = row(2);
    await deliver(next);
    unread();
    hidden = false;
    fireEvent(document, new Event("visibilitychange"));
    await readOnce(next);
  });

  it("leaves an active channel unread until its view opens", async () => {
    const next = row(2);
    await deliver(next);
    unread();
    open();
    await readOnce(next);
  });

  it("does not read a detached page even at its loaded end", async () => {
    const view = open();
    act(() => view.result.current.setLocalState({ isDetached: true }));
    act(() => view.result.current.handleAtBottom(true));
    await deliver(row(2));
    unread();
  });

  it.each(["jump", "saved place"])(
    "does not read while loading a %s",
    async (target) => {
      const { actions } = useChatStore.getState();
      let finish: (() => void) | undefined;
      vi.spyOn(actions, "loadMessagesAround").mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                hasMoreBefore: false,
                hasMoreAfter: false,
                stale: true,
              });
          }),
      );
      if (target === "saved place") {
        useChatStore.setState({ scrollPositions: { [id]: "older" } });
      }
      const view = open();
      let pending: Promise<void> | undefined;
      if (target === "jump") {
        act(() => {
          pending = view.result.current.handleJumpToMessage("older");
        });
      }
      try {
        expect(actions.loadMessagesAround).toHaveBeenCalledOnce();
        await deliver(row(2));
        unread();
      } finally {
        await act(async () => {
          finish?.();
          await pending;
        });
      }
    },
  );

  it("does not read a blurred arrival on focus above the end", async () => {
    const view = open();
    act(() => view.result.current.handleAtBottom(false));
    vi.mocked(document.hasFocus).mockReturnValue(false);
    fireEvent(window, new Event("blur"));
    const next = row(2);
    await deliver(next);
    unread();
    vi.mocked(document.hasFocus).mockReturnValue(true);
    fireEvent(window, new Event("focus"));
    expect(view.result.current.localState.unreadCount).toBe(1);
    unread();
    act(() => view.result.current.handleAtBottom(true));
    await readOnce(next);
    expect(view.result.current.localState.unreadCount).toBe(0);
  });

  it.each(["following", "blurred", "scrolled"])(
    "shows the correct DM count on the first frame while %s",
    async (place) => {
      useChatStore.setState({
        dmChannels: [
          { id, name: "Chat", recipient: { id: "other", username: "other" } },
        ],
      });
      const tabs = render(<MobileTabBar />);
      const label = () =>
        tabs.container
          .querySelector('[data-tab="messages"]')
          ?.getAttribute("aria-label");
      const view = open();
      if (place === "scrolled")
        act(() => view.result.current.handleAtBottom(false));
      if (place === "blurred") {
        vi.mocked(document.hasFocus).mockReturnValue(false);
        fireEvent(window, new Event("blur"));
      }
      const data = row(2);
      act(() => {
        wire.receive({
          op: GatewayOp.Dispatch,
          d: { event: "MESSAGE_CREATE", data },
        });
      });
      // A transient commit is harmless if it is gone before paint.
      const expected =
        place === "following" ? "Messages" : "Messages, 1 unread";
      let first: string | null | undefined;
      await act(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            first = label();
            resolve();
          }),
        );
      });
      expect(first).toBe(expected);
      expect(label()).toBe(expected);
      expect(flushSync).toHaveBeenCalledTimes(place === "following" ? 1 : 0);
      if (place !== "following") unread();
    },
  );

  it("skips the flush if another device has already read the arrival", async () => {
    open();
    act(() =>
      useChatStore.getState().dispatch({
        type: "UPDATE_READ_STATE",
        channelId: id,
        timestamp: row(2).created_at,
      }),
    );
    await deliver(row(2));
    expect(wire.put).not.toHaveBeenCalled();
    expect(flushSync).not.toHaveBeenCalled();
  });

  function readCommits() {
    const commits: string[] = [];
    renderHook(() => {
      const at = useChatStore((s) => s.readStates[id]);
      useLayoutEffect(() => {
        commits.push(at);
      });
    });
    return commits;
  }

  it("covers the newest of 20 arrivals in one batch", async () => {
    open();
    const commits = readCommits();
    await act(async () => {
      for (let n = 2; n <= 21; n++) {
        wire.receive({
          op: GatewayOp.Dispatch,
          d: { event: "MESSAGE_CREATE", data: row(n) },
        });
      }
    });
    await waitFor(() => expect(readAt()).toBe(row(21).created_at));
    expect(wire.put).toHaveBeenCalledTimes(1);
    expect(flushSync).toHaveBeenCalledOnce();
    expect(commits).toEqual([row(1).created_at, row(21).created_at]);
  });

  it.each([
    "before unread",
    "after unread",
    "after response",
    "response first",
  ])(
    "keeps another device's explicit unread with the PUT echo %s",
    async (order) => {
      const first = Promise.withResolvers<object>();
      wire.put.mockReturnValueOnce(first.promise);
      const actions = useChatStore.getState().actions;
      const broadcast = (n: number, unread = false) => {
        const mark = { channel_id: id, last_read_at: row(n).created_at };
        wire.receive({
          op: GatewayOp.Dispatch,
          d: {
            event: "READ_STATE_UPDATE",
            data: unread ? { ...mark, mark_unread: true } : mark,
          },
        });
      };
      await act(async () => {
        actions.markChannelRead(id, row(2).created_at);
        if (order !== "response first")
          actions.markChannelRead(id, row(4).created_at);
        if (order === "before unread") broadcast(3);
        const finish = async () => {
          first.resolve({ last_read_at: row(3).created_at });
          await first.promise;
        };
        if (order === "response first") await finish();
        broadcast(1, true);
        expect.soft(readAt()).toBe(row(1).created_at);
        if (order === "after unread") broadcast(3);
        if (order !== "response first") await finish();
        if (order === "after response" || order === "response first")
          broadcast(3);
      });
      expect(readAt()).toBe(row(1).created_at);
      expect(wire.put).toHaveBeenCalledOnce();
    },
  );
  it("keeps a later DM read visible across the first PUT's broadcast", async () => {
    open();
    const first = Promise.withResolvers<object>();
    wire.put.mockReturnValueOnce(first.promise);
    await deliver(row(2));
    await deliver(row(4));
    act(() => {
      wire.receive({
        op: GatewayOp.Dispatch,
        d: {
          event: "READ_STATE_UPDATE",
          data: { channel_id: id, last_read_at: row(3).created_at },
        },
      });
    });
    expect(readAt()).toBe(row(4).created_at);
    await act(async () => {
      first.resolve({ last_read_at: row(3).created_at });
      await first.promise;
    });
    expect(readAt()).toBe(row(4).created_at);
    expect(wire.put).toHaveBeenCalledTimes(2);
  });

  it("coalesces 20 arrivals behind an unfinished read", async () => {
    useChatStore.setState({
      dmChannels: [
        { id, name: "Chat", recipient: { id: "other", username: "other" } },
      ],
    });
    const tabs = render(<MobileTabBar />);
    const label = () =>
      tabs.container
        .querySelector('[data-tab="messages"]')
        ?.getAttribute("aria-label");
    const view = open();
    act(() => view.result.current.handleInitialScrollSettled());
    let finish!: () => void;
    const firstWrite = new Promise<object>((resolve) => {
      finish = () => resolve({});
    });
    wire.put.mockReturnValueOnce(firstWrite);
    try {
      await deliver(row(2));
      await waitFor(() => expect(wire.put).toHaveBeenCalledOnce());
      for (let n = 3; n <= 21; n++) {
        await deliver(row(n));
        if (n === 3 || n === 21) expect.soft(label()).toBe("Messages");
      }
      expect(wire.put).toHaveBeenCalledOnce();
    } finally {
      await act(async () => {
        finish();
        await firstWrite;
      });
    }
    await waitFor(() => expect(readAt()).toBe(row(21).created_at));
    expect(wire.put).toHaveBeenCalledTimes(2);
    expect(label()).toBe("Messages");
  });

  it("does not read history just because a later page ends with my old message", async () => {
    const view = open();
    act(() => {
      useChatStore.setState({ lastMessageAt: { [id]: row(10).created_at } });
      view.result.current.setLocalState({
        isDetached: true,
        hasMoreAfterAnchor: true,
      });
      view.result.current.handleAtBottom(false);
    });
    wire.get.mockResolvedValueOnce({
      messages: [row(2), row(3, "self")],
      hasMoreAfter: true,
    });
    await act(async () => {
      await view.result.current.handleLoadAfter();
    });
    expect(useChatStore.getState().messages.at(-1)?.id).toBe(row(3).id);
    expect(view.result.current.localState.isDetached).toBe(true);
    unread();
  });

  it("reads my confirmation when another message followed the pending row", async () => {
    const view = open();
    const own = { ...row(3, "self"), nonce: "earlier-slot" };
    act(() => {
      view.result.current.handleAtBottom(false);
      useChatStore.getState().dispatch({
        type: "APPEND_MESSAGE",
        message: { ...own, id: "pending", pending: true },
      });
    });
    await deliver(row(2));
    unread();
    act(() => {
      wire.receive({
        op: GatewayOp.Dispatch,
        d: { event: "MESSAGE_CREATE", data: own },
      });
    });
    expect(useChatStore.getState().messages.map((m) => m.id)).toEqual([
      "m1",
      "m3",
      "m2",
    ]);
    await readOnce(own);
  });

  it.each(["local echo", "another device"])(
    "keeps my own message read above the end (%s)",
    async (kind) => {
      const view = open();
      act(() => view.result.current.handleAtBottom(false));
      const own = { ...row(2, "self"), nonce: "send-2" };
      if (kind === "local echo") {
        act(() =>
          useChatStore.getState().dispatch({
            type: "APPEND_MESSAGE",
            message: { ...own, id: "pending-2", pending: true },
          }),
        );
      }
      await deliver(own);
      await readOnce(own);
    },
  );

  describe("when another surface covers the mounted chat", () => {
    beforeAll(async () => {
      // The app loads these on first use. Compile them before any test's clock
      // starts: on a busy machine that alone can outlast a test's limit.
      await import("@/components/chat/SettingsModal");
      await import("@/components/chat/ServerSettingsModal");
      await import("@/components/chat/DMCallRegion");
    }, 180_000);
    const beforeCall = useCallStore.getState();
    const beforeVoice = useCallVoiceStore.getState();
    afterEach(() => {
      cleanup();
      closeSettings();
      useCallStore.setState(beforeCall, true);
      useCallVoiceStore.setState(beforeVoice, true);
      vi.unstubAllGlobals();
    });
    it.each([
      ["settings", 1280, true],
      ["sidebar", 390, true],
      ["sidebar", 767, true],
      ["sidebar", 768, false],
      ["uncovered", 390, false],
      ["uncovered", 1280, false],
    ] as const)(
      "checks %s at %i before marking the mounted chat read",
      async (which, width, covered) => {
        const scroller = await mount(width);
        if (which === "settings") {
          fireEvent.click(screen.getByText("Settings test"));
          await screen.findByRole(
            "dialog",
            { name: /Server settings/i },
            { timeout: 5000 },
          );
        } else if (which === "sidebar") {
          fireEvent.click(screen.getByText("Menu test"));
          const description = await screen.findByText(
            "Choose a server, direct message, or channel.",
          );
          expect(
            description
              .closest("[data-dialog-root-id]")
              ?.classList.contains("md:hidden"),
          ).toBe(true);
        }
        expect(document.hasFocus()).toBe(true);
        expect(document.hidden).toBe(false);
        expect(wire.put).not.toHaveBeenCalled();
        await deliver(row(2));
        expect(
          screen.getByText("Message 2").closest("[data-message-scroller]"),
        ).toBe(scroller);
        if (covered) unread();
        else await readOnce(row(2));
      },
    );

    async function mount(width: number, dm = false) {
      vi.stubGlobal("innerWidth", width);
      expect(isMobileViewport()).toBe(width < 768);
      vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(640);
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(640);
      vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(
        function (this: HTMLElement) {
          return this.parentElement;
        },
      );
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private cb: ResizeObserverCallback) {}
          observe(target: Element) {
            const height = target.hasAttribute("data-message-scroller")
              ? 640
              : 48;
            const rect = new DOMRect(0, 0, width, height);
            queueMicrotask(() => {
              if (target.isConnected)
                this.cb(
                  [
                    {
                      target,
                      contentRect: rect,
                      borderBoxSize: [{ blockSize: height, inlineSize: width }],
                    } as unknown as ResizeObserverEntry,
                  ],
                  this as ResizeObserver,
                );
            });
          }
          unobserve() {}
          disconnect() {}
        },
      );
      seedServer(adminRoles);
      wire.get.mockResolvedValue([]);
      render(
        dm ? (
          <ChatArea
            isDM
            channelName="DM"
            channelId={id}
            onMenuClick={() => {}}
          />
        ) : (
          <ChatPage />
        ),
      );
      const scroller = (await screen.findByText("Message 1")).closest(
        "[data-message-scroller]",
      );
      expect(scroller).toBeTruthy();
      // Let the real virtual list finish opening before showing a cover.
      await act(async () => {
        for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
      });
      return scroller;
    }

    function channelSettings() {
      return render(
        <ChannelSettingsModal
          open
          serverId="s-1"
          channel={useChatStore.getState().channels[0]}
          onClose={() => {}}
        />,
      );
    }

    it.each(["user", "channel", "stacked", "blurred", "backfill"])(
      "waits for a focused return from %s settings",
      async (kind) => {
        await mount(1280);
        const user = kind === "user" || kind === "stacked";
        if (user) {
          render(<SettingsHost />);
          act(() => openSettings());
          await screen.findByRole(
            "dialog",
            { name: /^Settings$/i },
            { timeout: 5000 },
          );
        }
        const channel = kind === "user" ? null : channelSettings();
        if (channel)
          await screen.findByRole("dialog", { name: /Channel settings/i });
        await deliver(row(2), kind === "backfill" ? "backfill" : "gateway");
        unread();
        if (kind === "blurred") {
          vi.mocked(document.hasFocus).mockReturnValue(false);
          fireEvent.blur(window);
        }
        channel?.unmount();
        await act(async () => {});
        if (kind === "stacked" || kind === "blurred") unread();
        if (user) act(() => closeSettings());
        if (kind === "blurred") {
          vi.mocked(document.hasFocus).mockReturnValue(true);
          fireEvent.focus(window);
        }
        await readOnce(row(2));
      },
    );

    it("reads when the open mobile drawer becomes a desktop sidebar", async () => {
      await mount(767);
      fireEvent.click(screen.getByText("Menu test"));
      await screen.findByText("Choose a server, direct message, or channel.");
      await deliver(row(2));
      unread();
      vi.stubGlobal("innerWidth", 768);
      fireEvent(window, new Event("resize"));
      await readOnce(row(2));
    });

    it.each(["expanded", "chat-hidden", "end-call", "inline"])(
      "reads a DM only while chat is shown (%s)",
      async (kind) => {
        useCallStore.setState({
          channelId: id,
          hasJoinedSFU: true,
          status: "active",
        });
        useCallVoiceStore.setState({
          joined: true,
          gridItems: [
            {
              id: "share",
              userId: "other",
              name: "Other",
              stream: null,
              isLocal: false,
              type: "screen",
              isStreaming: true,
              isMuted: false,
              isDeafened: false,
            },
          ],
        });
        useChatStore.setState({
          voiceChannelStates: {
            [id]: [
              {
                user_id: "other",
                name: "Other",
                self_mute: false,
                self_deaf: false,
                self_video: false,
                self_stream: true,
              },
            ],
          },
        });
        const list = await mount(1280, true);
        const mode = kind === "expanded" ? "expanded" : "chat-hidden";
        const toggle = await screen.findByText(mode);
        if (kind !== "inline") fireEvent.click(toggle);
        expect(
          toggle
            .closest("[data-call-region]")
            ?.getAttribute("data-call-region"),
        ).toBe(kind === "inline" ? "inline" : mode);
        await deliver(row(2));
        expect(
          screen.getByText("Message 2").closest("[data-message-scroller]"),
        ).toBe(list);
        if (kind !== "inline") {
          unread();
          if (kind === "end-call") {
            act(() => {
              useCallStore.setState(beforeCall, true);
              useChatStore.setState({ voiceChannelStates: {} });
            });
            expect(document.querySelector("[data-call-region]")).toBeNull();
          } else fireEvent.click(toggle);
        }
        await readOnce(row(2));
      },
    );

    it.each(["editor", "picker", "studio"] as const)(
      "waits through the %s profile surface",
      async (kind) => {
        // The full chat page already owns a Studio host. Mount one chat area here.
        await mount(1280, true);
        const surfaces = {
          editor: <ProfileEditorModal open onClose={() => {}} />,
          picker: (
            <CollectiblePicker
              kind="nameplate"
              displayName="Reader"
              open
              onClose={() => {}}
              onApplied={() => {}}
            />
          ),
          studio: <ProfileStudioHost />,
        };
        const view = render(surfaces[kind]);
        if (kind === "studio") act(() => dispatchOpenProfileStudioEvent());
        await screen.findByRole("dialog");
        await deliver(row(2));
        unread();
        view.unmount();
        await readOnce(row(2));
      },
    );

    it("rechecks the list when settings close above the end", async () => {
      seedServer(adminRoles);
      const view = open();
      const cover = channelSettings();
      await deliver(row(2));
      unread();
      act(() => view.result.current.handleAtBottom(false));
      cover.unmount();
      await act(async () => {});
      unread();
      act(() => view.result.current.handleAtBottom(true));
      await readOnce(row(2));
    });

    it("does not read between two settings surfaces in the same commit", async () => {
      await mount(1280);
      const cover = channelSettings();
      await deliver(row(2));
      unread();
      cover.rerender(<ProfileEditorModal open onClose={() => {}} />);
      await act(async () => {});
      unread();
      cover.unmount();
      await readOnce(row(2));
    });

    it.each(["covered", "blurred", "hidden"])(
      "keeps the unread banner through a delayed jump to the present while %s",
      async (kind) => {
        seedServer(adminRoles);
        const view = open();
        act(() => view.result.current.handleAtBottom(false));
        vi.mocked(document.hasFocus).mockReturnValue(false);
        fireEvent.blur(window);
        const next = row(2);
        await deliver(next);
        vi.mocked(document.hasFocus).mockReturnValue(true);
        fireEvent.focus(window);
        const banner = {
          unreadCount: 1,
          unreadSince: next.created_at,
          unreadSeparatorId: next.id,
        };
        expect(view.result.current.localState).toMatchObject(banner);
        unread();
        let finish!: () => void;
        wire.get.mockReturnValueOnce(
          new Promise((resolve) => {
            finish = () => resolve([row(1), next]);
          }),
        );
        let pending!: Promise<void>;
        act(() => {
          pending = view.result.current.handleJumpToPresent();
        });
        expect(wire.get).toHaveBeenCalledOnce();
        const cover = kind === "covered" ? channelSettings() : null;
        if (kind === "hidden") {
          hidden = true;
          fireEvent(document, new Event("visibilitychange"));
        } else if (kind === "blurred") {
          vi.mocked(document.hasFocus).mockReturnValue(false);
          fireEvent.blur(window);
        }
        await act(async () => {
          finish();
          await pending;
        });
        expect(useChatStore.getState().messages.at(-1)?.id).toBe("m2");
        act(() => view.result.current.handleAtBottom(true, "settled"));
        unread();
        expect.soft(view.result.current.localState).toMatchObject(banner);
        if (cover) cover.unmount();
        else if (kind === "hidden") {
          hidden = false;
          fireEvent(document, new Event("visibilitychange"));
        } else {
          vi.mocked(document.hasFocus).mockReturnValue(true);
          fireEvent.focus(window);
        }
        await readOnce(next);
        expect(view.result.current.localState).toMatchObject({
          unreadCount: 0,
          unreadSince: null,
          unreadSeparatorId: next.id,
        });
      },
    );

    it("waits for the first connection screen to release the chat", async () => {
      seedServer(adminRoles);
      useChatStore.setState({ connected: false, connectStep: 1 });
      const view = renderHook(() => useChatArea({ channelId: id }), {
        wrapper: ConnectionOverlay,
      });
      expect(document.querySelector("[inert]")).toBeTruthy();
      act(() => view.result.current.handleAtBottom(true, "opened"));
      await deliver(row(2), "backfill");
      unread();
      act(() => useChatStore.setState({ connected: true, connectStep: 3 }));
      await waitFor(() => expect(document.querySelector("[inert]")).toBeNull());
      await readOnce(row(2));
    });

    it("opens at the saved end behind settings with the unread separator", async () => {
      seedServer(adminRoles);
      const messages = [row(1), row(2)];
      useChatStore.setState({
        messages,
        messagesByChannelId: { [id]: messages },
        lastMessageAt: { [id]: row(2).created_at },
        scrollPositions: { [id]: "BOTTOM" },
      });
      const cover = channelSettings();
      const view = renderHook(() => useChatArea({ channelId: id }));
      await waitFor(() =>
        expect(view.result.current.localState.openedChannelId).toBe(id),
      );
      act(() => view.result.current.handleAtBottom(true, "opened"));
      unread();
      expect.soft(view.result.current.unreadSeparatorId).toBe("m2");
      cover.unmount();
      await readOnce(row(2));
    });
  });
});

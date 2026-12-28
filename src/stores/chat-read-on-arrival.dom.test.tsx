// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
});

// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { chatReducer, initialState } from "@/lib/chat-reducer";
import { useChatArea } from "../useChatArea";

const mocks = vi.hoisted(() => {
  const state = {
    messages: [],
    messagesByChannelId: {},
    messagesLoadedByChannelId: {},
    messageHasMoreBeforeByChannelId: {},
    messageHasMoreAfterByChannelId: {},
    pinnedMessages: [],
    pinsLoadedByChannelId: {},
    loadingPins: false,
    user: { id: "user-1" },
    members: [],
    typingUsers: {},
    channels: [],
    dmChannels: [],
    notifications: [] as Array<{ id: string; is_read: boolean }>,
    activeServerId: "server-1",
    activeChannelId: "channel-1",
    onlineUsers: new Set<string>(),
    scrollPositions: {},
    scrollOffsets: {} as Record<string, number>,
    jumpAnchors: {},
    readStates: {},
    lastMessageAt: {},
  };

  const loadMessages = vi.fn().mockResolvedValue({
    messages: [],
    hasMoreBefore: false,
    hasMoreAfter: false,
  });

  const actions = {
    loadMessages,
    loadMessagesAround: vi.fn(),
    loadMessagesAfter: vi.fn(),
    sendMessage: vi.fn(),
    sendTyping: vi.fn(),
    unpinMessage: vi.fn(),
    pinMessage: vi.fn(),
    loadPins: vi.fn(),
    refreshMessageEmbeds: vi.fn(),
    markChannelRead: vi.fn(),
    markNotificationsRead: vi.fn(),
    dispatch: vi.fn(),
  };

  const useChatStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  );

  const toastError = vi.fn();

  return { state, actions, loadMessages, useChatStore, toastError };
});

vi.mock("@/components/ui/toast", () => ({
  toast: { error: mocks.toastError },
}));

vi.mock("@/stores/chat-store", () => ({
  useChatStore: mocks.useChatStore,
  useChatActions: () => mocks.actions,
}));

vi.mock("@/lib/api-client", () => ({ apiPost: vi.fn() }));
vi.mock("../removable-member", () => ({ canRemoveMember: vi.fn(() => false) }));
vi.mock("@/lib/chat-scroll-debug", () => ({ debugChatScroll: vi.fn() }));
vi.mock("@/lib/display-name", () => ({ getDisplayName: vi.fn() }));
vi.mock("@/lib/gif-picker", () => ({ getGifAttachmentProvider: vi.fn() }));
vi.mock("@/lib/notification-helpers", () => ({
  getUnreadNotificationIdsForMessage: vi.fn(() => []),
}));
vi.mock("@/lib/permissions", () => ({
  hasPermission: vi.fn(() => true),
  PERMISSIONS: {},
}));
vi.mock("@/lib/reconnect-sound-guard", () => ({
  areReconnectSoundsSuppressed: vi.fn(() => true),
  shouldPlayCurrentChannelMessageSound: vi.fn(() => false),
}));
vi.mock("@/lib/sounds", () => ({ playMessageReceived: vi.fn() }));
vi.mock("@/stores/useSoundSettingsStore", () => ({
  isSoundEnabled: vi.fn(() => false),
}));

describe("useChatArea lifecycle", () => {
  beforeEach(() => {
    // Also drops an answer a failed test left queued. `mockClear` keeps it,
    // and a later test that got one that never settles would hang.
    mocks.loadMessages.mockReset().mockResolvedValue({
      messages: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
    mocks.actions.refreshMessageEmbeds.mockClear();
    mocks.state.notifications = [];
    mocks.state.messagesByChannelId = {};
    mocks.state.messagesLoadedByChannelId = {};
    mocks.state.messageHasMoreBeforeByChannelId = {};
    mocks.state.messageHasMoreAfterByChannelId = {};
    mocks.state.scrollPositions = {};
    mocks.state.scrollOffsets = {};
    mocks.state.readStates = {};
    mocks.state.messages = [];
    mocks.state.activeChannelId = "channel-1";
    mocks.actions.dispatch.mockClear();
    mocks.actions.markChannelRead.mockClear();
    mocks.toastError.mockClear();
    mocks.actions.loadMessagesAround.mockReset().mockResolvedValue({
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
  });

  const newest = {
    id: "msg-9",
    channel_id: "channel-1",
    created_at: "2026-01-02",
  };
  const older = {
    id: "msg-1",
    channel_id: "channel-1",
    created_at: "2026-01-01",
  };

  /**
   * A channel opened on a target older than its loaded messages, with the fetch
   * for it held until `answer`: the target arrives, or the fetch comes back
   * empty-handed.
   */
  function openOnOlder(target: "saved place" | "pending jump") {
    let answer!: (found: boolean, superseded?: boolean) => Promise<void>;
    mocks.actions.loadMessagesAround.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = (found, superseded) =>
          act(async () => {
            if (found) mocks.state.messages = [older] as never[];
            resolve({
              hasMoreBefore: false,
              hasMoreAfter: found,
              stale: superseded,
            });
          });
      }),
    );
    mocks.state.messages = [newest] as never[];
    mocks.state.messagesByChannelId = { "channel-1": [newest] };
    mocks.state.messagesLoadedByChannelId = { "channel-1": true };
    mocks.state.readStates = { "channel-1": "2026-01-01" };
    if (target === "saved place") {
      mocks.state.scrollPositions = { "channel-1": "msg-1" };
    }
    // A focused window, or nothing would be marked read either way.
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    onTestFinished(() => focus.mockRestore());
    const onJumped = vi.fn();
    const hook = renderHook(
      ({ channelId }) =>
        useChatArea({
          channelId,
          jumpToMessageId: target === "pending jump" ? "msg-1" : null,
          onJumped,
        }),
      { initialProps: { channelId: "channel-1" } },
    );
    return { hook, answer, onJumped };
  }

  /** What a list sitting at the end reports, and a scroll away and back. */
  function listReports(hook: ReturnType<typeof openOnOlder>["hook"]) {
    act(() => {
      hook.result.current.handleInitialScrollSettled();
      hook.result.current.handleScrollRangeChange("msg-9", 0, true);
      hook.result.current.handleAtBottom(false);
      hook.result.current.handleAtBottom(true);
    });
  }

  /** Every write of the saved place, and every "read". */
  const writes = () => [
    ...mocks.actions.dispatch.mock.calls.filter(([action]) =>
      ["SET_SCROLL_POSITION", "CLEAR_JUMP_ANCHOR"].includes(action.type),
    ),
    ...mocks.actions.markChannelRead.mock.calls,
  ];

  const targets = ["saved place", "pending jump"] as const;

  it.each(targets)(
    "opens at the end while an older %s is fetched, then goes to it",
    async (target) => {
      const { hook, answer, onJumped } = openOnOlder(target);
      const opening = {
        openedChannelId: "channel-1",
        anchorScrollId: "BOTTOM",
        initialScrollAlign: "end",
        isDetached: false,
      };
      expect(hook.result.current.localState).toMatchObject(opening);

      listReports(hook);
      expect(writes()).toEqual([]);
      expect(onJumped).not.toHaveBeenCalled();

      await answer(true);
      expect(hook.result.current.localState).toMatchObject({
        anchorScrollId: "msg-1",
        isDetached: true,
        restoresSavedPlace: target === "saved place",
      });
    },
  );

  it.each([
    ["the reader left there", "start", undefined],
    ["a jump left", "center", "msg-1"],
  ])("puts a fetched place %s at the %s", async (_, align, anchor) => {
    mocks.state.jumpAnchors = anchor ? { "channel-1": anchor } : {};
    onTestFinished(() => void (mocks.state.jumpAnchors = {}));
    const { hook, answer } = openOnOlder("saved place");

    await answer(true);
    expect(hook.result.current.localState).toMatchObject({
      anchorScrollId: "msg-1",
      initialScrollAlign: align,
      restoresSavedPlace: anchor === undefined,
    });
    // The stored place is what it was: the restore writes none.
    act(() => hook.result.current.handleInitialScrollSettled());
    expect(writes()).toEqual([]);
  });

  it("does not take a place the reader scrolled to for the jump before it", async () => {
    mocks.state.jumpAnchors = { "channel-1": "msg-1" };
    mocks.state.scrollOffsets = { "channel-1": 300 };
    onTestFinished(() => void (mocks.state.jumpAnchors = {}));
    const { hook, answer } = openOnOlder("saved place");

    await answer(true);
    expect(hook.result.current.localState).toMatchObject({
      initialScrollAlign: "start",
      highlightAnchor: false,
      restoresSavedPlace: true,
      savedOffset: 300,
    });
  });

  describe("the place after a jump", () => {
    const rows = [1, 2, 3].map((n) => ({
      id: `msg-${n}`,
      channel_id: "channel-1",
      created_at: `2026-01-01T00:00:0${n}`,
    }));
    const hit = { place: "msg-1", offset: undefined, mark: "msg-1" };
    const kept = () => {
      const { scrollPositions, scrollOffsets, jumpAnchors } = mocks.state;
      const at = (map: Record<string, unknown>) => map["channel-1"];
      return {
        place: at(scrollPositions),
        offset: at(scrollOffsets),
        mark: at(jumpAnchors),
      };
    };

    beforeEach(() => {
      mocks.state.jumpAnchors = {};
      // The real reducer, for what is stored at every moment.
      mocks.actions.dispatch.mockImplementation((action) => {
        const { scrollPositions, scrollOffsets, jumpAnchors } = chatReducer(
          { ...initialState, ...mocks.state } as never,
          action,
        );
        Object.assign(mocks.state, {
          scrollPositions,
          scrollOffsets,
          jumpAnchors,
        });
      });
      return () => {
        mocks.actions.dispatch.mockReset();
        mocks.state.jumpAnchors = {};
      };
    });

    /** A channel open on its newest page, the reader above its end. */
    function opened() {
      mocks.state.messages = [newest] as never[];
      mocks.state.messagesByChannelId = { "channel-1": [newest] };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      const hook = openOn("channel-1");
      act(() => hook.result.current.handleAtBottom(false));
      return hook;
    }

    async function jumpTo(
      hook: ReturnType<typeof openOn>,
      messageId: string,
      loaded: Array<{ id: string }> = rows,
    ) {
      mocks.actions.loadMessagesAround.mockImplementationOnce(async () => {
        mocks.state.messages = loaded as never[];
        return { hasMoreBefore: true, hasMoreAfter: true };
      });
      await act(() => hook.result.current.handleJumpToMessage(messageId));
      act(() => hook.result.current.handleAtBottom(false, "opened"));
    }

    async function jumped() {
      const hook = opened();
      await jumpTo(hook, "msg-1");
      expect(kept()).toEqual(hit);
      return hook;
    }

    const report = (
      hook: ReturnType<typeof openOn>,
      id: string,
      offset: number,
      byReader = true,
    ) =>
      act(() =>
        hook.result.current.handleScrollRangeChange(id, offset, byReader),
      );

    it("is where the reader has read on to, at once", async () => {
      const hook = await jumped();
      report(hook, "msg-2", 30);
      // No wait: the reader can leave right after the report.
      hook.unmount();
      expect(kept()).toEqual({ place: "msg-2", offset: 30, mark: undefined });

      mocks.state.messages = [newest] as never[];
      mocks.actions.loadMessagesAround.mockImplementationOnce(async () => {
        mocks.state.messages = rows as never[];
        return { hasMoreBefore: true, hasMoreAfter: true };
      });
      const again = openOn("channel-1");
      await waitFor(() =>
        expect(again.result.current.localState).toMatchObject({
          anchorScrollId: "msg-2",
          initialScrollAlign: "start",
          savedOffset: 30,
          highlightAnchor: false,
          isDetached: true,
        }),
      );
    });

    /** At the end of the part around the target, with newer rows not loaded. */
    async function atLoadedEnd() {
      const hook = await jumped();
      act(() => hook.result.current.handleAtBottom(true));
      expect(hook.result.current.localState.isDetached).toBe(true);
      return hook;
    }

    it("is kept at the end of the loaded part too, at once", async () => {
      const hook = await atLoadedEnd();
      report(hook, "msg-3", 10);
      const end = { place: "msg-3", offset: 10, mark: undefined };
      expect(kept()).toEqual(end);

      // The next page moves the end away: that is no move of the reader's.
      act(() => hook.result.current.handleAtBottom(false, "last-page"));
      expect(kept()).toEqual(end);
      act(() => hook.result.current.handleAtBottom(true));
      report(hook, "msg-3", 20);
      hook.unmount();
      expect(kept()).toEqual({ ...end, offset: 20 });
    });

    it.each([
      ["nothing", undefined, undefined],
      ["BOTTOM", "BOTTOM", undefined],
      ["the last row", "msg-3", undefined],
      ["the last row, with an old mark", "msg-3", "msg-1"],
    ])(
      "does not replace the end, stored as %s, at a loaded end",
      async (_, place, mark) => {
        const hook = await atLoadedEnd();
        // A list at the real end is cut off from it by a failed refresh.
        mocks.state.scrollPositions = place ? { "channel-1": place } : {};
        mocks.state.jumpAnchors = mark ? { "channel-1": mark } : {};
        report(hook, "msg-2", 10);
        expect(kept()).toEqual({ place, offset: undefined, mark });

        act(() => hook.result.current.handleAtBottom(false));
        report(hook, "msg-1", 10);
        act(() => hook.result.current.handleAtBottom(true));
        report(hook, "msg-2", 20);
        expect(kept()).toEqual({ place: "msg-2", offset: 20, mark: undefined });
      },
    );

    it("is not replaced at a loaded end without a move by the reader", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const hook = await atLoadedEnd();
      report(hook, "msg-3", 10, false);
      act(() => void vi.advanceTimersByTime(500));
      expect(kept()).toEqual(hit);

      // Nor once the reader has gone on from the target.
      report(hook, "msg-2", 30);
      report(hook, "msg-3", 10, false);
      act(() => void vi.advanceTimersByTime(500));
      expect(kept()).toEqual({ place: "msg-2", offset: 30, mark: undefined });
    });

    it("is the end after Jump to present, not a place still waiting", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const hook = await jumped();
      report(hook, "msg-2", 30);
      report(hook, "msg-2", 40, false);
      act(() => hook.result.current.handleAtBottom(true));
      mocks.loadMessages.mockImplementationOnce(async () => {
        // The old rows too, so that only the end keeps the waiting one out.
        mocks.state.messages = [...rows, newest] as never[];
        return { messages: [], hasMoreBefore: true, hasMoreAfter: false };
      });
      await act(() => hook.result.current.handleJumpToPresent());
      expect(hook.result.current.localState.isDetached).toBe(false);
      act(() => void vi.advanceTimersByTime(500));
      report(hook, "msg-3", 10);
      const end = { place: "msg-9", offset: undefined, mark: undefined };
      expect(kept()).toEqual(end);
    });

    it("is stored at once without a jump, once, and never at the real end", () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const hook = opened();
      report(hook, "msg-9", 5, false);
      report(hook, "msg-9", 12);
      const place = { place: "msg-9", offset: 12, mark: undefined };
      expect(kept()).toEqual(place);
      mocks.actions.dispatch.mockClear();
      act(() => void vi.advanceTimersByTime(500));
      expect(mocks.actions.dispatch).not.toHaveBeenCalled();

      // An equal report changes nothing in the store, not even its objects.
      const { scrollPositions, scrollOffsets, jumpAnchors } = mocks.state;
      report(hook, "msg-9", 12);
      expect(mocks.state.scrollPositions).toBe(scrollPositions);
      expect(mocks.state.scrollOffsets).toBe(scrollOffsets);
      expect(mocks.state.jumpAnchors).toBe(jumpAnchors);

      act(() => hook.result.current.handleAtBottom(true));
      report(hook, "msg-9", 30);
      expect(kept()).toEqual({ ...place, place: "BOTTOM", offset: undefined });
    });

    it("is the new target, not a place still waiting to be saved", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const hook = opened();
      report(hook, "msg-9", 12);
      // Loaded too, so that only dropping the waiting save keeps it out.
      await jumpTo(hook, "msg-1", [...rows, newest]);
      act(() => void vi.advanceTimersByTime(500));
      expect(kept()).toEqual(hit);
    });

    it("can be the very place from before the jump", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const hook = opened();
      report(hook, "msg-9", 12);
      act(() => void vi.advanceTimersByTime(500));
      const before = { place: "msg-9", offset: 12, mark: undefined };
      expect(kept()).toEqual(before);

      await jumpTo(hook, "msg-1", [...rows, newest]);
      report(hook, "msg-9", 12);
      act(() => void vi.advanceTimersByTime(500));
      expect(kept()).toEqual(before);
    });

    it("is kept too when the target was in the newest page", async () => {
      mocks.state.messages = rows as never[];
      mocks.state.messagesByChannelId = { "channel-1": rows };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      const hook = renderHook(() =>
        useChatArea({ channelId: "channel-1", jumpToMessageId: "msg-1" }),
      );
      await waitFor(() => expect(kept()).toEqual(hit));
      expect(hook.result.current.localState.isDetached).toBeFalsy();
      act(() => hook.result.current.handleAtBottom(false, "opened"));

      report(hook as never, "msg-2", 30);
      expect(kept()).toEqual({ place: "msg-2", offset: 30, mark: undefined });
    });

    it.each([
      ["the reader did not move", "msg-2", false],
      ["the row on top is not stored", "msg-gone", true],
    ])("stays the target while %s", async (_, id, byReader) => {
      const hook = await jumped();
      report(hook, id, 30, byReader);
      hook.unmount();
      expect(kept()).toEqual(hit);
    });

    it("opens a target still loaded at the top, without a highlight", async () => {
      // As it is today, unlike one that is fetched again: that one is centred.
      const hook = await jumped();
      hook.unmount();
      mocks.state.messagesByChannelId = { "channel-1": rows };
      const again = openOn("channel-1");
      expect(again.result.current.localState).toMatchObject({
        anchorScrollId: "msg-1",
        initialScrollAlign: "start",
        highlightAnchor: false,
        restoresSavedPlace: true,
      });
    });
  });

  it.each(targets)(
    "stays at the end when an older %s cannot be fetched",
    async (target) => {
      const { hook, answer, onJumped } = openOnOlder(target);

      await answer(false);
      expect(hook.result.current.localState).toMatchObject({
        anchorScrollId: "BOTTOM",
        isDetached: false,
        loading: false,
      });
      expect(hook.result.current.localState.restoreInProgress).toBeFalsy();
      expect(onJumped).toHaveBeenCalledTimes(target === "saved place" ? 0 : 1);
      // The arrival at the end is read, once. The saved place is not touched.
      expect(writes()).toEqual([["channel-1", newest.created_at]]);

      // A real scroll saves as usual.
      act(() => {
        hook.result.current.handleScrollRangeChange("msg-9", 0, true);
        hook.result.current.handleAtBottom(false);
      });
      expect(writes()).toContainEqual([
        {
          type: "SET_SCROLL_POSITION",
          channelId: "channel-1",
          messageId: "msg-9",
          offset: 0,
        },
      ]);
    },
  );

  it.each(targets)(
    "writes nothing for a failed %s when the reader has left the end",
    async (target) => {
      const { hook, answer } = openOnOlder(target);
      act(() => hook.result.current.handleAtBottom(false));

      await answer(false);
      expect(writes()).toEqual([]);
    },
  );

  it.each(targets)(
    "writes nothing when the fetch for a %s was superseded",
    async (target) => {
      const { answer } = openOnOlder(target);

      await answer(false, true);
      expect(writes()).toEqual([]);
    },
  );

  /** The window loses focus and a message arrives, unseen. */
  function arriveUnseen(hook: ReturnType<typeof openOnOlder>["hook"]) {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("blur")));
    arrive(hook, "msg-10");
    expect(hook.result.current.localState.unreadCount).toBe(1);
  }

  function arrive(hook: ReturnType<typeof openOnOlder>["hook"], id: string) {
    mocks.state.messages = [
      ...mocks.state.messages,
      { ...newest, id },
    ] as never[];
    act(() => hook.rerender({ channelId: "channel-1" }));
  }

  function windowReturns() {
    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("focus")));
  }

  it.each(targets)(
    "marks nothing read on a window's return while a %s is fetched",
    async (target) => {
      const { hook, answer } = openOnOlder(target);
      arriveUnseen(hook);
      windowReturns();
      arrive(hook, "msg-11");
      expect(writes()).toEqual([]);

      // Failed: the reader is at the end after all, and the banner goes.
      await answer(false);
      expect(writes()).toEqual([["channel-1", newest.created_at]]);
      expect(hook.result.current.localState.unreadCount).toBe(0);
    },
  );

  it.each(targets)(
    "reads a failed %s only when a hidden window returns",
    async (target) => {
      const { hook, answer } = openOnOlder(target);
      arriveUnseen(hook);

      await answer(false);
      expect(writes()).toEqual([]);
      expect(hook.result.current.localState.unreadCount).toBe(1);

      windowReturns();
      expect(writes()).toEqual([["channel-1", newest.created_at]]);
      expect(hook.result.current.localState.unreadCount).toBe(0);
    },
  );

  it.each(targets)(
    "ignores a late answer for an older %s after another channel opened",
    async (target) => {
      const { hook, answer } = openOnOlder(target);
      mocks.state.activeChannelId = "channel-2";
      mocks.state.messages = [];
      mocks.state.messagesByChannelId = { "channel-2": [] };
      mocks.state.messagesLoadedByChannelId = { "channel-2": true };
      await act(async () => hook.rerender({ channelId: "channel-2" }));
      const before = hook.result.current.localState;
      mocks.actions.dispatch.mockClear();
      mocks.actions.markChannelRead.mockClear();

      await answer(true);
      expect(hook.result.current.localState).toEqual(before);
      expect(writes()).toEqual([]);
      // And the new channel's own reports count again.
      act(() => hook.result.current.handleAtBottom(true));
      expect(writes()).not.toEqual([]);
    },
  );

  const openOn = (channelId: string) =>
    renderHook((props) => useChatArea(props), {
      initialProps: { channelId },
    });

  it("opens the channel that follows when the store moved on first", async () => {
    mocks.state.messagesLoadedByChannelId = {
      "channel-1": true,
      "channel-2": true,
    };
    mocks.state.activeChannelId = "channel-2";
    const hook = openOn("channel-1");
    expect(hook.result.current.localState.openedChannelId).toBeNull();

    // The channel shown is the store's active one, so it follows.
    await act(async () => hook.rerender({ channelId: "channel-2" }));
    expect(hook.result.current.localState.openedChannelId).toBe("channel-2");
  });

  it("opens a channel whose first load failed, and stays open", async () => {
    const hook = openOn("channel-1");
    await waitFor(() => {
      expect(hook.result.current.localState.openedChannelId).toBe("channel-1");
    });

    mocks.state.messages = [newest] as never[];
    await act(async () => hook.rerender({ channelId: "channel-1" }));
    expect(hook.result.current.localState).toMatchObject({
      openedChannelId: "channel-1",
      anchorScrollId: "BOTTOM",
    });
  });

  it("opens a channel whose first load was overtaken", async () => {
    mocks.loadMessages.mockResolvedValueOnce({
      messages: [newest],
      hasMoreBefore: false,
      hasMoreAfter: false,
      stale: true,
    });
    const hook = openOn("channel-1");
    await waitFor(() => {
      expect(hook.result.current.localState.openedChannelId).toBe("channel-1");
    });
  });

  it("does not bulk-refresh embeds when opening a channel from cached messages", async () => {
    mocks.state.messagesByChannelId = {
      "channel-1": [
        {
          id: "msg-1",
          channel_id: "channel-1",
          embeds: [{ url: "https://www.instagram.com/p/example" }],
        },
      ],
    };
    mocks.state.messagesLoadedByChannelId = { "channel-1": true };
    mocks.state.messageHasMoreBeforeByChannelId = { "channel-1": false };
    mocks.actions.refreshMessageEmbeds.mockClear();
    mocks.loadMessages.mockClear();

    renderHook(() => useChatArea({ channelId: "channel-1" }));

    await waitFor(() => {
      expect(mocks.loadMessages).not.toHaveBeenCalled();
    });
    expect(mocks.actions.refreshMessageEmbeds).not.toHaveBeenCalled();
  });

  it("does not reload channel history when notifications update", async () => {
    const hook = renderHook(() => useChatArea({ channelId: "channel-1" }));

    await waitFor(() => {
      expect(mocks.loadMessages).toHaveBeenCalled();
    });
    const loadCountAfterInitialMount = mocks.loadMessages.mock.calls.length;

    act(() => {
      mocks.state.notifications = [{ id: "notification-1", is_read: false }];
      hook.rerender();
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(mocks.loadMessages).toHaveBeenCalledTimes(
      loadCountAfterInitialMount,
    );
  });

  describe("a load that fails", () => {
    const failed = {
      messages: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
      failed: true,
    };

    beforeEach(() => {
      mocks.actions.loadMessagesAfter.mockReset();
    });

    /** A channel open on its cached messages, older history still to come. */
    function opened() {
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      onTestFinished(() => focus.mockRestore());
      mocks.state.messages = [newest] as never[];
      mocks.state.messagesByChannelId = { "channel-1": [newest] };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      const hook = openOn("channel-1");
      mocks.actions.dispatch.mockClear();
      mocks.actions.markChannelRead.mockClear();
      return hook;
    }

    /** Away from the present: a jump to a message that had to be fetched. */
    async function detached() {
      const hook = opened();
      mocks.actions.loadMessagesAround.mockImplementationOnce(async () => {
        mocks.state.messages = [older] as never[];
        return { hasMoreBefore: true, hasMoreAfter: true };
      });
      await act(() => hook.result.current.handleJumpToMessage("msg-1"));
      expect(hook.result.current.localState).toMatchObject({
        anchorScrollId: "msg-1",
        isDetached: true,
        hasMoreAfterAnchor: true,
      });
      mocks.actions.dispatch.mockClear();
      mocks.actions.markChannelRead.mockClear();
      return hook;
    }

    it("leaves older history to be asked for again", async () => {
      const hook = opened();
      mocks.loadMessages.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleLoadMore());
      expect(hook.result.current.localState).toMatchObject({
        hasMore: true,
        loading: false,
      });
      // Nothing asks again by itself.
      expect(mocks.loadMessages).toHaveBeenCalledTimes(1);

      await act(() => hook.result.current.handleLoadMore());
      expect(mocks.loadMessages).toHaveBeenCalledTimes(2);
    });

    it("does not take the reader for one at the present", async () => {
      const hook = await detached();
      mocks.actions.loadMessagesAfter.mockResolvedValueOnce({
        hasMoreAfter: false,
        failed: true,
      });
      await act(() => hook.result.current.handleLoadAfter());
      expect(hook.result.current.localState).toMatchObject({
        isDetached: true,
        hasMoreAfterAnchor: true,
      });
    });

    it("to the present changes nothing and marks nothing read", async () => {
      const hook = await detached();
      const before = hook.result.current.localState;
      mocks.loadMessages.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleJumpToPresent());
      expect(hook.result.current.localState).toEqual(before);
      expect(writes()).toEqual([]);

      // The next try gets through.
      await act(() => hook.result.current.handleJumpToPresent());
      expect(hook.result.current.localState.isDetached).toBe(false);
    });

    it("to a message changes nothing", async () => {
      const hook = opened();
      const before = hook.result.current.localState;
      mocks.actions.loadMessagesAround.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleJumpToMessage("msg-far"));
      expect(hook.result.current.localState).toEqual(before);
      expect(mocks.actions.dispatch).not.toHaveBeenCalled();
    });

    it("to a message says so", async () => {
      const hook = opened();
      mocks.actions.loadMessagesAround.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleJumpToMessage("msg-far"));
      expect(mocks.toastError.mock.calls).toEqual([
        ["Couldn't jump to that message."],
      ]);
    });

    it.each([
      ["a reload overtook", { ...failed, failed: undefined, stale: true }],
      ["failed after a reload overtook it", { ...failed, stale: true }],
    ])("says nothing of a jump that %s", async (_, answer) => {
      const hook = opened();
      mocks.actions.loadMessagesAround.mockResolvedValueOnce(answer);
      await act(() => hook.result.current.handleJumpToMessage("msg-far"));
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("says nothing of a jump that a second jump overtook", async () => {
      const hook = opened();
      const answers = held(mocks.actions.loadMessagesAround);
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      act(() => void hook.result.current.handleJumpToMessage("msg-further"));
      await act(async () => answers[0](failed));
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("says nothing of a jump the reader left the channel during", async () => {
      const hook = opened();
      const answers = held(mocks.actions.loadMessagesAround);
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      mocks.state.activeChannelId = "channel-2";
      await act(async () => hook.rerender({ channelId: "channel-2" }));
      await act(async () => answers[0](failed));
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("reads what came unseen when the window returns mid-jump", async () => {
      const hook = opened();
      // The reader was at the end before the jump started.
      act(() => hook.result.current.handleAtBottom(true, "opened"));
      mocks.actions.markChannelRead.mockClear();
      const answers = held(mocks.actions.loadMessagesAround);
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      arriveUnseen(hook);
      windowReturns();
      expect(writes()).toEqual([]);
      await act(async () => answers[0](failed));
      expect(hook.result.current.localState.unreadCount).toBe(0);
      expect(mocks.actions.markChannelRead).toHaveBeenCalledWith(
        "channel-1",
        newest.created_at,
      );
    });

    it("to a message away from the present reads nothing", async () => {
      const hook = await detached();
      mocks.actions.loadMessagesAround.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleJumpToMessage("msg-far"));
      expect(writes()).toEqual([]);
    });

    it("to a message keeps a place a failed opening kept", async () => {
      const { hook, answer } = openOnOlder("saved place");
      await answer(false);
      // The store has the channel read now.
      mocks.state.readStates = { "channel-1": newest.created_at };
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      mocks.actions.dispatch.mockClear();
      mocks.actions.markChannelRead.mockClear();
      mocks.actions.loadMessagesAround.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleJumpToMessage("msg-far"));
      expect(writes()).toEqual([]);
    });

    it("to a message reads nothing of a channel that never loaded", async () => {
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      onTestFinished(() => focus.mockRestore());
      const openings = held(mocks.loadMessages);
      const jumps = held(mocks.actions.loadMessagesAround);
      const hook = openOn("channel-1");
      // Asked for while the channel is still opening: no report of the list's
      // end is heard from here on.
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      await act(async () => openings[0](failed));
      expect(hook.result.current.localState.openLoad).toBe("failed");
      // What arrives live is not the history that failed to load.
      mocks.state.messages = [newest] as never[];
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      await act(async () => jumps[0](failed));
      expect(writes()).toEqual([]);
    });

    it("that a newer one overtook leaves its target alone", async () => {
      const hook = opened();
      const before = hook.result.current.localState;
      mocks.actions.loadMessagesAround.mockResolvedValueOnce({
        hasMoreBefore: true,
        hasMoreAfter: true,
        stale: true,
      });
      await act(() => hook.result.current.handleJumpToMessage("msg-far"));
      expect(hook.result.current.localState).toEqual(before);
    });

    it("to a message takes no report from the list while it loads", async () => {
      const hook = opened();
      mocks.actions.loadMessagesAround.mockImplementationOnce(async () => {
        // The list follows the end of the rows it has just been given.
        hook.result.current.handleAtBottom(true);
        return { hasMoreBefore: true, hasMoreAfter: true };
      });
      await act(() => hook.result.current.handleJumpToMessage("msg-far"));
      expect(mocks.actions.markChannelRead).not.toHaveBeenCalled();
      expect(mocks.actions.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "BOTTOM" }),
      );
    });

    /** Holds each answer from a mocked loader until the test gives it. */
    function held(loader: ReturnType<typeof vi.fn>) {
      const answers: Array<(value: unknown) => void> = [];
      loader.mockImplementation(
        () => new Promise((resolve) => answers.push(resolve)),
      );
      return answers;
    }

    const overtaken = { ...failed, failed: undefined, stale: true };

    // The reader arrives at the end during one jump, and a second takes over.
    it.each([
      ["fails", failed],
      ["is overtaken by a reload", overtaken],
    ])("takes up an arrival at the end when the jump %s", async (_, answer) => {
      const hook = opened();
      const answers = held(mocks.actions.loadMessagesAround);
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      act(() => hook.result.current.handleAtBottom(true));
      act(() => void hook.result.current.handleJumpToMessage("msg-further"));
      await act(async () => answers[0](overtaken));
      expect(writes()).toEqual([]);

      await act(async () => answers[1](answer));
      expect(mocks.actions.markChannelRead).toHaveBeenCalledWith(
        "channel-1",
        newest.created_at,
      );
      expect(mocks.actions.dispatch).toHaveBeenCalledWith({
        type: "SET_SCROLL_POSITION",
        channelId: "channel-1",
        messageId: "BOTTOM",
      });
    });

    it("to the present says so", async () => {
      const hook = await detached();
      mocks.loadMessages.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleJumpToPresent());
      expect(mocks.toastError.mock.calls).toEqual([
        ["Couldn't load the newest messages."],
      ]);
    });

    it.each([
      ["a reload overtook", { ...failed, failed: undefined, stale: true }],
      ["failed after a reload overtook it", { ...failed, stale: true }],
    ])("says nothing of a jump to the present that %s", async (_, answer) => {
      const hook = await detached();
      mocks.loadMessages.mockResolvedValueOnce(answer);
      await act(() => hook.result.current.handleJumpToPresent());
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("says nothing of a jump to the present that a jump overtook", async () => {
      const hook = await detached();
      const presents = held(mocks.loadMessages);
      held(mocks.actions.loadMessagesAround);
      act(() => void hook.result.current.handleJumpToPresent());
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      await act(async () => presents[0](failed));
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("says nothing of a jump to the present the reader left behind", async () => {
      const hook = await detached();
      const presents = held(mocks.loadMessages);
      act(() => void hook.result.current.handleJumpToPresent());
      mocks.state.activeChannelId = "channel-2";
      await act(async () => hook.rerender({ channelId: "channel-2" }));
      await act(async () => presents[0](failed));
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    const withoutTarget = { hasMoreBefore: false, hasMoreAfter: false };

    /** Opened by a jump from elsewhere, to a message that is not loaded. */
    async function openedByJump() {
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      onTestFinished(() => focus.mockRestore());
      mocks.state.messages = [newest] as never[];
      mocks.state.messagesByChannelId = { "channel-1": [newest] };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      const onJumped = vi.fn();
      const hook = renderHook(() =>
        useChatArea({
          channelId: "channel-1",
          jumpToMessageId: "msg-1",
          onJumped,
        }),
      );
      await act(async () => {});
      return hook;
    }

    it.each([
      ["fails", failed],
      ["is answered without its target", withoutTarget],
    ])("says so, once, when a jump from elsewhere %s", async (_, answer) => {
      mocks.actions.loadMessagesAround.mockResolvedValueOnce(answer);
      await openedByJump();
      expect(mocks.toastError.mock.calls).toEqual([
        ["Couldn't jump to that message."],
      ]);
    });

    it.each([
      ["was overtaken", { ...withoutTarget, stale: true }],
      ["failed after being overtaken", { ...failed, stale: true }],
    ])("says nothing when a jump from elsewhere %s", async (_, answer) => {
      mocks.actions.loadMessagesAround.mockResolvedValueOnce(answer);
      await openedByJump();
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("says nothing of a jump from elsewhere the store has left", async () => {
      const answers = held(mocks.actions.loadMessagesAround);
      await openedByJump();
      mocks.state.activeChannelId = "channel-2";
      await act(async () => answers[0](failed));
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("says nothing when a jump from elsewhere arrives", async () => {
      mocks.actions.loadMessagesAround.mockImplementationOnce(async () => {
        mocks.state.messages = [older] as never[];
        return { hasMoreBefore: false, hasMoreAfter: true };
      });
      const hook = await openedByJump();
      expect(hook.result.current.localState.anchorScrollId).toBe("msg-1");
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("says nothing of a restored place that cannot be fetched", async () => {
      const { answer } = openOnOlder("saved place");
      await answer(false);
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("shows its row until a load of older history gets through", async () => {
      const hook = opened();
      mocks.loadMessages.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleLoadMore());
      expect(hook.result.current.localState.olderLoad).toBe("failed");

      mocks.loadMessages.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleLoadMore());
      expect(hook.result.current.localState.olderLoad).toBe("failed");

      await act(() => hook.result.current.handleLoadMore());
      expect(hook.result.current.localState.olderLoad).toBeNull();
    });

    it("sends one retry for older history at a time", async () => {
      const hook = opened();
      mocks.loadMessages.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleLoadMore());
      mocks.loadMessages.mockReturnValueOnce(new Promise(() => {}));
      act(() => void hook.result.current.handleLoadMore());
      expect(hook.result.current.localState.olderLoad).toBe("retrying");
      act(() => void hook.result.current.handleLoadMore());
      expect(mocks.loadMessages).toHaveBeenCalledTimes(2);
    });

    it("has a row for newer messages, with one retry at a time", async () => {
      const hook = await detached();
      mocks.actions.loadMessagesAfter.mockResolvedValueOnce({
        hasMoreAfter: false,
        failed: true,
      });
      await act(() => hook.result.current.handleLoadAfter());
      expect(hook.result.current.localState.newerLoad).toBe("failed");

      const answers = held(mocks.actions.loadMessagesAfter);
      act(() => void hook.result.current.handleLoadAfter());
      expect(hook.result.current.localState.newerLoad).toBe("retrying");
      act(() => void hook.result.current.handleLoadAfter());
      expect(answers).toHaveLength(1);

      await act(async () => answers[0]({ hasMoreAfter: true }));
      expect(hook.result.current.localState.newerLoad).toBeNull();
    });

    it("asks for no newer messages while the present is fetched", async () => {
      const hook = await detached();
      mocks.loadMessages.mockReturnValueOnce(new Promise(() => {}));
      act(() => void hook.result.current.handleJumpToPresent());
      await act(() => hook.result.current.handleLoadAfter());
      expect(mocks.actions.loadMessagesAfter).not.toHaveBeenCalled();
    });

    it("overtaken by a reload does not leave older history loading", async () => {
      const hook = opened();
      mocks.loadMessages.mockResolvedValueOnce(overtaken);
      await act(() => hook.result.current.handleLoadMore());
      expect(hook.result.current.localState).toMatchObject({
        hasMore: true,
        loading: false,
        olderLoad: null,
      });
    });

    it("overtaken by a reload does not leave the present loading", async () => {
      const hook = await detached();
      mocks.loadMessages.mockResolvedValueOnce(overtaken);
      await act(() => hook.result.current.handleJumpToPresent());
      expect(hook.result.current.localState).toMatchObject({
        isDetached: true,
        loading: false,
      });
    });

    it("leaves the place to be saved after two overlapping jumps", async () => {
      const hook = opened();
      const answers = held(mocks.actions.loadMessagesAround);
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      act(() => void hook.result.current.handleJumpToMessage("msg-further"));
      await act(async () => answers[0](overtaken));
      // The second one is still loading.
      expect(hook.result.current.localState.loading).toBe(true);
      await act(async () => answers[1](failed));
      expect(hook.result.current.localState.loading).toBe(false);

      act(() => {
        hook.result.current.handleScrollRangeChange(newest.id, 0, true);
        hook.result.current.handleAtBottom(false);
      });
      expect(mocks.actions.dispatch).toHaveBeenCalledWith({
        type: "SET_SCROLL_POSITION",
        channelId: "channel-1",
        messageId: "msg-9",
        offset: 0,
      });
    });

    /** A channel never loaded, whose first load fails, in a focused window. */
    async function unloaded() {
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      onTestFinished(() => focus.mockRestore());
      mocks.loadMessages.mockResolvedValueOnce(failed);
      const hook = openOn("channel-1");
      await waitFor(() => {
        expect(hook.result.current.localState.openedChannelId).toBe(
          "channel-1",
        );
      });
      return hook;
    }

    it("at opening is not an empty channel, and reads nothing", async () => {
      const hook = await unloaded();
      expect(hook.result.current.localState).toMatchObject({
        hasMore: true,
        loading: false,
      });
      expect(writes()).toEqual([]);
    });

    it("at opening saves and reads nothing the list reports", async () => {
      const hook = await unloaded();
      // Messages that arrive live are not the history that failed to load.
      vi.mocked(document.hasFocus).mockReturnValue(false);
      act(() => void window.dispatchEvent(new Event("blur")));
      mocks.state.messages = [newest] as never[];
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      vi.mocked(document.hasFocus).mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event("focus"));
        hook.result.current.handleScrollRangeChange(newest.id, 0, true);
        hook.result.current.handleAtBottom(false);
        hook.result.current.handleAtBottom(true);
      });
      expect(writes()).toEqual([]);
    });

    it("keeps the measured end when a retry reuses the live rows", async () => {
      mocks.state.scrollPositions = { "channel-1": "BOTTOM" };
      mocks.state.readStates = { "channel-1": older.created_at };
      const hook = await unloaded();
      vi.mocked(document.hasFocus).mockReturnValue(false);
      act(() => void window.dispatchEvent(new Event("blur")));
      mocks.state.messages = [newest] as never[];
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      act(() => hook.result.current.handleAtBottom(true, "opened"));
      mocks.state.messagesByChannelId = { "channel-1": [newest] };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      expect(hook.result.current.localState.unreadCount).toBe(1);
      expect(writes()).toEqual([]);
      windowReturns();
      expect(writes()).toEqual([["channel-1", newest.created_at]]);
      expect(hook.result.current.localState.unreadCount).toBe(0);
    });

    it.each(["msg-1", "msg-9", "BOTTOM"])(
      "does not read the loaded end of a cached window at %s",
      (place) => {
        mocks.state.scrollPositions = { "channel-1": place };
        mocks.state.messageHasMoreAfterByChannelId = { "channel-1": true };
        mocks.state.readStates = { "channel-1": older.created_at };
        const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
        onTestFinished(() => focus.mockRestore());
        mocks.state.messages = [older, newest] as never[];
        mocks.state.messagesByChannelId = { "channel-1": [older, newest] };
        mocks.state.messagesLoadedByChannelId = { "channel-1": true };
        const hook = openOn("channel-1");
        act(() => hook.result.current.handleAtBottom(true, "opened"));
        expect(hook.result.current.localState).toMatchObject({
          isDetached: true,
          hasMoreAfterAnchor: true,
          anchorScrollId: place === "BOTTOM" ? newest.id : place,
          unreadCount: 1,
        });
        expect(writes()).toEqual([]);
      },
    );

    it("at opening is made good when the messages arrive", async () => {
      mocks.state.scrollPositions = { "channel-1": "msg-1" };
      const hook = await unloaded();
      mocks.state.messages = [older, newest] as never[];
      mocks.state.messagesByChannelId = { "channel-1": [older, newest] };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      expect(hook.result.current.localState).toMatchObject({
        openedChannelId: "channel-1",
        anchorScrollId: "msg-1",
        initialScrollAlign: "start",
        openLoad: null,
      });
    });

    it("at opening, overtaken by a reload that got through, leaves no row", async () => {
      mocks.state.scrollPositions = { "channel-1": "msg-1" };
      const answers = held(mocks.loadMessages);
      onTestFinished(() => {
        mocks.loadMessages.mockReset().mockResolvedValue({
          messages: [],
          hasMoreBefore: false,
          hasMoreAfter: false,
        });
      });
      /** `openLoad` at every render: the row must not even flash. */
      const rows: unknown[] = [];
      const hook = renderHook(
        (props) => {
          const area = useChatArea(props);
          rows.push(area.localState.openLoad);
          return area;
        },
        { initialProps: { channelId: "channel-1" } },
      );
      // The reload after a reconnect brings the messages first.
      mocks.state.messages = [older, newest] as never[];
      mocks.state.messagesByChannelId = { "channel-1": [older, newest] };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      await act(async () => answers[0]({ ...failed, stale: true }));
      expect(hook.result.current.localState).toMatchObject({
        openedChannelId: "channel-1",
        anchorScrollId: "msg-1",
        loading: false,
      });
      expect(rows).not.toContain("failed");
      expect(answers).toHaveLength(1);
    });

    it("at opening can be tried again, one at a time", async () => {
      const hook = await unloaded();
      expect(hook.result.current.localState.openLoad).toBe("failed");
      mocks.loadMessages.mockResolvedValueOnce(failed);
      await act(() => hook.result.current.handleRetryOpening());
      expect(hook.result.current.localState.openLoad).toBe("failed");

      mocks.loadMessages.mockClear();
      mocks.loadMessages.mockReturnValueOnce(new Promise(() => {}));
      act(() => void hook.result.current.handleRetryOpening());
      expect(hook.result.current.localState.openLoad).toBe("retrying");
      act(() => void hook.result.current.handleRetryOpening());
      expect(mocks.loadMessages).toHaveBeenCalledTimes(1);
    });

    it("at opening is still made good after two overlapping jumps", async () => {
      const hook = await unloaded();
      const answers = held(mocks.actions.loadMessagesAround);
      act(() => void hook.result.current.handleJumpToMessage("msg-far"));
      act(() => void hook.result.current.handleJumpToMessage("msg-further"));
      await act(async () => answers[0](overtaken));
      await act(async () => answers[1](failed));
      act(() => {
        hook.result.current.handleScrollRangeChange(newest.id, 0, true);
        hook.result.current.handleAtBottom(true);
      });
      expect(writes()).toEqual([]);

      mocks.state.messages = [older, newest] as never[];
      mocks.state.messagesByChannelId = { "channel-1": [older, newest] };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      await act(async () => hook.rerender({ channelId: "channel-1" }));
      expect(hook.result.current.localState.openLoad).toBeNull();
    });
  });

  /**
   * After a restore of a saved place the list's first top row can be the row
   * above it, by a fraction of a pixel.
   */
  describe("the saved place after a restore", () => {
    const row = (id: string) => ({
      id,
      channel_id: "channel-1",
      created_at: "2026-01-01",
    });
    // msg-1 is the saved one, msg-0 the row above it.
    const rows = ["msg-0", "msg-1", "msg-2", "msg-3"].map(row);
    type Hook = ReturnType<
      typeof renderHook<ReturnType<typeof useChatArea>, { channelId: string }>
    >;

    async function restore(
      path: "fetched" | "cached",
      { superseded = false, found = true, during = (_: Hook) => {} } = {},
    ) {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const loaded = path === "cached" ? rows : [newest];
      mocks.state.messages = loaded as never[];
      mocks.state.messagesByChannelId = {
        "channel-1": loaded,
        "channel-2": [row("msg-8")],
      };
      mocks.state.messagesLoadedByChannelId = {
        "channel-1": true,
        "channel-2": true,
      };
      mocks.state.scrollPositions = { "channel-1": "msg-1" };
      let answer = () => {};
      // Queued only where it is used, or a later jump would be given it.
      if (path === "fetched") {
        mocks.actions.loadMessagesAround.mockReturnValueOnce(
          new Promise((resolve) => {
            answer = () => {
              if (found) mocks.state.messages = rows as never[];
              resolve({
                hasMoreBefore: true,
                hasMoreAfter: true,
                stale: superseded,
              });
            };
          }),
        );
      }
      const hook = renderHook(({ channelId }) => useChatArea({ channelId }), {
        initialProps: { channelId: "channel-1" },
      });
      if (path === "fetched") {
        act(() => during(hook));
        await act(async () => answer());
      }
      // The list leaves the end.
      act(() => hook.result.current.handleAtBottom(false));
      return hook;
    }
    /** The list at rest with this row at its top, past the delay of a save. */
    const report = (hook: Hook, id: string, byReader = true, offset = 0) =>
      act(() => {
        hook.result.current.handleScrollRangeChange(id, offset, byReader);
        vi.advanceTimersByTime(200);
      });
    const stored = () =>
      mocks.actions.dispatch.mock.calls
        .filter(([action]) => action.type === "SET_SCROLL_POSITION")
        .map(([action]) => action.messageId);

    it.each(["fetched", "cached"] as const)(
      "keeps it until the reader has moved the list (%s)",
      async (path) => {
        const hook = await restore(path);
        report(hook, "msg-0", false);
        report(hook, "msg-0", false);
        // Older rows arrive above: the same row is still the top one.
        mocks.state.messages = [row("msg-older"), ...rows] as never[];
        report(hook, "msg-0", false);
        // Late pictures can put another row on top.
        report(hook, "msg-2", false);
        expect(stored()).toEqual([]);

        report(hook, "msg-2");
        report(hook, "msg-0");
        expect(stored()).toEqual(["msg-2", "msg-0"]);
      },
    );

    it.each(["fetched", "cached"] as const)(
      "tells the list it restores a saved place (%s), and no longer elsewhere",
      async (path) => {
        const hook = await restore(path);
        expect(hook.result.current.localState.restoresSavedPlace).toBe(true);

        mocks.state.activeChannelId = "channel-2";
        mocks.state.messages = [row("msg-8")] as never[];
        hook.rerender({ channelId: "channel-2" });
        expect(hook.result.current.localState.restoresSavedPlace).toBe(false);
      },
    );

    it("does not call the first unread message a saved place", () => {
      mocks.state.messages = rows as never[];
      mocks.state.messagesByChannelId = { "channel-1": rows };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      mocks.state.readStates = { "channel-1": "2025-12-31" };
      const hook = renderHook(() => useChatArea({ channelId: "channel-1" }));
      expect(hook.result.current.localState).toMatchObject({
        anchorScrollId: "msg-0",
        initialScrollAlign: "start",
        restoresSavedPlace: false,
      });
    });

    it("is not stored when the list leaves the end again on that row", async () => {
      const hook = await restore("cached");
      report(hook, "msg-0", false);
      act(() => hook.result.current.handleAtBottom(false));
      expect(stored()).toEqual([]);
    });

    it("gives way to an arrival at the end, which is stored and read", async () => {
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      onTestFinished(() => focus.mockRestore());
      const hook = await restore("cached");
      report(hook, "msg-0", false);
      mocks.actions.markChannelRead.mockClear();
      act(() => hook.result.current.handleAtBottom(true));
      expect(mocks.actions.markChannelRead).toHaveBeenCalledWith(
        "channel-1",
        rows[3].created_at,
      );
      act(() => hook.result.current.handleAtBottom(false));
      expect(stored()).toEqual(["BOTTOM", "msg-0"]);
    });

    it("is not carried to the next channel", async () => {
      const hook = await restore("cached");
      mocks.state.activeChannelId = "channel-2";
      mocks.state.messages = [row("msg-8")] as never[];
      hook.rerender({ channelId: "channel-2" });
      // The previous channel's position says nothing about this one.
      report(hook, "msg-8", false);
      expect(stored()).toEqual([]);
      act(() => hook.result.current.handleAtBottom(false, "opened"));
      expect(stored()).toEqual([]);
      report(hook, "msg-8", false);
      expect(stored()).toEqual(["msg-8"]);
    });

    it.each([
      ["a jump to a loaded message", "handleJumpToMessage", "msg-3"],
      ["a jump to another message", "handleJumpToMessage", "msg-far"],
      ["Jump to present", "handleJumpToPresent", undefined],
    ] as const)("is let go by %s", async (_, jump, id) => {
      const hook = await restore("cached");
      await act(async () => {
        await hook.result.current[jump](id as string);
      });
      mocks.actions.dispatch.mockClear();
      report(hook, "msg-2", false);
      expect(stored()).toEqual(["msg-2"]);
    });

    it.each([
      ["superseded", { superseded: true }],
      ["failed", { found: false }],
    ])("is not held after a %s fetch", async (_, fetch) => {
      const hook = await restore("fetched", fetch);
      if ("found" in fetch) mocks.state.messages = rows as never[];
      report(hook, "msg-0", false);
      expect(stored()).toEqual(["msg-0"]);
    });

    it("counts the first row from the restored list, not from the fetch", async () => {
      const hook = await restore("fetched", {
        during: (opening: Hook) =>
          opening.result.current.handleScrollRangeChange("msg-9", 0, true),
      });
      report(hook, "msg-0", false);
      expect(stored()).toEqual([]);
      report(hook, "msg-1");
      expect(stored()).toEqual(["msg-1"]);
    });

    it("stores each move inside the same message, with what is cut off of it", async () => {
      const hook = await restore("cached");
      report(hook, "msg-1", false, 80);
      expect(stored()).toEqual([]);

      for (const offset of [120, 120, 60, 0]) {
        report(hook, "msg-1", true, offset);
      }
      expect(
        mocks.actions.dispatch.mock.calls.map(([action]) => [
          action.messageId,
          action.offset,
        ]),
      ).toEqual([
        ["msg-1", 120],
        // The store drops an equal one.
        ["msg-1", 120],
        ["msg-1", 60],
        ["msg-1", 0],
      ]);
    });

    it.each(["wheel", "pointerdown", "keydown", "focus", "resize"])(
      "is not let go by a %s that moved nothing",
      async (input) => {
        const hook = await restore("cached");
        window.dispatchEvent(new Event(input));
        report(hook, "msg-0", false);
        expect(stored()).toEqual([]);
      },
    );

    it.each(["fetched", "cached"] as const)(
      "opens with as much of the message cut off as the reader left (%s)",
      async (path) => {
        mocks.state.scrollOffsets = { "channel-1": 80 };
        const hook = await restore(path);
        expect(hook.result.current.localState).toMatchObject({
          anchorScrollId: "msg-1",
          initialScrollAlign: "start",
          savedOffset: 80,
        });
      },
    );

    it.each([
      [80, "start"],
      [0, "start"],
      [undefined, "end"],
    ])("puts the last message, cut off by %s, at the %s", (offset, align) => {
      mocks.state.messages = rows as never[];
      mocks.state.messagesByChannelId = { "channel-1": rows };
      mocks.state.messagesLoadedByChannelId = { "channel-1": true };
      mocks.state.scrollPositions = { "channel-1": "msg-3" };
      if (offset !== undefined) {
        mocks.state.scrollOffsets = { "channel-1": offset };
      }
      const hook = renderHook(() => useChatArea({ channelId: "channel-1" }));
      expect(hook.result.current.localState.initialScrollAlign).toBe(align);
    });

    // The list reports what it showed, a commit behind a removal.
    it("is not replaced by a row the store has lost", async () => {
      const hook = await restore("cached");
      report(hook, "msg-2");
      report(hook, "msg-gone");
      act(() => hook.result.current.handleAtBottom(false));
      expect(stored()).toEqual(["msg-2"]);
    });
  });
});

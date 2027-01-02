import { isChatCovered, onChatUncovered } from "./chat-cover";
import { backoffDelay, CHAT_SOCKET_POLICY } from "@/lib/realtime-socket";
import { registerHistoryReader } from "@/stores/chat-history";
import { compareTimestamps } from "@/stores/chat-actions";
import { anySignal } from "@/lib/any-signal";
import { apiDelete, apiPost } from "@/lib/api-client";
import { toast } from "@/components/ui/toast";
import { debugChatScroll } from "@/lib/chat-scroll-debug";
import { getDisplayName } from "@/lib/display-name";
import { getGifAttachmentProvider } from "@/lib/gif-picker";
import { getUnreadNotificationIdsForMessage } from "@/lib/notification-helpers";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import {
  areReconnectSoundsSuppressed,
  shouldPlayCurrentChannelMessageSound,
} from "@/lib/reconnect-sound-guard";
import { playMessageReceived } from "@/lib/sounds";
import {
  effectiveSettingsFor,
  silencesChannelSounds,
  targetForChannel,
} from "@/lib/notification-settings-client";
import { dragOverSituation, type TooBigSituation } from "@/lib/too-big-copy";
import type { Attachment, Message } from "@/lib/types";
import { useMyEntitlement } from "@/hooks/useEntitlement";
import { clientUploadLimitFor } from "@/lib/upload-limits";
import { useChatActions, useChatStore } from "@/stores/chat-store";
import { updateDraft, useDraftReply } from "@/stores/composer-drafts";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useShallow } from "zustand/shallow";
import type { BanTarget } from "./BanMemberDialog";
import { clearJumpToast, sayJumpFailed } from "./jumpToast";
import type { KickTarget } from "./KickMemberDialog";
import { canRemoveMember } from "./removable-member";
import type {
  BottomChangeSource,
  VirtualMessageListHandle,
} from "./VirtualMessageList";

function messageHistoryCursor(message: Pick<Message, "created_at" | "id">) {
  return `${message.created_at}|${message.id}`;
}

/** The list reports the row it showed, which the store may not have any more. */
function isStored(messageId: string): boolean {
  return useChatStore
    .getState()
    .messages.some((message) => message.id === messageId);
}

/** A muted channel (or one set to Nothing) keeps its message sound quiet. */
function isChannelSilenced(channelId: string): boolean {
  const state = useChatStore.getState();
  return silencesChannelSounds(
    effectiveSettingsFor(
      state.notificationSettings,
      targetForChannel(channelId, state),
      Math.max(Date.now(), state.notificationSettingsNow),
    ),
  );
}

export function useChatArea({
  channelId,
  jumpToMessageId,
  onJumped,
}: {
  channelId: string | null;
  jumpToMessageId?: string | null;
  onJumped?: () => void;
}) {
  const attachmentLimit = clientUploadLimitFor(
    useMyEntitlement(),
    "attachment",
  );
  const state = useChatStore(
    useShallow((s) => ({
      messages: s.messages,
      messagesLoadedByChannelId: s.messagesLoadedByChannelId,
      messageHasMoreBeforeByChannelId: s.messageHasMoreBeforeByChannelId,
      pinnedMessages: s.pinnedMessages,
      pinsLoadedByChannelId: s.pinsLoadedByChannelId,
      loadingPins: s.loadingPins,
      user: s.user,
      members: s.members,
      typingUsers: s.typingUsers,
      channels: s.channels,
      dmChannels: s.dmChannels,
      notifications: s.notifications,
      activeServerId: s.activeServerId,
      activeChannelId: s.activeChannelId,
      onlineUsers: s.onlineUsers,
      jumpAnchors: s.jumpAnchors,
      readStates: s.readStates,
      lastConfirmedSend: s.lastConfirmedSend,
    })),
  );
  const {
    loadMessages,
    loadMessagesAround,
    loadMessagesAfter,
    sendMessage,
    sendTyping,
    unpinMessage,
    pinMessage,
    loadPins,
    markChannelRead,
    markNotificationsRead,
    dispatch,
  } = useChatActions();

  const [localState, setLocalState] = useReducer(
    (state: any, action: any) => ({
      ...state,
      ...(typeof action === "function" ? action(state) : action),
    }),
    {
      pinModal: {
        isOpen: false,
        message: null as Message | null,
        mode: "pin" as "pin" | "unpin",
      },
      showPins: false,
      hasMore: true,
      loading: false,
      isDetached: false,
      hasMoreAfterAnchor: false,
      anchorScrollId: null as string | null,
      /** The channel whose opening target `anchorScrollId` was worked out for. */
      openedChannelId: null as string | null,
      initialScrollBehavior: "auto" as "auto" | "smooth",
      showSearch: false,
      isDragging: false,
      dragOversize: null as TooBigSituation | null,
      threadMessageId: null as string | null,
      showChannelSettings: false,
      showChannelDetails: false,
      highlightAnchor: false,
      restoreInProgress: false,
      /** The opening target is the saved place, not a jump or first unread. */
      restoresSavedPlace: false,
      savedOffset: undefined as number | undefined,
      unreadSeparatorId: null as string | null,
      unreadCount: 0,
      unreadSince: null as string | null,
      /** Which loads have failed, for the "Try again" row at that edge. */
      olderLoad: null as "failed" | "retrying" | null,
      newerLoad: null as "failed" | "retrying" | null,
      openLoad: null as "failed" | "retrying" | null,
    },
  );

  const replyTo = useDraftReply(channelId);

  const {
    pinModal,
    showPins,
    hasMore,
    loading,
    isDetached,
    hasMoreAfterAnchor,
    anchorScrollId,
    initialScrollBehavior,
    showSearch,
    isDragging,
    dragOversize,
    threadMessageId,
    showChannelSettings,
    showChannelDetails,
    highlightAnchor,
    restoreInProgress,
    unreadSeparatorId,
    unreadCount,
    unreadSince,
  } = localState;

  const pinButtonRef = useRef<HTMLButtonElement>(null);
  const virtualListRef = useRef<VirtualMessageListHandle>(null);
  const pendingScrollId = useRef<string | null>(null);
  const prevChannelRef = useRef<string | null>(null);
  const internalPendingJumpRef = useRef<string | null>(null);
  const pendingInitialJumpRef = useRef<string | null>(null);
  /**
   * Set by a restore of a saved place. What the list reports after it is where
   * the restore left it, at times on the row above the saved one, and storing
   * that would walk the place back with every visit. So nothing is stored until
   * the reader has moved the list.
   */
  const placeHoldRef = useRef(false);
  const onJumpedRef = useRef(onJumped);
  const channelRequestControllerRef = useRef<AbortController | null>(null);
  const notificationsRef = useRef(state.notifications);

  useEffect(() => {
    onJumpedRef.current = onJumped;
  }, [onJumped]);

  useEffect(() => {
    notificationsRef.current = state.notifications;
  }, [state.notifications]);

  const scheduledJumpRef = useRef<string | null>(null);
  const scheduleVirtualListJump = useCallback((messageId: string) => {
    placeHoldRef.current = false;
    scheduledJumpRef.current = messageId;
    const run = () => {
      if (scheduledJumpRef.current !== messageId) return;
      scheduledJumpRef.current = null;
      const list = virtualListRef.current;
      if (list) {
        list.scrollToMessageId(messageId);
        // An arrival may have waited for this jump to start. Ask again
        // once the list can report its end, even if it never moves.
        markReadAtEndRef.current();
      }
    };

    if (
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      setTimeout(run, 32);
      return;
    }

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(run);
    });
  }, []);

  const syncJumpToMessageId = useCallback(() => {
    if (jumpToMessageId) {
      internalPendingJumpRef.current = jumpToMessageId;
    }
  }, [jumpToMessageId]);

  useEffect(() => {
    syncJumpToMessageId();
  }, [syncJumpToMessageId]);

  const currentChannelMessagesLoaded = channelId
    ? !!state.messagesLoadedByChannelId[channelId]
    : false;

  // Play message sounds only for live appends, not for reconnect-driven reloads.
  const prevSoundSnapshotRef = useRef({
    channelId,
    messages: state.messages,
    loaded: currentChannelMessagesLoaded,
  });
  useEffect(() => {
    const previous = prevSoundSnapshotRef.current;
    prevSoundSnapshotRef.current = {
      channelId,
      messages: state.messages,
      loaded: currentChannelMessagesLoaded,
    };

    if (previous.channelId !== channelId) return;
    if (!previous.loaded) return;
    if (areReconnectSoundsSuppressed()) return;

    if (
      shouldPlayCurrentChannelMessageSound(
        previous.messages,
        state.messages,
        state.user?.id,
      ) &&
      !(channelId && isChannelSilenced(channelId))
    ) {
      playMessageReceived();
    }
  }, [channelId, currentChannelMessagesLoaded, state.messages, state.user?.id]);

  const markNotificationsForMessage = useCallback(
    (messageId: string) => {
      if (!channelId) return;
      const ids = getUnreadNotificationIdsForMessage(
        notificationsRef.current,
        messageId,
        channelId,
      );
      if (ids.length > 0) {
        void markNotificationsRead(ids);
      }
    },
    [channelId, markNotificationsRead],
  );

  /**
   * True while a target older than the loaded messages is fetched, and after a
   * channel's first load failed. What the list shows then is not the reader's
   * place: nothing is saved or marked read, and a pending jump stays pending.
   */
  const fetchingTargetRef = useRef(false);
  /** Whether the reader is still at that end. */
  const atEndWhileFetchingRef = useRef(true);
  /** The channel's first load failed; it opens again once messages are in. */
  const openFailedRef = useRef(false);
  /**
   * The latest request that set `loading`. Requests overlap: only that one may
   * clear it, or the two refs below.
   */
  const loadingOwnerRef = useRef(0);
  const olderOwnerRef = useRef<number | null>(null);
  /** A jump to a message is fetching. */
  const fetchingJumpRef = useRef(false);
  /** A jump to the present is fetching: the list is still where it was. */
  const fetchingPresentRef = useRef<{
    controller: AbortController;
    restart: () => Promise<void>;
  } | null>(null);
  /** Newer messages are being asked for, by the list or by "Try again". */
  const loadingNewerRef = useRef(false);
  /** A jump has taken the reader somewhere since the channel was opened. */
  const jumpedSinceOpenRef = useRef(false);

  const handleInitialScrollSettled = useCallback(() => {
    if (fetchingTargetRef.current || fetchingJumpRef.current) return;
    const targetMessageId = internalPendingJumpRef.current ?? anchorScrollId;
    if (!targetMessageId || targetMessageId === "BOTTOM") return;
    markNotificationsForMessage(targetMessageId);
    if (pendingInitialJumpRef.current === targetMessageId) {
      pendingInitialJumpRef.current = null;
      internalPendingJumpRef.current = null;
      onJumpedRef.current?.();
    }
  }, [anchorScrollId, markNotificationsForMessage]);

  const handleMessageVisible = useCallback(
    (messageId: string) => {
      markNotificationsForMessage(messageId);
    },
    [markNotificationsForMessage],
  );

  // A saved row or the first unread can be clamped at the end. Only the
  // list knows where the reader actually landed.
  const isAtBottomRef = useRef<boolean | null>(null);
  const isUnmountingRef = useRef(false);
  const lastTopRef = useRef<{ id: string; offset: number } | null>(null);
  const lastPersistedRef = useRef<typeof lastTopRef.current>(null);
  const scrollPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const isDocumentHiddenRef = useRef(
    typeof document !== "undefined"
      ? !document.hasFocus() || document.hidden
      : false,
  );
  const prevMessageCountRef = useRef(state.messages.length);
  const separatorLockedRef = useRef(false);
  // A newer Ready or a page that replaces this window owns its end. Paging
  // backwards can cancel our request, but cannot close a gap at that end.
  const refresh = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!channelId) return;
    return registerHistoryReader(channelId, () => {
      refresh.current?.abort();
      refresh.current = null;
      // A page requested before the outage can miss messages. Restart the
      // press so its fresh reply also finishes the jump and clears the button.
      if (fetchingPresentRef.current)
        return fetchingPresentRef.current.restart();
      const list = virtualListRef.current;
      if (!list || fetchingJumpRef.current || fetchingTargetRef.current) return;
      const atEnd = !isDetached && list.atReadEnd();
      let place = atEnd ? undefined : list.firstVisible?.();
      const last = useChatStore
        .getState()
        .messages.findLast((row) => !row.pending);
      if ((!atEnd && !place) || !last) return;
      const visit = channelRequestControllerRef.current;
      const request = new AbortController();
      refresh.current = request;
      const ownsWindow = () =>
        refresh.current === request &&
        !visit?.signal.aborted &&
        useChatStore.getState().activeChannelId === channelId;
      // Stay attached and follow live arrivals while waiting. Reread the
      // position at retry time, but keep the first snapshot and cursor.
      const retry = async () => {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(
            done,
            backoffDelay(CHAT_SOCKET_POLICY.backoff, 0, Math.random),
          );
          function done() {
            clearTimeout(timer);
            request.signal.removeEventListener("abort", done);
            resolve();
          }
          request.signal.addEventListener("abort", done);
        });
        const now = virtualListRef.current;
        if (ownsWindow() && now && !now.isFollowingEnd())
          place = now.firstVisible?.();
      };
      const keepWindow = (manual = false) => {
        if (!ownsWindow()) return;
        refresh.current = null;
        // The retry row adds space below the last message.
        const end = manual && virtualListRef.current?.atReadEnd();
        flushSync(() => {
          dispatch({ type: "OPEN_MESSAGE_END", channelId, last });
          setLocalState({
            isDetached: true,
            // Do not let the list's end check start a third attempt.
            hasMoreAfterAnchor: !manual,
            newerLoad: manual ? "failed" : null,
            refreshPlace: { end },
          });
        });
      };
      return {
        get around() {
          return place?.id;
        },
        retry: atEnd ? retry : undefined,
        current: () => ownsWindow() && !request.signal.aborted,
        release() {
          if (ownsWindow()) refresh.current = null;
        },
        keepWindow,
        replace(page, anchor, commit) {
          if (!place && virtualListRef.current?.isFollowingEnd() !== false) {
            refresh.current = null;
            flushSync(() => {
              setLocalState({ hasMore: page.hasMoreBefore });
              commit();
            });
            // A new tail has its own measured read after layout. An unchanged
            // one may have been blocked for the entire request.
            if (
              previousTail.current.at ===
              useChatStore.getState().messages.at(-1)?.created_at
            )
              markReadAtEndRef.current();
            return;
          }
          const visible = virtualListRef.current?.firstVisible?.();
          if (!visible) return keepWindow();
          // A 404 can move the original anchor to its neighbour. If the
          // reader moved instead, use their row and its offset right now.
          const id = visible.id === place?.id ? anchor : visible.id;
          if (id && !page.messages.some((row) => row.id === id))
            return keepWindow();
          refresh.current = null;
          flushSync(() => {
            setLocalState({
              refreshPlace: id ? { row: { id, y: visible.y } } : undefined,
              isDetached: page.hasMoreAfter,
              hasMoreAfterAnchor: page.hasMoreAfter,
              hasMore: page.hasMoreBefore,
              olderLoad: null,
              newerLoad: null,
            });
            commit();
            // Filling in history must not count as a batch of new arrivals.
            if (id)
              prevMessageCountRef.current =
                useChatStore.getState().messages.length;
          });
        },
      };
    });
  }, [channelId, dispatch, isDetached]);

  // A bottom report can predate an append, a queued jump or a change of
  // channel. Check the list again before acknowledging what is on screen.
  const markReadAtEnd = useCallback(
    (beforePaint = false) => {
      if (
        !channelId ||
        !isAtBottomRef.current ||
        isDocumentHiddenRef.current ||
        isChatCovered() ||
        refresh.current ||
        isDetached ||
        fetchingTargetRef.current ||
        fetchingJumpRef.current ||
        fetchingPresentRef.current ||
        olderOwnerRef.current === loadingOwnerRef.current ||
        loadingNewerRef.current ||
        scheduledJumpRef.current ||
        virtualListRef.current?.atReadEnd() === false
      )
        return;

      const live = useChatStore.getState();
      if (live.activeChannelId !== channelId) return;
      const last = live.messages.at(-1);
      // The messages and read-state requests race on reconnect. The channel
      // summary may still name the old row when the new one is on screen.
      if (
        last &&
        !last.pending &&
        last.channel_id === channelId &&
        (!live.readStates[channelId] ||
          last.created_at > live.readStates[channelId])
      ) {
        const read = () => markChannelRead(channelId, last.created_at);
        // Only a measured arrival in its animation frame needs to commit
        // before paint. The other paths may run during React's own commit.
        if (beforePaint) flushSync(read);
        else read();
      }
      if (unreadCount > 0) {
        setLocalState({ unreadCount: 0, unreadSince: null });
        separatorLockedRef.current = true;
      }
    },
    [channelId, isDetached, markChannelRead, unreadCount],
  );

  // Track document visibility AND window focus
  useEffect(() => {
    const updateHidden = () => {
      isDocumentHiddenRef.current = document.hidden || !document.hasFocus();
    };

    const onReturn = () => {
      const wasHidden = isDocumentHiddenRef.current;
      updateHidden();

      if (wasHidden && !isDocumentHiddenRef.current) markReadAtEnd();
    };

    const onLeave = () => {
      updateHidden();
    };

    const unsubscribe = onChatUncovered(() => {
      updateHidden();
      if (!isDocumentHiddenRef.current) markReadAtEnd();
    });
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    window.addEventListener("blur", onLeave);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("blur", onLeave);
    };
  }, [markReadAtEnd]);

  // Set unread separator when new messages arrive while tab is hidden
  useEffect(() => {
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = state.messages.length;

    if (!isDocumentHiddenRef.current && !isChatCovered()) return;
    if (!channelId) return;
    if (state.messages.length <= prevCount) return;

    // New messages arrived while hidden — find the first new one
    const newMessages = state.messages.slice(prevCount);
    const ownMessages = newMessages.filter(
      (m) => m.author_id !== state.user?.id,
    );
    if (ownMessages.length === 0) return;

    setLocalState((prev: any) => {
      // If separator is locked (user already saw previous batch),
      // replace it with the new position
      if (separatorLockedRef.current) {
        separatorLockedRef.current = false;
        return {
          unreadSeparatorId: ownMessages[0].id,
          unreadCount: ownMessages.length,
          unreadSince: ownMessages[0].created_at,
        };
      }
      // Same unfocused session — accumulate count, keep separator at first unread
      if (prev.unreadSeparatorId) {
        return {
          unreadCount: prev.unreadCount + ownMessages.length,
        };
      }
      return {
        unreadSeparatorId: ownMessages[0].id,
        unreadCount: ownMessages.length,
        unreadSince: ownMessages[0].created_at,
      };
    });
  }, [state.messages, state.messages.length, channelId, state.user?.id]);

  useEffect(() => {
    return () => {
      isUnmountingRef.current = true;
      refresh.current?.abort();
      channelRequestControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    // Retrying a failed load can reuse a list already showing live rows.
    isAtBottomRef.current = null;
    lastPersistedRef.current = null;
    lastTopRef.current = null;
    return () => {
      if (scrollPersistTimerRef.current != null) {
        clearTimeout(scrollPersistTimerRef.current);
        scrollPersistTimerRef.current = null;
      }
    };
  }, [channelId]);

  const flushScrollPosition = useCallback(() => {
    if (scrollPersistTimerRef.current != null) {
      clearTimeout(scrollPersistTimerRef.current);
      scrollPersistTimerRef.current = null;
    }
    if (isUnmountingRef.current || !channelId) return;
    if (isDetached && useChatStore.getState().jumpAnchors[channelId]) return;
    if (isAtBottomRef.current !== false || placeHoldRef.current) return;
    const top = lastTopRef.current;
    const last = lastPersistedRef.current;
    if (!top || (top.id === last?.id && top.offset === last.offset)) return;
    if (!isStored(top.id)) return;
    lastPersistedRef.current = top;
    dispatch({
      type: "SET_SCROLL_POSITION",
      channelId,
      messageId: top.id,
      offset: top.offset,
    });
  }, [channelId, dispatch, isDetached]);

  const markReadAtEndRef = useRef(markReadAtEnd);
  useEffect(() => {
    markReadAtEndRef.current = markReadAtEnd;
  }, [markReadAtEnd]);

  // History can end with an old message of ours. Only a confirmed send
  // counts, even if its nonce replaced a pending row above the latest one.
  const send = state.lastConfirmedSend;
  const previousSend = useRef(send);
  useEffect(() => {
    if (previousSend.current === send) return;
    previousSend.current = send;
    if (send && send.channelId === channelId)
      markChannelRead(channelId, send.at);
  }, [channelId, send, markChannelRead]);

  // Following the conversation does not change the bottom flag. Watch the
  // confirmed tail, including a reconnect that replaces the whole page.
  const tail = state.messages.at(-1);
  const at = tail?.created_at;
  const tailChannel = tail?.channel_id;
  const opened = localState.openedChannelId === channelId;
  const previousTail = useRef({ channelId, at });
  useEffect(() => {
    if (loading || tail?.pending) return;
    const previous = previousTail.current;
    if (
      !opened ||
      !channelId ||
      previous.channelId !== channelId ||
      !at ||
      tailChannel !== channelId ||
      (previous.at && previous.at >= at)
    ) {
      previousTail.current = { channelId, at };
      return;
    }

    // An intervening fetch can cancel the frame. Only consume the arrival
    // when the list has had its chance to follow and measure the new end.
    const frame = requestAnimationFrame(() => {
      if (useChatStore.getState().messages.at(-1)?.created_at === at) {
        previousTail.current = { channelId, at };
        markReadAtEndRef.current(true);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [channelId, at, tailChannel, opened, tail?.pending, loading]);

  const handleAtBottom = useCallback(
    (isAtBottom: boolean, source: BottomChangeSource = "scroll") => {
      if (isUnmountingRef.current) return;

      isAtBottomRef.current = isAtBottom;
      if (fetchingTargetRef.current || fetchingJumpRef.current) {
        atEndWhileFetchingRef.current = isAtBottom;
        return;
      }

      // Measuring the opening isn't a scroll. Keep the saved place even
      // when the list couldn't put its row at the top.
      if (source === "opened" || source === "settled") {
        if (isAtBottom && !isDetached) markReadAtEnd();
        return;
      }

      // The last page moved the end. Keep the reader's jump target until
      // they scroll instead of saving the top row of the old page.
      if (!isAtBottom && source === "last-page") return;

      // Only lock scroll position in detached mode with an active jump anchor.
      // Scroll-up detached mode (no jump anchor) saves positions normally.
      const hasJumpAnchor = !!(
        channelId && useChatStore.getState().jumpAnchors[channelId]
      );
      const lockPosition = isDetached && hasJumpAnchor;

      debugChatScroll("handleAtBottom", {
        channelId,
        isAtBottom,
        isDetached,
        hasJumpAnchor,
        lockPosition,
        lastTopId: lastTopRef.current?.id ?? null,
      });

      if (isAtBottom && channelId && !isDetached) {
        if (scrollPersistTimerRef.current != null) {
          clearTimeout(scrollPersistTimerRef.current);
          scrollPersistTimerRef.current = null;
        }
        markReadAtEnd();
        placeHoldRef.current = false;
        lastPersistedRef.current = null;
        dispatch({
          type: "SET_SCROLL_POSITION",
          channelId,
          messageId: "BOTTOM",
        });
        dispatch({ type: "CLEAR_JUMP_ANCHOR", channelId });
      } else if (!isAtBottom && channelId && !lockPosition) {
        const top = lastTopRef.current;
        if (top && !placeHoldRef.current && isStored(top.id)) {
          lastPersistedRef.current = top;
          dispatch({
            type: "SET_SCROLL_POSITION",
            channelId,
            messageId: top.id,
            offset: top.offset,
          });
        }
      }
    },
    [channelId, isDetached, markReadAtEnd, dispatch],
  );
  const handleAtBottomRef = useRef(handleAtBottom);
  useEffect(() => {
    handleAtBottomRef.current = handleAtBottom;
  }, [handleAtBottom]);

  const handleScrollRangeChange = useCallback(
    (messageId: string, offset: number, byReader: boolean) => {
      // A row of the list that the fetch is about to replace.
      if (fetchingTargetRef.current || fetchingJumpRef.current) return;
      lastTopRef.current = { id: messageId, offset };

      if (isUnmountingRef.current) return;
      if (!channelId) return;
      // Only lock in detached mode with a jump anchor
      const live = useChatStore.getState();
      const hasJumpAnchor = !!live.jumpAnchors[channelId];
      if (byReader) placeHoldRef.current = false;

      debugChatScroll("handleScrollRangeChange", {
        channelId,
        messageId,
        isDetached,
        hasJumpAnchor,
        isAtBottom: isAtBottomRef.current,
      });

      // The end of a loaded part is a place like any other. But a failed refresh
      // detaches a list at the real end too, with nothing stored, "BOTTOM", or
      // the last row without an offset.
      const place = live.scrollPositions[channelId];
      const canSave =
        isAtBottomRef.current === false ||
        (isAtBottomRef.current &&
          isDetached &&
          place &&
          (live.jumpAnchors[channelId] === place ||
            live.scrollOffsets[channelId] !== undefined));

      // At once: the reader may leave now. In one step: with the anchor gone
      // and no new place, a return would show the old target.
      if (byReader && canSave && isStored(messageId)) {
        clearTimeout(scrollPersistTimerRef.current ?? undefined);
        scrollPersistTimerRef.current = null;
        lastPersistedRef.current = lastTopRef.current;
        dispatch({ type: "SET_SCROLL_POSITION", channelId, messageId, offset });
        if (hasJumpAnchor) dispatch({ type: "CLEAR_JUMP_ANCHOR", channelId });
        return;
      }

      if (isDetached && hasJumpAnchor) return;
      if (isAtBottomRef.current !== false) return;

      if (scrollPersistTimerRef.current != null) {
        clearTimeout(scrollPersistTimerRef.current);
      }
      scrollPersistTimerRef.current = setTimeout(() => {
        scrollPersistTimerRef.current = null;
        flushScrollPosition();
      }, 120);
    },
    [channelId, dispatch, flushScrollPosition, isDetached],
  );

  const handleLoadMore = useCallback(async () => {
    // There is nothing to page back from until the channel has opened.
    if (!channelId || !hasMore || loading || openFailedRef.current) return;
    if (fetchingJumpRef.current || fetchingPresentRef.current) return;
    const oldest = state.messages[0];
    if (!oldest) return;
    const owner = ++loadingOwnerRef.current;
    olderOwnerRef.current = owner;
    setLocalState((s: any) => ({
      loading: true,
      olderLoad: s.olderLoad && "retrying",
    }));
    const requestController = channelRequestControllerRef.current;
    const older = await loadMessages(channelId, messageHistoryCursor(oldest), {
      signal: requestController?.signal,
    });
    if (
      requestController?.signal.aborted ||
      useChatStore.getState().activeChannelId !== channelId ||
      owner !== loadingOwnerRef.current
    )
      return;
    olderOwnerRef.current = null;
    // Neither says anything of what is older: it is asked for again the next
    // time the reader gets there.
    if (older.stale || older.failed) {
      setLocalState((s: any) => ({
        loading: false,
        olderLoad: older.stale ? s.olderLoad && "failed" : "failed",
      }));
      return;
    }
    setLocalState({
      hasMore: older.hasMoreBefore,
      loading: false,
      olderLoad: null,
    });
  }, [channelId, hasMore, loading, state.messages, loadMessages]);

  const handleJumpToPresent = useCallback(async () => {
    clearJumpToast();
    if (!channelId) return;
    placeHoldRef.current = false;
    const owner = ++loadingOwnerRef.current;
    // A retry this takes over from will not report back.
    setLocalState((s: any) => ({
      loading: true,
      olderLoad: s.olderLoad && "failed",
      newerLoad: s.newerLoad && "failed",
    }));
    const requestController = channelRequestControllerRef.current;
    fetchingJumpRef.current = false;
    refresh.current?.abort();
    fetchingPresentRef.current?.controller.abort();
    const press = new AbortController();
    fetchingPresentRef.current = {
      controller: press,
      restart: handleJumpToPresent,
    };
    const linked =
      requestController && anySignal([requestController.signal, press.signal]);
    const result = await loadMessages(channelId, undefined, {
      signal: linked?.signal ?? press.signal,
    }).finally(() => linked?.release());
    if (
      press.signal.aborted ||
      requestController?.signal.aborted ||
      useChatStore.getState().activeChannelId !== channelId ||
      owner !== loadingOwnerRef.current
    )
      return;
    // Nothing came: the reader stays away from the present, with the button.
    if (result.stale || result.failed) {
      fetchingPresentRef.current = null;
      setLocalState({ loading: false });
      if (result.failed && !result.stale) {
        sayJumpFailed("Couldn't load the newest messages.");
      }
      return;
    }
    refresh.current = null;
    const { messages, lastMessageAt } = useChatStore.getState();
    const lastMsg = messages.findLast((row) => !row.pending);
    // At once: until the list is told it is at the present, the rows it has
    // could ask for newer ones.
    flushSync(() =>
      setLocalState({
        anchorScrollId: null,
        isDetached: false,
        hasMoreAfterAnchor: false,
        hasMore: result.hasMoreBefore,
        loading: false,
        olderLoad: null,
        newerLoad: null,
      }),
    );
    fetchingPresentRef.current = null;

    // A cover or a blur can arrive while the newest page is in flight.
    if (!isDocumentHiddenRef.current && !isChatCovered()) {
      // The summary can lag the page after an outage or lead it after a deletion.
      const summary = lastMessageAt[channelId];
      const tail = lastMsg?.created_at;
      const through =
        tail && (!summary || compareTimestamps(tail, summary) > 0)
          ? tail
          : summary;
      if (through) markChannelRead(channelId, through);
      setLocalState({
        unreadSeparatorId: null,
        unreadCount: 0,
        unreadSince: null,
      });
    }
    // Save the actual last message ID so reload resumes from this exact point
    if (lastMsg) {
      dispatch({
        type: "SET_SCROLL_POSITION",
        channelId,
        messageId: lastMsg.id,
      });
    }

    setTimeout(() => virtualListRef.current?.scrollToBottom("auto"), 50);
  }, [channelId, loadMessages, markChannelRead, dispatch]);

  const handleMarkAsRead = useCallback(() => {
    if (!channelId) return;
    markChannelRead(channelId);
    setLocalState({
      unreadSeparatorId: null,
      unreadCount: 0,
      unreadSince: null,
    });
  }, [channelId, markChannelRead]);

  const handleLoadAfter = useCallback(async () => {
    // A scheduled jump can still be standing at the end it is leaving.
    if (
      fetchingJumpRef.current ||
      fetchingPresentRef.current ||
      scheduledJumpRef.current
    )
      return;
    if (!channelId || !isDetached || loadingNewerRef.current) return;
    const newest =
      useChatStore.getState().messagePageEndByChannelId?.[channelId] ??
      state.messages.at(-1);
    if (!newest) return;
    const requestController = channelRequestControllerRef.current;
    loadingNewerRef.current = true;
    setLocalState((s: any) => ({
      newerLoad: s.newerLoad && "retrying",
    }));
    // Only the manual recovery of an attached end can take the reader
    // along. Measure before the rows arrive, not when Retry was pressed.
    let end = false;
    const afterResult = await loadMessagesAfter(
      channelId,
      messageHistoryCursor(newest),
      {
        signal: requestController?.signal,
        beforeAppend() {
          if (!hasMoreAfterAnchor) end = !!virtualListRef.current?.atReadEnd();
        },
      },
    );
    if (requestController?.signal.aborted) return;
    loadingNewerRef.current = false;
    if (useChatStore.getState().activeChannelId !== channelId) return;
    if (afterResult.stale || afterResult.failed) {
      setLocalState((s: any) => ({
        newerLoad: afterResult.stale ? s.newerLoad && "failed" : "failed",
      }));
      return;
    }
    refresh.current = null;
    const { hasMoreAfter } = afterResult;
    // A forward page can consist entirely of live rows already visible.
    // Remeasure so another page remains reachable without a scroll event.
    setLocalState({
      isDetached: hasMoreAfter,
      hasMoreAfterAnchor: hasMoreAfter,
      newerLoad: null,
      refreshPlace: hasMoreAfter ? {} : end ? { end } : undefined,
    });
  }, [
    channelId,
    isDetached,
    hasMoreAfterAnchor,
    state.messages,
    loadMessagesAfter,
  ]);

  const handleSend = useCallback(
    (
      content: string,
      replyToId?: string,
      attachmentIds?: string[],
      uploadedFiles?: Array<{
        id: string;
        url: string;
        filename: string;
        content_type: string;
        size: number;
        is_nsfw?: boolean;
      }>,
      nsfwAttachmentIds?: string[],
    ) => {
      if (!channelId) return;
      const replyMsg = replyToId
        ? (state.messages.find((m) => m.id === replyToId) ??
          replyTo ??
          undefined)
        : undefined;
      const optimisticAttachments: Attachment[] = (uploadedFiles ?? []).map(
        (f) => ({
          id: f.id,
          filename: f.filename,
          file_key: f.url,
          content_type: f.content_type,
          size_bytes: f.size,
          url: f.url,
          is_nsfw: !!f.is_nsfw,
          isGif:
            f.content_type.startsWith("image/") ||
            f.content_type.startsWith("video/")
              ? getGifAttachmentProvider(f.url) !== null
              : undefined,
        }),
      );
      sendMessage(
        channelId,
        content,
        replyToId,
        replyMsg,
        attachmentIds,
        optimisticAttachments,
        nsfwAttachmentIds,
      );
      // A GIF is sent late: a reply chosen since then stays.
      updateDraft(channelId, (draft) =>
        draft.replyTo?.id === replyToId ? { replyTo: null } : {},
      );
    },
    [channelId, sendMessage, state.messages, replyTo],
  );

  const handleTyping = useCallback(() => {
    if (!channelId) return;
    sendTyping(channelId);
  }, [channelId, sendTyping]);

  const handleTogglePins = useCallback(async () => {
    if (showPins) {
      setLocalState({ showPins: false });
      return;
    }
    if (!channelId) return;
    // Pins and a thread share the right-hand panel; opening one closes the other.
    setLocalState({ showPins: true, threadMessageId: null });
    loadPins(channelId);
  }, [showPins, channelId, loadPins]);

  const handleReply = useCallback(
    (message: Message) => {
      if (channelId) updateDraft(channelId, { replyTo: message });
    },
    [channelId],
  );

  const handleUnpin = useCallback(
    (message: Message, skipConfirm: boolean = false) => {
      if (!channelId) return;

      if (skipConfirm) {
        void unpinMessage(channelId, message);
        return;
      }

      setLocalState({
        pinModal: {
          isOpen: true,
          message,
          mode: "unpin",
        },
      });
    },
    [channelId, unpinMessage],
  );

  const handlePin = useCallback(
    (message: Message) => {
      if (!channelId) return;
      setLocalState({
        pinModal: {
          isOpen: true,
          message,
          mode: "pin",
        },
      });
    },
    [channelId],
  );

  const confirmPinAction = useCallback(() => {
    if (!channelId || !pinModal.message) return;

    const setPin = pinModal.mode === "pin" ? pinMessage : unpinMessage;
    void setPin(channelId, pinModal.message);
    setLocalState({ pinModal: { ...pinModal, isOpen: false } });
  }, [channelId, pinModal, pinMessage, unpinMessage]);

  const handleJumpToMessage = useCallback(
    async (messageId: string, options?: { closePins?: boolean }) => {
      clearJumpToast();
      if (options?.closePins !== false) {
        setLocalState({ showPins: false });
      }

      placeHoldRef.current = false;
      refresh.current?.abort();
      const inSlice = state.messages.some((m) => m.id === messageId);
      if (inSlice) {
        // This jump makes no request to supersede the pending page.
        if (fetchingPresentRef.current) {
          fetchingPresentRef.current.controller.abort();
          fetchingPresentRef.current = null;
          setLocalState({ loading: false });
        }
        debugChatScroll("jump in loaded slice", { channelId, messageId });
        scheduleVirtualListJump(messageId);
        markNotificationsForMessage(messageId);
        return;
      }

      if (!channelId) return;
      const owner = ++loadingOwnerRef.current;
      setLocalState((s: any) => ({
        loading: true,
        olderLoad: s.olderLoad && "failed",
        newerLoad: s.newerLoad && "failed",
      }));
      pendingScrollId.current = messageId;
      const requestController = channelRequestControllerRef.current;
      // The list has the new rows before it is told where to go among them:
      // what it reports until then is not the reader's place.
      fetchingPresentRef.current = null;
      // From here an arrival at the end goes unheard. A fetch already under
      // way keeps what it has heard.
      if (!fetchingTargetRef.current && !fetchingJumpRef.current) {
        atEndWhileFetchingRef.current = false;
      }
      fetchingJumpRef.current = true;

      const { hasMoreBefore, hasMoreAfter, stale, failed } =
        await loadMessagesAround(channelId, messageId, {
          signal: requestController?.signal,
        });
      if (
        requestController?.signal.aborted ||
        useChatStore.getState().activeChannelId !== channelId ||
        owner !== loadingOwnerRef.current
      )
        return;
      // Nothing was replaced: the list, and what is stored of it, stay.
      if (stale || failed) {
        fetchingJumpRef.current = false;
        setLocalState({ loading: false });
        // One that something newer overtook has nothing to tell.
        if (failed && !stale) {
          sayJumpFailed("Couldn't jump to that message.");
        }
        // So the reader's arrival at it is taken now.
        if (atEndWhileFetchingRef.current) handleAtBottomRef.current(true);
        // At the end all along: a window that came back during the fetch was
        // not let read it then. History that never loaded is not read.
        else if (
          !fetchingTargetRef.current &&
          !isDetached &&
          isAtBottomRef.current
        ) {
          markReadAtEndRef.current();
        }
        return;
      }
      // The reader is at another place, however the channel opened.
      refresh.current = null;
      fetchingTargetRef.current = false;
      openFailedRef.current = false;
      jumpedSinceOpenRef.current = true;
      // A save still waiting is of the place before the jump, and may not see
      // the new anchor: it was set up by an attached list.
      clearTimeout(scrollPersistTimerRef.current ?? undefined);
      scrollPersistTimerRef.current = null;
      debugChatScroll("jump loaded around target", {
        channelId,
        messageId,
        hasMoreBefore,
        hasMoreAfter,
      });
      // Set align to center so the jumped message is centered visually,
      // matching the reload restore behavior.
      flushSync(() =>
        setLocalState({
          anchorScrollId: messageId,
          openedChannelId: channelId,
          initialScrollAlign: "center",
          initialScrollBehavior: "auto",
          highlightAnchor: true,
          hasMore: hasMoreBefore,
          hasMoreAfterAnchor: hasMoreAfter,
          isDetached: true,
          loading: false,
          olderLoad: null,
          newerLoad: null,
          openLoad: null,
        }),
      );
      fetchingJumpRef.current = false;
      // The target the list had opened at already: it does not go there again.
      if (isDetached && anchorScrollId === messageId) {
        scheduleVirtualListJump(messageId);
      }
      markNotificationsForMessage(messageId);
      // Save the jump anchor so it survives reload
      dispatch({ type: "SET_SCROLL_POSITION", channelId, messageId });
      dispatch({ type: "SET_JUMP_ANCHOR", channelId, messageId });
    },
    [
      anchorScrollId,
      channelId,
      isDetached,
      state.messages,
      loadMessagesAround,
      dispatch,
      markNotificationsForMessage,
      scheduleVirtualListJump,
    ],
  );

  const initChannel = useCallback(() => {
    placeHoldRef.current = false;
    if (!channelId) return;
    channelRequestControllerRef.current?.abort();
    const requestController = new AbortController();
    channelRequestControllerRef.current = requestController;
    refresh.current?.abort();
    refresh.current = null;
    const liveStateAtStart = useChatStore.getState();
    const hasCachedMessages =
      !!liveStateAtStart.messagesLoadedByChannelId[channelId];
    const cachedMessages =
      liveStateAtStart.messagesByChannelId[channelId] ?? [];
    const cachedHasMoreBefore =
      liveStateAtStart.messageHasMoreBeforeByChannelId[channelId] ?? true;
    setLocalState({
      hasMore: hasCachedMessages ? cachedHasMoreBefore : true,
      loading: !hasCachedMessages,
      showPins: false,
      threadMessageId: null,
      showChannelDetails: false,
      isDetached: false,
      anchorScrollId: null,
      openedChannelId: null,
      initialScrollAlign: "end",
      initialScrollBehavior: "auto",
      highlightAnchor: false,
      restoresSavedPlace: false,
      savedOffset: undefined,
      olderLoad: null,
      newerLoad: null,
      openLoad: null,
    });
    pendingScrollId.current = null;
    scheduledJumpRef.current = null;
    olderOwnerRef.current = null;
    fetchingTargetRef.current = false;
    fetchingJumpRef.current = false;
    fetchingPresentRef.current = null;
    loadingNewerRef.current = false;
    openFailedRef.current = false;
    jumpedSinceOpenRef.current = false;
    debugChatScroll("init channel", {
      channelId,
      hasCachedMessages,
      cachedMessageCount: cachedMessages.length,
    });

    const startTargetFetch = () => {
      fetchingTargetRef.current = true;
      atEndWhileFetchingRef.current = true;
      setLocalState({ openedChannelId: channelId, anchorScrollId: "BOTTOM" });
    };

    // The list stays at its end, and that arrival went unheard. It reads the
    // channel as any other, but the saved place stays for a later fetch. A
    // superseded fetch says nothing: the reader has gone on to something else.
    const arriveAfterFailedFetch = (superseded?: boolean) => {
      if (superseded || !atEndWhileFetchingRef.current) return;
      isAtBottomRef.current = true;
      markReadAtEndRef.current();
    };

    const applyLoadedMessages = (
      result: Awaited<ReturnType<typeof loadMessages>>,
    ) => {
      if (
        isUnmountingRef.current ||
        requestController.signal.aborted ||
        useChatStore.getState().activeChannelId !== channelId
      )
        return;
      const msgs = result.messages;
      const liveState = useChatStore.getState();

      debugChatScroll("init channel loaded", {
        channelId,
        messageCount: msgs.length,
        hasMoreBefore: result.hasMoreBefore,
        pendingJump: internalPendingJumpRef.current,
        savedScrollId: liveState.scrollPositions[channelId] ?? null,
        jumpAnchor: liveState.jumpAnchors[channelId] ?? null,
        lastReadTimestamp: liveState.readStates[channelId] ?? null,
        fromCache: hasCachedMessages,
      });

      if (internalPendingJumpRef.current) {
        clearJumpToast();
        const msgId = internalPendingJumpRef.current;
        pendingInitialJumpRef.current = msgId;

        if (!msgs.some((m) => m.id === msgId)) {
          startTargetFetch();
          loadMessagesAround(channelId, msgId, {
            signal: requestController.signal,
          }).then(({ hasMoreBefore, hasMoreAfter, stale }) => {
            if (isUnmountingRef.current || requestController.signal.aborted)
              return;
            fetchingTargetRef.current = false;
            const loadedTarget = useChatStore
              .getState()
              .messages.some((m) => m.id === msgId);

            if (!loadedTarget) {
              // Asked for and not reached, whatever the answer was.
              if (
                !stale &&
                useChatStore.getState().activeChannelId === channelId
              ) {
                sayJumpFailed("Couldn't jump to that message.");
              }
              pendingInitialJumpRef.current = null;
              internalPendingJumpRef.current = null;
              onJumpedRef.current?.();
              setLocalState({
                hasMore: result.hasMoreBefore,
                loading: false,
                anchorScrollId: "BOTTOM",
                openedChannelId: channelId,
                initialScrollAlign: "end",
                initialScrollBehavior: "auto",
              });
              arriveAfterFailedFetch(stale);
              return;
            }

            setLocalState({
              hasMore: hasMoreBefore,
              hasMoreAfterAnchor: hasMoreAfter,
              loading: false,
              anchorScrollId: msgId,
              openedChannelId: channelId,
              initialScrollAlign: "center",
              initialScrollBehavior: "auto",
              isDetached: true,
              highlightAnchor: true,
              restoreInProgress: true,
            });
            markNotificationsForMessage(msgId);
            dispatch({
              type: "SET_SCROLL_POSITION",
              channelId,
              messageId: msgId,
            });
            dispatch({
              type: "SET_JUMP_ANCHOR",
              channelId,
              messageId: msgId,
            });
          });
          return;
        }

        isAtBottomRef.current = null;
        setLocalState({
          hasMore: result.hasMoreBefore,
          hasMoreAfterAnchor: result.hasMoreAfter,
          isDetached: result.hasMoreAfter,
          loading: false,
          anchorScrollId: msgId,
          openedChannelId: channelId,
          initialScrollAlign: "center",
          initialScrollBehavior: "auto",
          highlightAnchor: true,
          restoreInProgress: true,
        });
        dispatch({ type: "SET_SCROLL_POSITION", channelId, messageId: msgId });
        dispatch({ type: "SET_JUMP_ANCHOR", channelId, messageId: msgId });
      } else {
        const lastScrollId = liveState.scrollPositions[channelId];
        const savedOffset = liveState.scrollOffsets[channelId];
        const lastReadTimestamp = liveState.readStates[channelId];

        let targetId: string | null = null;
        let targetAlign = "end";
        let savedPlace = false;

        // 1. If we have a saved scroll position, find it
        if (lastScrollId && lastScrollId !== "BOTTOM") {
          if (msgs.some((m) => m.id === lastScrollId)) {
            // Message is in the initial batch — check if it's the last message
            // (meaning user was at the bottom). If so, scroll to end.
            const isLastMessage =
              msgs.length > 0 && msgs[msgs.length - 1].id === lastScrollId;
            targetId = lastScrollId;
            savedPlace = true;
            placeHoldRef.current = true;
            // Without an offset the last one means the end: see "Jump to present".
            targetAlign =
              isLastMessage && savedOffset === undefined ? "end" : "start";
            debugChatScroll("restore saved id in initial slice", {
              channelId,
              lastScrollId,
              isLastMessage,
              targetAlign,
            });
          } else {
            // Saved position is not in the initial messages (historical context).
            // Load messages around that position.
            startTargetFetch();
            loadMessagesAround(channelId, lastScrollId, {
              signal: requestController.signal,
            }).then(({ hasMoreBefore, hasMoreAfter, stale }) => {
              if (isUnmountingRef.current || requestController.signal.aborted)
                return;
              fetchingTargetRef.current = false;
              const restoredState = useChatStore.getState();
              // Gone or unreachable: the list stays at the end it opened at.
              if (!restoredState.messages.some((m) => m.id === lastScrollId)) {
                setLocalState({
                  hasMore: result.hasMoreBefore,
                  loading: false,
                });
                arriveAfterFailedFetch(stale);
                return;
              }
              if (!stale) placeHoldRef.current = true;
              // Highlight only if this position was from a manual jump, and not
              // one the reader has scrolled to since.
              const wasJump =
                savedOffset === undefined &&
                restoredState.jumpAnchors[channelId] === lastScrollId;
              debugChatScroll("restore saved id via around load", {
                channelId,
                lastScrollId,
                hasMoreBefore,
                hasMoreAfter,
                wasJump,
              });
              setLocalState({
                hasMore: hasMoreBefore,
                hasMoreAfterAnchor: hasMoreAfter,
                loading: false,
                anchorScrollId: lastScrollId,
                openedChannelId: channelId,
                initialScrollAlign: wasJump ? "center" : "start",
                initialScrollBehavior: "auto",
                isDetached: true,
                highlightAnchor: wasJump,
                restoresSavedPlace: !wasJump,
                savedOffset,
                restoreInProgress: true,
              });
            });
            return; // Don't fall through
          }
        } else if (lastScrollId === "BOTTOM") {
          // Legacy fallback for stored "BOTTOM" values
          targetId = null;
          targetAlign = "end";
        } else if (lastReadTimestamp) {
          // 2. No saved scroll — check for unread messages
          const firstUnread = msgs.find(
            (m) => m.created_at > lastReadTimestamp,
          );
          if (firstUnread) {
            targetId = firstUnread.id;
            targetAlign = "start";
            debugChatScroll("restore first unread", {
              channelId,
              messageId: targetId,
              lastReadTimestamp,
            });
          }
        }
        // 3. Default: no target = scroll to end

        // Compute unread separator — only if NOT landing at the bottom
        // while the window is focused (user sees everything immediately)
        // A cached window from a jump may end before the channel does.
        // Aim at its last row if there is no more specific target.
        if (result.hasMoreAfter) targetId ??= msgs.at(-1)?.id ?? null;
        if (targetId) isAtBottomRef.current = null;
        const landingAtBottom =
          !result.hasMoreAfter && (!targetId || targetAlign === "end");
        const windowFocused =
          typeof document !== "undefined" &&
          document.hasFocus() &&
          !document.hidden &&
          !isChatCovered();
        const lastRead = liveState.readStates[channelId];
        let separatorId: string | null = null;
        let unreadMsgCount = 0;
        let firstUnreadTime: string | null = null;

        if (lastRead && !(landingAtBottom && windowFocused)) {
          for (const m of msgs) {
            if (m.created_at > lastRead) {
              if (!separatorId) {
                separatorId = m.id;
                firstUnreadTime = m.created_at;
              }
              unreadMsgCount++;
            }
          }
        }

        // If landing at bottom with focus, mark as read immediately
        if (landingAtBottom && windowFocused && channelId) {
          markChannelRead(channelId);
        }

        setLocalState({
          hasMore: result.hasMoreBefore,
          loading: false,
          anchorScrollId: targetId || "BOTTOM",
          openedChannelId: channelId,
          initialScrollAlign: targetAlign,
          initialScrollBehavior: "auto",
          isDetached: result.hasMoreAfter,
          hasMoreAfterAnchor: result.hasMoreAfter,
          restoreInProgress: true,
          restoresSavedPlace: savedPlace,
          savedOffset,
          unreadSeparatorId: separatorId,
          unreadCount: unreadMsgCount,
          unreadSince: firstUnreadTime,
        });

        debugChatScroll("init channel restore state", {
          channelId,
          anchorScrollId: targetId || "BOTTOM",
          initialScrollAlign: targetAlign,
          landingAtBottom,
          windowFocused,
          separatorId,
          unreadMsgCount,
        });
      }
    };

    if (hasCachedMessages) {
      applyLoadedMessages({
        messages: cachedMessages,
        hasMoreBefore: cachedHasMoreBefore,
        hasMoreAfter:
          liveStateAtStart.messageHasMoreAfterByChannelId[channelId] ?? false,
      });
    } else {
      loadMessages(channelId, undefined, {
        signal: requestController.signal,
      }).then((result) => {
        if (requestController.signal.aborted) return;
        if (!result.failed) {
          applyLoadedMessages(result);
          return;
        }
        if (
          isUnmountingRef.current ||
          useChatStore.getState().activeChannelId !== channelId ||
          jumpedSinceOpenRef.current
        )
          return;
        // Not an empty channel: it opens with no rows, or with what arrives
        // live, and `hasMore` stays.
        openFailedRef.current = true;
        fetchingTargetRef.current = true;
        setLocalState({
          loading: false,
          openedChannelId: channelId,
          anchorScrollId: "BOTTOM",
          // No row where the messages are already in: the effect below opens
          // the channel on them.
          openLoad: useChatStore.getState().messagesLoadedByChannelId[channelId]
            ? null
            : "failed",
        });
      });
    }
    prevChannelRef.current = channelId;
  }, [
    channelId,
    dispatch,
    loadMessages,
    loadMessagesAround,
    markChannelRead,
    markNotificationsForMessage,
  ]);

  useEffect(() => {
    initChannel();
  }, [initChannel]);

  // The dialog's message is in the channel being left. Not in initChannel: that
  // also runs when a failed opening recovers.
  useEffect(() => {
    setLocalState((s: any) => ({ pinModal: { ...s.pinModal, isOpen: false } }));
  }, [channelId]);

  // A reconnect or "Try again" loads the channel: that makes the opening good.
  // Not over a jump that is fetching; `loading` runs this again once it ends.
  useEffect(() => {
    if (!openFailedRef.current || fetchingJumpRef.current) return;
    if (currentChannelMessagesLoaded) initChannel();
  }, [currentChannelMessagesLoaded, loading, initChannel]);

  const handleRetryOpening = useCallback(async () => {
    if (!channelId || !openFailedRef.current) return;
    if (localState.openLoad === "retrying" || fetchingJumpRef.current) return;
    const requestController = channelRequestControllerRef.current;
    setLocalState({ openLoad: "retrying" });
    const result = await loadMessages(channelId, undefined, {
      signal: requestController?.signal,
    });
    if (requestController?.signal.aborted) return;
    // Messages that came in open the channel above, which takes the row away.
    if (result.failed || result.stale) {
      setLocalState((s: any) => ({ openLoad: s.openLoad && "failed" }));
    }
  }, [channelId, localState.openLoad, loadMessages]);

  // A banner can appear after the list reported its opening position.
  useEffect(() => {
    if (unreadCount > 0 && !loading) markReadAtEnd();
  }, [unreadCount, loading, markReadAtEnd]);

  useEffect(
    function fulfillPendingJump() {
      if (!pendingScrollId.current) return;
      const msgId = pendingScrollId.current;
      const found = state.messages.some((m) => m.id === msgId);
      if (!found) return;
      pendingScrollId.current = null;
    },
    [state.messages],
  );

  useEffect(
    function registerJumpEvents() {
      const handler = (e: Event) => {
        const { channelId: targetChannelId, messageId } = (e as CustomEvent)
          .detail;
        if (targetChannelId === channelId) {
          handleJumpToMessage(messageId);
        } else {
          internalPendingJumpRef.current = messageId;
        }
      };
      window.addEventListener("jump-to-message", handler);
      return () => window.removeEventListener("jump-to-message", handler);
    },
    [channelId, handleJumpToMessage],
  );

  useEffect(
    function registerEditLastMessage() {
      const handler = () => {
        if (!state.user?.id) return;
        for (let i = state.messages.length - 1; i >= 0; i--) {
          const msg = state.messages[i];
          if (msg.author_id === state.user.id && !msg.pending) {
            window.dispatchEvent(new CustomEvent(`edit-message-${msg.id}`));
            scheduleVirtualListJump(msg.id);
            return;
          }
        }
      };
      window.addEventListener("edit-last-message", handler);
      return () => window.removeEventListener("edit-last-message", handler);
    },
    [scheduleVirtualListJump, state.messages, state.user?.id],
  );

  const userPermissions = useMemo(() => {
    return (
      state.members
        .find((m) => m.user.id === state.user?.id)
        ?.roles?.reduce((acc, r) => acc | r.permissions, 0) ?? 0
    );
  }, [state.members, state.user?.id]);

  const channelData = useMemo(() => {
    return state.channels.find((c) => c.id === channelId);
  }, [state.channels, channelId]);

  const effectivePermissions = channelData?.permissions ?? userPermissions;
  const canSendMessages =
    hasPermission(effectivePermissions, PERMISSIONS.SEND_MESSAGES) ||
    hasPermission(effectivePermissions, PERMISSIONS.ADMINISTRATOR);

  const canPin = useMemo(() => {
    return (
      hasPermission(userPermissions, PERMISSIONS.MANAGE_MESSAGES) ||
      hasPermission(userPermissions, PERMISSIONS.MANAGE_CHANNELS) ||
      hasPermission(userPermissions, PERMISSIONS.MANAGE_SERVER) ||
      hasPermission(userPermissions, PERMISSIONS.ADMINISTRATOR)
    );
  }, [userPermissions]);

  const canDeleteMessages = useMemo(() => {
    return (
      hasPermission(effectivePermissions, PERMISSIONS.MANAGE_MESSAGES) ||
      hasPermission(effectivePermissions, PERMISSIONS.ADMINISTRATOR)
    );
  }, [effectivePermissions]);

  const canManageChannel =
    hasPermission(userPermissions, PERMISSIONS.MANAGE_CHANNELS) ||
    hasPermission(userPermissions, PERMISSIONS.ADMINISTRATOR);

  // Whether to wire Kick and Ban up at all; each menu then checks its target.
  const canKick = useChatStore((s) => canRemoveMember(s, "kick"));
  const canBan = useChatStore((s) => canRemoveMember(s, "ban"));

  // Kick opens KickMemberDialog; the request runs from its confirm button.
  const [kickTarget, setKickTarget] = useState<KickTarget | null>(null);
  const handleKick = useCallback(
    (userId: string, username: string) => {
      const serverId = state.activeServerId;
      if (!serverId || serverId === "@me") return;
      setKickTarget({ serverId, userId, username });
    },
    [state.activeServerId],
  );
  const closeKick = useCallback(() => setKickTarget(null), []);
  const confirmKick = useCallback(async (target: KickTarget) => {
    await apiDelete(`/api/servers/${target.serverId}/members/${target.userId}`);
    toast.success(`Kicked ${target.username}`, { account: true });
  }, []);

  // Ban opens BanMemberDialog (reason + confirm); the request runs from it.
  const [banTarget, setBanTarget] = useState<BanTarget | null>(null);
  const handleBan = useCallback(
    (targetUserId: string, username: string) => {
      const serverId = state.activeServerId;
      if (!serverId || serverId === "@me") return;
      setBanTarget({ serverId, userId: targetUserId, username });
    },
    [state.activeServerId],
  );
  const closeBan = useCallback(() => setBanTarget(null), []);
  const confirmBan = useCallback(async (target: BanTarget, reason: string) => {
    await apiPost(`/api/servers/${target.serverId}/bans`, {
      user_id: target.userId,
      reason: reason || undefined,
    });
    toast.success(`Banned ${target.username}`, { account: true });
  }, []);

  const handleThread = useCallback((messageId: string) => {
    setLocalState({ threadMessageId: messageId, showPins: false });
  }, []);

  // dragover fires every few ms: only touch state when what shows changes.
  const dragKeyRef = useRef("");
  const onDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      // Sizes are known only where the browser exposes the files mid-drag.
      const oversize = dragOverSituation(
        e.dataTransfer?.files ?? [],
        attachmentLimit,
      );
      const key = `on:${oversize ? JSON.stringify(oversize) : ""}`;
      if (dragKeyRef.current === key) return;
      dragKeyRef.current = key;
      setLocalState({ isDragging: true, dragOversize: oversize });
    },
    [attachmentLimit],
  );

  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragKeyRef.current = "";
    setLocalState({ isDragging: false, dragOversize: null });
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragKeyRef.current = "";
    setLocalState({ isDragging: false, dragOversize: null });
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      const event = new CustomEvent("drop-files", { detail: files });
      window.dispatchEvent(event);
    }
  }, []);

  const typingUsers = useMemo(() => {
    if (!channelId) return [];
    return Array.from(state.typingUsers[channelId] ?? [])
      .filter((id) => id !== state.user?.id)
      .map((id) => {
        const member = state.members.find((m) => m.user.id === id);
        const dmRecipient = state.dmChannels.find(
          (dm) => dm.recipient?.id === id,
        )?.recipient;
        return getDisplayName(member?.user ?? dmRecipient, "Someone");
      });
  }, [
    channelId,
    state.typingUsers,
    state.user?.id,
    state.members,
    state.dmChannels,
  ]);

  const pinnedCount = state.pinnedMessages.length;

  return {
    state,
    localState,
    setLocalState,
    pinModal,
    showPins,
    hasMore,
    loading,
    isDetached,
    hasMoreAfterAnchor,
    anchorScrollId,
    initialScrollBehavior,
    replyTo,
    showSearch,
    isDragging,
    dragOversize,
    threadMessageId,
    showChannelSettings,
    showChannelDetails,
    highlightAnchor,
    pinButtonRef,
    virtualListRef,
    handleLoadMore,
    handleJumpToPresent,
    handleLoadAfter,
    handleSend,
    handleTyping,
    handleTogglePins,
    handleReply,
    handleUnpin,
    handlePin,
    confirmPinAction,
    handleJumpToMessage,
    canKick,
    handleKick,
    kickTarget,
    closeKick,
    confirmKick,
    handleBan,
    banTarget,
    closeBan,
    confirmBan,
    handleThread,
    handleAtBottom,
    handleScrollRangeChange,
    handleMarkAsRead,
    onDragOver,
    onDragLeave,
    onDrop,
    typingUsers,
    pinnedCount,
    canSendMessages,
    canPin,
    canDeleteMessages,
    canBan,
    canManageChannel,
    channelData,
    dispatch,
    restoreInProgress,
    unreadSeparatorId,
    unreadCount,
    unreadSince,
    handleInitialScrollSettled,
    handleMessageVisible,
    handleRetryOpening,
  };
}

/**
 * VirtualMessageList
 *
 * Uses virtua's `Virtualizer` following the official Chat story pattern:
 *   - `overflowAnchor: none` prevents browser scroll anchoring from conflicting
 *   - `shift` is enabled per-prepend (not always-on) for scroll stability
 *   - `shouldStickToBottom` tracks whether to auto-scroll on true tail appends
 *
 * Reference: https://github.com/inokawa/virtua/blob/main/stories/react/advanced/Chat.stories.tsx
 */

import type { Message } from "@/lib/types";
import { cn } from "@/lib/utils";
import { debugChatScroll } from "@/lib/chat-scroll-debug";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Virtualizer, type VirtualizerHandle } from "virtua";
import { VIRTUALIZER_BUFFER_PX } from "./message-list-buffer";
import { clog } from "@/lib/console-logger";
import MessageItem from "./MessageItem";
import { Skeleton } from "@/components/ui/skeleton";
import { useAnimateEnter } from "@/components/ui/tree";
import {
  DayDivider,
  DIVIDER_ROW,
  DividerLabel,
  NewMessageSeparator,
} from "./NewMessageSeparator";
import { useHeldPage } from "./held-page";
import { HoldPlace } from "./hold-place";
import {
  BOTTOM_LOCK_THRESHOLD_PX,
  ListHold,
  boxOf,
  findRow,
  type Jump,
  type Place,
} from "./list-hold";
import { setMessageListScrolling } from "./message-list-scroll";
import { estimateListItemSize } from "./message-row-height";
import { CallRecordRow } from "./CallRecordRow";
import { useMessageTimeFormat } from "./message-time";
import {
  buildMessageRows,
  remAboveMessage,
  type MessageRow,
} from "./message-rows";
import { isStickyDayVisible } from "./sticky-day";

const log = clog("VirtualMessageList");

type ScrollBehavior = "auto" | "smooth";

interface JumpOptions {
  align: "start" | "center" | "end";
  behavior?: ScrollBehavior;
  preserveAnimation?: boolean;
  highlight?: boolean;
  highlightMessageId: string;
  onSettled?: () => void;
  offset?: number;
  /** The target is a saved place that had to be fetched. */
  saved?: boolean;
  /** How far below that message's top the reader had the list's top edge. */
  savedOffset?: number;
  firstUnread?: boolean;
}

const HISTORY_FETCH_PX = 800;
// The list is at rest this long after its last scroll event.
const REST_MS = 150;
/** A tail append keeps its list-enter class this long, then never again. */
const ENTERING_MS = 600;
/** Jump highlight: hold the tint, then let it fade (the row transitions it). */
const HIGHLIGHT_HOLD_MS = 1200;
const HIGHLIGHT_FADE_MS = 300;
/** As much of a message that has become shorter stays in view. */
const SAVED_ROW_SHOWN_PX = 24;

/** A picture or video not loaded yet, unless it only fills its box (avatars). */
function canStillGrow(media: HTMLImageElement | HTMLVideoElement) {
  const loaded = "readyState" in media ? media.readyState > 0 : media.complete;
  return !loaded && getComputedStyle(media).position !== "absolute";
}

// ── Public ref API ─────────────────────────────────────────────────────────

export interface VirtualMessageListHandle {
  /** Verify the measured end and report it again if a move is still settling. */
  atReadEnd(): boolean;
  isFollowingEnd(): boolean;
  firstVisible?(): Place | undefined;
  scrollToBottom(behavior?: ScrollBehavior): void;
  scrollToMessageId(
    messageId: string,
    align?: "start" | "center" | "end",
    behavior?: ScrollBehavior,
    highlight?: boolean,
  ): void;
}

// ── Props ──────────────────────────────────────────────────────────────────

export type BottomChangeSource = "opened" | "scroll" | "last-page" | "settled";

interface Props {
  messages: Message[];
  currentUserId?: string;
  canPin: boolean;
  canDeleteMessages?: boolean;
  hasMore: boolean;
  loading: boolean;
  isDetached?: boolean;
  refreshPlace?: { row?: Place; end?: boolean };
  /** A row lies over the bottom edge, "Jump to present" above it: end later. */
  endSpace?: boolean;
  initialScrollMessageId?: string | null;
  initialScrollAlign?: "start" | "center" | "end";
  /** The rows are here, what to open them at is not: put the list nowhere. */
  awaitingTarget?: boolean;
  initialScrollBehavior?: ScrollBehavior;
  highlightInitialScroll?: boolean;
  restoreInProgress?: boolean;
  /** The opening target is the reader's saved place, not a jump or unread. */
  restoresSavedPlace?: boolean;
  savedOffset?: number;
  onInitialScrollSettled?: () => void;
  welcomeContent?: ReactNode;
  onLoadMore: () => Promise<void> | void;
  onLoadAfter?: () => Promise<void> | void;
  onReply: (message: Message) => void;
  onPin: (message: Message) => void;
  onUnpin: (message: Message, skipConfirm?: boolean) => void;
  onJump: (messageId: string) => void;
  onKick?: (userId: string, username: string) => void;
  onBan?: (userId: string, username: string) => void;
  onThread?: (messageId: string) => void;
  onAtBottom?: (isAtBottom: boolean, source: BottomChangeSource) => void;
  /**
   * The top message of a list at rest, how far the edge is below its top (or
   * above: less than 0), and whether the reader moved the list since it opened.
   */
  onScrollRangeChange?: (
    messageId: string,
    offset: number,
    byReader: boolean,
  ) => void;
  onMessageVisible?: (messageId: string) => void;
  unreadSeparatorId?: string | null;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function buildIndexMap(messages: Message[]): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < messages.length; i++) {
    map.set(messages[i].id, i);
  }
  return map;
}

// ── Sub-components ─────────────────────────────────────────────────────────

function MessageSkeleton({ compact = false }: { compact?: boolean }) {
  // Static placeholders on the row metrics (avatar 40, 20px author line,
  // 22px body lines): nothing pulses while history loads.
  return (
    <div
      className={cn("flex gap-3 pr-6 pl-4", compact ? "py-0.5" : "mt-4 py-0.5")}
    >
      {compact ? (
        <div className="w-10 shrink-0" />
      ) : (
        <Skeleton className="size-10 shrink-0 rounded-avatar" />
      )}
      <div className="flex flex-1 flex-col justify-center gap-2">
        {!compact && (
          <div className="flex h-5 items-center gap-2">
            <Skeleton className="h-3 w-24 rounded-xs" />
            <Skeleton className="h-2.5 w-10 rounded-xs" />
          </div>
        )}
        <div className="flex h-5.5 items-center">
          <Skeleton
            className="h-3 rounded-xs"
            style={{ width: `${compact ? 45 : 65}%` }}
          />
        </div>
      </div>
    </div>
  );
}

function SkeletonGroup() {
  return (
    <>
      <MessageSkeleton compact={false} />
      <MessageSkeleton compact />
      <MessageSkeleton compact />
    </>
  );
}

interface HeaderProps {
  hasMore: boolean;
  loading: boolean;
  hasMessages: boolean;
  welcomeContent?: ReactNode;
}

const ListHeader = memo(
  ({ hasMore, loading, hasMessages, welcomeContent }: HeaderProps) => {
    if (!hasMore && !loading) {
      return <div>{welcomeContent}</div>;
    }
    if (loading && !hasMessages) {
      return (
        <div className="pb-2">
          <SkeletonGroup />
          <SkeletonGroup />
          <SkeletonGroup />
        </div>
      );
    }
    return null;
  },
);
ListHeader.displayName = "ListHeader";

interface VirtualMessageRowProps {
  message: Message;
  showHeader: boolean;
  showSeparator: boolean;
  /** Day divider label above this row ("Today", "Thursday, October 22"). */
  dayLabel?: string;
  /** A fresh tail append: enters with list-enter once. */
  entering?: boolean;
  currentUserId?: string;
  canPin: boolean;
  canDeleteMessages: boolean;
  onReply: (message: Message) => void;
  onPin: (message: Message) => void;
  onUnpin: (message: Message, skipConfirm?: boolean) => void;
  onJump: (messageId: string) => void;
  onKick?: (userId: string, username: string) => void;
  onBan?: (userId: string, username: string) => void;
  onThread?: (messageId: string) => void;
  onMediaPlay: (messageId: string) => void;
  onMediaStop: (messageId: string) => void;
  onMessageVisible?: (messageId: string) => void;
}

const VirtualMessageRow = memo(function VirtualMessageRow({
  message,
  showHeader,
  showSeparator,
  dayLabel,
  entering = false,
  currentUserId,
  canPin,
  canDeleteMessages,
  onReply,
  onPin,
  onUnpin,
  onJump,
  onKick,
  onBan,
  onThread,
  onMediaPlay,
  onMediaStop,
  onMessageVisible,
}: VirtualMessageRowProps) {
  const handleMediaPlay = useCallback(
    () => onMediaPlay(message.id),
    [message.id, onMediaPlay],
  );
  const handleMediaStop = useCallback(
    () => onMediaStop(message.id),
    [message.id, onMediaStop],
  );
  const handleVisible = useCallback(
    () => onMessageVisible?.(message.id),
    [message.id, onMessageVisible],
  );

  // No min-height: the estimate only seeds the virtualizer's itemSize, so a
  // row is exactly as tall as what it renders (no gap under short embeds).
  return (
    <div
      data-row-id={message.id}
      style={{ contain: "layout" }}
      className={entering ? "rm-list-enter" : undefined}
    >
      {dayLabel && <DayDivider label={dayLabel} iso={message.created_at} />}
      {showSeparator && <NewMessageSeparator />}
      {message.type === "call" && message.call ? (
        <CallRecordRow
          message={message}
          call={message.call}
          currentUserId={currentUserId}
        />
      ) : (
        <MessageItem
          id={`message-${message.id}`}
          message={message}
          showHeader={showHeader}
          currentUserId={currentUserId}
          canPin={canPin}
          canDeleteMessages={canDeleteMessages}
          onReply={onReply}
          onPin={onPin}
          onUnpin={onUnpin}
          onJump={onJump}
          onKick={onKick}
          onBan={onBan}
          onThread={onThread}
          onMediaPlay={handleMediaPlay}
          onMediaStop={handleMediaStop}
          onVisible={onMessageVisible ? handleVisible : undefined}
        />
      )}
    </div>
  );
});

VirtualMessageRow.displayName = "VirtualMessageRow";

// ── Main component ─────────────────────────────────────────────────────────

const VirtualMessageList = memo(
  forwardRef<VirtualMessageListHandle, Props>(
    (
      {
        messages,
        currentUserId,
        canPin,
        canDeleteMessages = false,
        hasMore,
        loading,
        isDetached = false,
        refreshPlace,
        endSpace = false,
        initialScrollMessageId = null,
        initialScrollAlign = "center",
        awaitingTarget = false,
        initialScrollBehavior = "auto",
        highlightInitialScroll = false,
        restoreInProgress = false,
        restoresSavedPlace = false,
        savedOffset,
        onInitialScrollSettled,
        welcomeContent,
        onLoadMore,
        onLoadAfter,
        onReply,
        onPin,
        onUnpin,
        onJump,
        onKick,
        onBan,
        onThread,
        onAtBottom,
        onScrollRangeChange,
        onMessageVisible,
        unreadSeparatorId,
      },
      ref,
    ) => {
      const allMessages = useMemo(
        () => (Array.isArray(messages) ? messages : []),
        [messages],
      );
      const virtualizerRef = useRef<VirtualizerHandle>(null);
      const scrollContainerRef = useRef<HTMLDivElement>(null);
      const touchingRef = useRef(false);
      // True while the reader is at the end. `hold` keeps them there, and only
      // a move of their own makes it false.
      const shouldStickToBottom = useRef(!awaitingTarget);
      const [hold] = useState(
        () => new ListHold<JumpOptions>(shouldStickToBottom, touchingRef),
      );
      // Key to force remount on context changes
      const [mountKey, setMountKey] = useState(0);
      // Another message context than the last render's: the list remounts.
      const prevDetachedRef = useRef(isDetached);
      const prevInitialScrollIdRef = useRef(initialScrollMessageId);
      const previousDetached = prevDetachedRef.current;
      const previousInitialScrollMessageId = prevInitialScrollIdRef.current;
      const scrollIdChanged =
        initialScrollMessageId !== previousInitialScrollMessageId;
      // Reconnecting replaces the rows under the same reader, not a new jump.
      const lastRefresh = useRef(refreshPlace);
      const refreshing = refreshPlace && lastRefresh.current !== refreshPlace;
      const enteredDetached = isDetached && !previousDetached && !refreshing;
      const leftViaJumpToPresent =
        !isDetached && previousDetached && scrollIdChanged;
      const hasNonBottomScrollTarget =
        scrollIdChanged &&
        initialScrollMessageId !== null &&
        initialScrollMessageId !== "" &&
        initialScrollMessageId !== "BOTTOM";
      const newContext =
        enteredDetached || leftViaJumpToPresent || hasNonBottomScrollTarget;

      // Everything below is about the rows shown: all of them, but for an older
      // page that landed while a jump runs.
      const {
        page: heldPage,
        shown: safeMessages,
        holding,
      } = useHeldPage({
        messages: allMessages,
        replaced: newContext,
        hold,
        touchingRef,
        scrollerRef: scrollContainerRef,
        hasRows: allMessages.length > 0,
        mountKey,
      });
      // The last page may be held: the intro waits for its rows.
      const moreAbove = hasMore || holding;
      const showLeadingDivider = !moreAbove;
      const messageRows = useMemo(
        () =>
          buildMessageRows(safeMessages, unreadSeparatorId, showLeadingDivider),
        [safeMessages, unreadSeparatorId, showLeadingDivider],
      );
      const { dayLabel: formatDayLabel } = useMessageTimeFormat();
      // List-enter for tail appends only, never on first paint or history.
      const animateEnter = useAnimateEnter();
      const [stickyDay, setStickyDay] = useState<{
        key: string;
        iso: string;
        visible: boolean;
      } | null>(null);
      // Seed for rows virtua hasn't measured; computed once per mount so the
      // virtualizer's estimate doesn't change under it.
      const [itemSize] = useState(() => estimateListItemSize(messageRows));
      const [startMargin, setStartMargin] = useState(0);
      const headerRef = useRef<HTMLDivElement>(null);
      const showLeadingHeader = !moreAbove && !loading;
      /** First row while there was still older history, until the header shows. */
      const historyFirstIdRef = useRef<string | null>(null);

      useLayoutEffect(() => {
        const el = headerRef.current;
        if (!el) {
          setStartMargin(0);
          return;
        }
        const update = () => setStartMargin(el.offsetHeight);
        update();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
      }, [showLeadingHeader, welcomeContent, mountKey]);
      const messageIndexMap = useMemo(
        () => buildIndexMap(safeMessages),
        [safeMessages],
      );

      if (import.meta.env.DEV && !Array.isArray(messages)) {
        log.warn("Expected messages array", {
          receivedType: typeof messages,
          value: messages,
        });
      }

      /** Rows were rendered with `shift` since virtua last ended a scroll. */
      const shiftedRef = useRef(false);
      /** The message of the topmost row in view. */
      const lastReportedStartIdRef = useRef<string | null>(null);
      const isUserScrollingRef = useRef(false);
      const pendingStartReachedRef = useRef(false);
      const pendingEndReachedRef = useRef(false);
      const waitForEndRef = useRef(false);
      const restTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
      const handleRestRef = useRef<() => void>(() => {});

      const indexMapRef = useRef<Map<string, number>>(messageIndexMap);
      indexMapRef.current = messageIndexMap;
      const messageRowsRef = useRef(messageRows);
      messageRowsRef.current = messageRows;
      const shownMessagesRef = useRef(safeMessages);
      shownMessagesRef.current = safeMessages;
      /** With the page held back too. */
      const allMessagesRef = useRef(allMessages);
      allMessagesRef.current = allMessages;

      const prevIsAtBottomRef = useRef<boolean | null>(null);
      const checkEndRef = useRef(false);
      const scrollRunIdRef = useRef(0);

      // Gate to prevent loadMore from firing during initial scroll setup.
      // Enabled after the first render cycle settles via requestAnimationFrame.
      const canLoadMoreRef = useRef(false);

      // ── Track which indices should always stick around (e.g. playing media) ──
      const [activeMediaMessageIds, setActiveMediaMessageIds] = useState<
        string[]
      >([]);
      const activeMediaCountsRef = useRef(new Map<string, number>());
      const mediaContextKey = `${isDetached ? "detached" : "attached"}:${initialScrollMessageId ?? ""}`;
      const activeMediaContextRef = useRef(mediaContextKey);
      if (activeMediaContextRef.current !== mediaContextKey) {
        activeMediaContextRef.current = mediaContextKey;
        activeMediaCountsRef.current.clear();
        setActiveMediaMessageIds([]);
      }
      const keepMounted = useMemo(
        () =>
          activeMediaMessageIds.flatMap((messageId) => {
            const index = messageIndexMap.get(messageId);
            return index === undefined ? [] : [index];
          }),
        [activeMediaMessageIds, messageIndexMap],
      );
      const handleMediaPlay = useCallback((messageId: string) => {
        activeMediaCountsRef.current.set(
          messageId,
          (activeMediaCountsRef.current.get(messageId) ?? 0) + 1,
        );
        setActiveMediaMessageIds((prev) => {
          if (!prev.includes(messageId)) return [...prev, messageId];
          return prev;
        });
      }, []);
      const handleMediaStop = useCallback((messageId: string) => {
        const nextCount = Math.max(
          0,
          (activeMediaCountsRef.current.get(messageId) ?? 0) - 1,
        );
        if (nextCount === 0) activeMediaCountsRef.current.delete(messageId);
        else activeMediaCountsRef.current.set(messageId, nextCount);
        if (nextCount > 0) return;

        setActiveMediaMessageIds((prev) =>
          prev.filter((activeMessageId) => activeMessageId !== messageId),
        );
      }, []);

      // ── Prepend tracking ─────────────────────────────────────────────────
      // Detect prepends at render time by comparing first AND last message IDs.
      // A true prepend: first message changed, last message stayed the same
      // (items were added at the start, end is unchanged).
      // A full replacement (e.g. Jump to present): both first AND last change.
      // We must NOT set shift=true for full replacements.
      const prevFirstMsgIdRef = useRef<string | null>(
        safeMessages.length > 0 ? safeMessages[0].id : null,
      );
      const prevLastMsgIdRef = useRef<string | null>(
        safeMessages.length > 0
          ? safeMessages[safeMessages.length - 1].id
          : null,
      );
      const prevMessageCountRef = useRef(safeMessages.length);
      const firstMsgId = safeMessages.length > 0 ? safeMessages[0].id : null;
      const lastMsgId =
        safeMessages.length > 0
          ? safeMessages[safeMessages.length - 1].id
          : null;
      const lastMessage =
        safeMessages.length > 0 ? safeMessages[safeMessages.length - 1] : null;
      const wasPrepend =
        prevFirstMsgIdRef.current !== null &&
        firstMsgId !== null &&
        firstMsgId !== prevFirstMsgIdRef.current &&
        lastMsgId === prevLastMsgIdRef.current; // End stayed the same = true prepend
      const didAppendToEnd =
        prevFirstMsgIdRef.current !== null &&
        firstMsgId !== null &&
        firstMsgId === prevFirstMsgIdRef.current &&
        lastMsgId !== null &&
        lastMsgId !== prevLastMsgIdRef.current &&
        safeMessages.length > prevMessageCountRef.current;
      const didAppendOwnMessage =
        didAppendToEnd &&
        lastMessage?.author_id !== undefined &&
        lastMessage.author_id === currentUserId;

      // virtua keeps row sizes by index. When rows go from above what the reader
      // sees, dropping sizes from the start leaves every row in view its own.
      const prevIndexRef = useRef(messageIndexMap);
      const previousIndex = prevIndexRef.current;
      let removedAbove = false;
      if (
        messageIndexMap.size < previousIndex.size &&
        [...messageIndexMap.keys()].every((id) => previousIndex.has(id))
      ) {
        const handle = virtualizerRef.current;
        const gone = [...previousIndex].find(
          ([id]) => !messageIndexMap.has(id),
        )?.[1];
        removedAbove =
          gone !== undefined &&
          typeof handle?.findItemIndex === "function" &&
          gone < handle.findItemIndex(handle.scrollOffset);
      }
      if (wasPrepend || removedAbove) shiftedRef.current = true;

      // The tail message that just arrived (not a prepend, not the echo
      // replacing an optimistic row): it gets list-enter for one mount.
      const [enteringId, setEnteringId] = useState<string | null>(null);
      if (didAppendToEnd && lastMsgId !== null && lastMsgId !== enteringId) {
        setEnteringId(lastMsgId);
      }
      useEffect(() => {
        if (!enteringId) return;
        const timer = setTimeout(() => setEnteringId(null), ENTERING_MS);
        return () => clearTimeout(timer);
      }, [enteringId]);

      /** Set by HoldPlace in a commit where it holds the reader itself. */
      const heldPlaceRef = useRef(false);

      useLayoutEffect(() => {
        // History ran out under rows already on screen: the intro appears above
        // them, and with scroll anchoring off nothing else holds them still.
        const heldId = historyFirstIdRef.current;
        const header = headerRef.current;
        const scroller = scrollContainerRef.current;
        // Not while a jump loads at the start of history: that hides the intro
        // and brings the same one back.
        if (moreAbove) historyFirstIdRef.current = firstMsgId;
        else if (showLeadingHeader) historyFirstIdRef.current = null;
        // Rows removed in the same commit: HoldPlace has counted the intro.
        if (
          !heldPlaceRef.current &&
          heldId &&
          header &&
          scroller &&
          safeMessages.some((message) => message.id === heldId)
        ) {
          // virtua keeps no spare rows below while it counts the list as moving
          // up, so the move must not reach it a frame late: `moveTo` tells it.
          hold.moveTo(scroller.scrollTop + header.offsetHeight);
        }
        heldPlaceRef.current = false;
        prevFirstMsgIdRef.current = firstMsgId;
        prevLastMsgIdRef.current = lastMsgId;
        prevMessageCountRef.current = safeMessages.length;
        prevIndexRef.current = messageIndexMap;
        heldPage.shows(messageIndexMap, virtualizerRef.current);
      });

      // Track whether initial scroll has been done
      const initialScrollDoneRef = useRef(false);

      // The list the reader has been shown; none while there are no rows, which
      // leave a new scroller at the top.
      const listChannelId = safeMessages[0]?.channel_id;
      const shownListRef = useRef(listChannelId);
      const openedAnotherList =
        listChannelId !== undefined && listChannelId !== shownListRef.current;
      shownListRef.current = listChannelId;
      const shouldRemount = newContext || openedAnotherList;

      const awaitedRef = useRef(awaitingTarget);
      const awaitingChanged = awaitingTarget !== awaitedRef.current;
      awaitedRef.current = awaitingTarget;

      // Apply restore-context changes before commit so the list never renders
      // with media pins or scroll state from the previous message context.
      if (shouldRemount) {
        scrollRunIdRef.current += 1;
        lastReportedStartIdRef.current = null;
        isUserScrollingRef.current = false;
        pendingStartReachedRef.current = false;
        pendingEndReachedRef.current = false;
        waitForEndRef.current = false;
        setMessageListScrolling(false);
        // The list that is remounted has been given no `shift`.
        shiftedRef.current = false;
        setMountKey((k) => k + 1);
        initialScrollDoneRef.current = false;
        prevIsAtBottomRef.current = null;
        checkEndRef.current = false;
        canLoadMoreRef.current = false;
        hold.reset();
      }
      // Where a list opens, once that is known. Anything else that decides it
      // belongs here.
      if (shouldRemount || awaitingChanged) {
        shouldStickToBottom.current =
          !awaitingTarget &&
          (!initialScrollMessageId || initialScrollMessageId === "BOTTOM");
      }

      prevDetachedRef.current = isDetached;
      prevInitialScrollIdRef.current = initialScrollMessageId;

      const hasRows = safeMessages.length > 0;
      useLayoutEffect(() => {
        const scroller = scrollContainerRef.current;
        if (!hasRows || !scroller) return;
        // The virtualizer is the last element in the scroller.
        return hold.attach(scroller, scroller.lastElementChild);
      }, [hold, hasRows, mountKey]);
      // A page can arrive while the list is still opening. Report to the
      // current chat view without restarting the scroll on each render.
      const callbacks = useRef({ onAtBottom, onInitialScrollSettled });
      useLayoutEffect(() => {
        callbacks.current = { onAtBottom, onInitialScrollSettled };
      });
      const finishInitialRestore = useCallback(() => {
        if (
          prevIsAtBottomRef.current !== null ||
          awaitedRef.current ||
          !scrollContainerRef.current
        )
          return;
        const atBottom = hold.atTheEnd();
        prevIsAtBottomRef.current = atBottom;
        callbacks.current.onAtBottom?.(atBottom, "opened");
        callbacks.current.onInitialScrollSettled?.();
      }, [hold]);
      const reportBottom = useCallback(
        (atBottom: boolean, source: "scroll" | "last-page" | "settled") => {
          const previous = prevIsAtBottomRef.current;
          if (previous === null) return false;
          // An empty last page can confirm the same end that was unread
          // while detached. Recheck it without treating it as a scroll.
          if (atBottom === previous) {
            if (atBottom && source !== "scroll")
              callbacks.current.onAtBottom?.(true, "settled");
            return false;
          }
          prevIsAtBottomRef.current = atBottom;
          callbacks.current.onAtBottom?.(atBottom, source);
          return true;
        },
        [],
      );

      // Following the end is a preference, not a measurement. If a read
      // arrived during a jump or before virtua caught up, a move to the
      // actual end can leave the reported bottom flag unchanged.
      const checkEnd = useCallback(() => {
        if (
          !checkEndRef.current ||
          !prevIsAtBottomRef.current ||
          !scrollContainerRef.current ||
          hold.jump ||
          !hold.atTheEnd()
        )
          return;
        checkEndRef.current = false;
        callbacks.current.onAtBottom?.(true, "settled");
      }, [hold]);

      useEffect(() => {
        const activeMediaCounts = activeMediaCountsRef.current;
        return () => {
          scrollRunIdRef.current += 1;
          activeMediaCounts.clear();
          setMessageListScrolling(false);
        };
      }, []);

      // ── Highlight helper ───────────────────────────────────────────────────

      const fades = useMemo(() => new WeakMap<HTMLElement, number>(), []);
      const highlightMessage = useCallback(
        (jump: Jump<JumpOptions>, retry: boolean) => {
          const run = scrollRunIdRef.current;
          const place = hold.place;
          let attempts = 0;
          const tryHighlight = () => {
            // Input can cancel the last seek after the jump itself has ended.
            if (
              scrollRunIdRef.current !== run ||
              (place?.jumped && hold.place !== place)
            )
              return;
            const el = document.getElementById(`message-${jump.id}`);
            if (el) {
              // Re-aiming uses the same options. Tint only once per jump.
              jump.options.highlight = false;
              // The row owns the look: `data-highlight=on` tints at once,
              // `off` lets the tint fade, then the attribute goes.
              el.dataset.highlight = "on";
              // A second jump to this row gets a full hold of its own.
              window.clearTimeout(fades.get(el));
              const fade = window.setTimeout(() => {
                el.dataset.highlight = "off";
                setTimeout(() => {
                  if (el.dataset.highlight === "off") {
                    delete el.dataset.highlight;
                  }
                }, HIGHLIGHT_FADE_MS);
              }, HIGHLIGHT_HOLD_MS);
              fades.set(el, fade);
            } else if (retry && attempts < 15) {
              attempts++;
              setTimeout(tryHighlight, 100);
            }
          };
          tryHighlight();
        },
        [fades, hold],
      );

      const scrollToBottomIndex = useCallback(
        (smooth = false) => {
          hold.openingUnread = false;
          hold.forget();
          virtualizerRef.current?.scrollToIndex(
            Math.max(0, safeMessages.length - 1),
            {
              align: "end",
              smooth,
            },
          );
        },
        [hold, safeMessages.length],
      );

      /**
       * Until a scroll ends, virtua stays in the mode `shift` put it in, where
       * correcting a measured row cancels the smooth scroll it is still waiting
       * to start. A scroll to where the list already is ends that mode. Nothing
       * happens if no rows have shifted since the last scroll ended.
       */
      const endShift = useCallback(() => {
        const scroller = scrollContainerRef.current;
        if (!shiftedRef.current || !scroller) return;
        shiftedRef.current = false;
        virtualizerRef.current?.scrollTo?.(scroller.scrollTop);
      }, []);

      /** A jump's smooth scroll, waiting for virtua to end the scroll before. */
      const onRestRef = useRef<(() => void) | null>(null);

      /** Where a saved place opens: what its row draws above it can differ. */
      const offsetOfSaved = useCallback((id: string, saved: number) => {
        const row = messageRowsRef.current[indexMapRef.current.get(id) ?? -1];
        const scroller = scrollContainerRef.current;
        const shown = scroller && findRow(scroller, id);
        const media = shown?.querySelectorAll<
          HTMLImageElement | HTMLVideoElement
        >("img, video");
        if (shown && ![...(media ?? [])].some(canStillGrow)) {
          const { height } = boxOf(shown);
          if (saved >= height) saved = Math.max(0, height - SAVED_ROW_SHOWN_PX);
        }
        const rem = getComputedStyle(document.documentElement).fontSize;
        const above = row ? remAboveMessage(row) : 0;
        // 1 px into the row at least, as without an offset.
        return Math.max(1, above * (Number.parseFloat(rem) || 16) + saved);
      }, []);

      const scrollToVirtualIndex = useCallback(
        (targetIndex: number, options: JumpOptions) => {
          // A jump can replace the initial target before its last attempt.
          // Whichever jump finishes is the one that reports the opening.
          if (
            prevIsAtBottomRef.current === null &&
            !awaitedRef.current &&
            !options.onSettled
          ) {
            const opened = scrollContainerRef.current;
            options = {
              ...options,
              onSettled: () => {
                if (scrollContainerRef.current !== opened) return;
                initialScrollDoneRef.current = true;
                finishInitialRestore();
              },
            };
          }
          if (
            options.behavior !== "auto" &&
            window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
          ) {
            options = {
              ...options,
              behavior: "auto",
              preserveAnimation: false,
            };
          }
          const {
            align,
            behavior = "smooth",
            preserveAnimation = false,
            highlightMessageId,
            onSettled,
            saved,
            savedOffset,
          } = options;
          const runId = ++scrollRunIdRef.current;
          hold.openingUnread = !!options.firstUnread;
          hold.startJump(
            highlightMessageId,
            options,
            behavior === "smooth",
            saved,
          );
          heldPage.jumpStarted();
          const totalAttempts = preserveAnimation
            ? 3
            : behavior === "smooth"
              ? 6
              : 3;

          let waited = false;

          const runAttempt = (attempt: number) => {
            if (scrollRunIdRef.current !== runId) return;
            const shouldScrollNow =
              !preserveAnimation || attempt === totalAttempts;
            const useSmooth =
              behavior === "smooth" && attempt === totalAttempts;
            // Until virtua ends the scroll a removal or a prepend made, a smooth
            // scroll can be cancelled or pushed off its target. It is asked for
            // at that end, or after 200 ms where none comes.
            if (useSmooth && shiftedRef.current && !waited) {
              waited = true;
              const go = () => {
                if (onRestRef.current !== go) return;
                onRestRef.current = null;
                runAttempt(attempt);
              };
              onRestRef.current = go;
              setTimeout(go, 200);
              return;
            }
            if (shouldScrollNow) {
              if (useSmooth) endShift();
              // The target's row as it is now: older rows can load meanwhile.
              const index =
                indexMapRef.current.get(highlightMessageId) ?? targetIndex;
              if (savedOffset !== undefined) {
                options.offset = offsetOfSaved(highlightMessageId, savedOffset);
              }
              virtualizerRef.current?.scrollToIndex(index, {
                align,
                smooth: useSmooth,
                offset: options.offset,
              });
            }
            debugChatScroll("programmatic scroll attempt", {
              targetIndex,
              align,
              behavior,
              preserveAnimation,
              attempt,
              totalAttempts,
              scrolled: shouldScrollNow,
              smooth: useSmooth,
              scrollTop: scrollContainerRef.current?.scrollTop ?? null,
              scrollHeight: scrollContainerRef.current?.scrollHeight ?? null,
            });
            if (attempt >= totalAttempts) {
              hold.aimed();
              // With no distance to travel the tint is the only feedback.
              // The hold and read check still wait for the scroll to settle.
              const jump = hold.jump;
              if (jump?.options.highlight && hold.atAim(jump)) {
                highlightMessage(jump, false);
              }
              if (onSettled) {
                requestAnimationFrame(() => {
                  if (scrollRunIdRef.current !== runId) return;
                  requestAnimationFrame(() => {
                    if (scrollRunIdRef.current !== runId) return;
                    onSettled();
                  });
                });
              }
              return;
            }
            requestAnimationFrame(() => {
              if (scrollRunIdRef.current !== runId) return;
              requestAnimationFrame(() => {
                runAttempt(attempt + 1);
              });
            });
          };

          runAttempt(1);
        },
        [
          endShift,
          finishInitialRestore,
          heldPage,
          highlightMessage,
          hold,
          offsetOfSaved,
        ],
      );

      /** After rows were removed, send a running jump to its target again. */
      const reaimJump = useCallback(
        (jump: Jump<JumpOptions>) => {
          const index = indexMapRef.current.get(jump.id);
          if (index !== undefined) scrollToVirtualIndex(index, jump.options);
        },
        [scrollToVirtualIndex],
      );
      useLayoutEffect(() => {
        hold.offset = () => virtualizerRef.current?.scrollOffset;
        hold.aimOf = ({ align, offset = 0 }) => ({ align, offset });
        hold.onJumpEnded = (arrived) => {
          if (arrived?.options.highlight) highlightMessage(arrived, true);
          heldPage.jumpEnded();
          if (checkEndRef.current) queueMicrotask(checkEnd);
        };
        // The rest that lets the rows go is not also one that asks for more.
        heldPage.onRelease = () => {
          pendingStartReachedRef.current = false;
        };
        hold.onJumpStopped = (jump) => {
          const runId = ++scrollRunIdRef.current;
          const virtualizer = virtualizerRef.current;
          // virtua may still be measuring its way to the target: call it off.
          if (!jump.glided) {
            // Where the list stands, which virtua may not have heard of yet.
            const top = scrollContainerRef.current?.scrollTop ?? 0;
            hold.callOff(jump.smooth, top);
            if (!jump.smooth) virtualizer?.scrollTo?.(top);
          }
          // Finish outside the commit, unless another scroll took over.
          queueMicrotask(() => {
            if (scrollRunIdRef.current === runId) jump.options.onSettled?.();
          });
        };
        // Only the scroll, for a smooth one that never started or ended short:
        // `onSettled` already ran. The highlight waits for the final arrival.
        hold.onAskAgain = ({ id, options }) => {
          const index = indexMapRef.current.get(id);
          if (index === undefined) return;
          endShift();
          virtualizerRef.current?.scrollToIndex(index, {
            align: options.align,
            smooth: true,
            offset: options.offset,
          });
        };
      }, [checkEnd, endShift, heldPage, highlightMessage, hold]);

      // ── Stick-to-bottom: auto-scroll when items change ─────────────────────
      // ListHeader is Virtualizer child index 0, so the last message is at
      // index `messages.length` (not messages.length - 1).
      useEffect(() => {
        if (!virtualizerRef.current || awaitingTarget) return;
        const shouldRestoreInitialBottom =
          !canLoadMoreRef.current &&
          shouldStickToBottom.current &&
          !isDetached &&
          (!initialScrollMessageId || initialScrollMessageId === "BOTTOM");

        if (shouldRestoreInitialBottom) {
          debugChatScroll("stick to bottom", {
            messageCount: messages.length,
            safeMessageCount: safeMessages.length,
            scrollHeight: scrollContainerRef.current?.scrollHeight ?? null,
            scrollTop: scrollContainerRef.current?.scrollTop ?? null,
          });
          const opened = scrollContainerRef.current;
          scrollToBottomIndex();
          // Re-run bottom alignment while ResizeObserver settles dynamic rows.
          // A list that has been replaced since is not this opening's.
          requestAnimationFrame(() => {
            if (scrollContainerRef.current !== opened) return;
            scrollToBottomIndex();
            requestAnimationFrame(() => {
              if (scrollContainerRef.current !== opened) return;
              scrollToBottomIndex();
              if (!canLoadMoreRef.current) {
                canLoadMoreRef.current = true;
              }
              debugChatScroll("initial restore settled at bottom", {
                messageCount: messages.length,
                safeMessageCount: safeMessages.length,
                scrollHeight: scrollContainerRef.current?.scrollHeight ?? null,
                scrollTop: scrollContainerRef.current?.scrollTop ?? null,
              });
              finishInitialRestore();
            });
          });
        } else if (!canLoadMoreRef.current) {
          const opened = scrollContainerRef.current;
          requestAnimationFrame(() => {
            if (scrollContainerRef.current !== opened) return;
            canLoadMoreRef.current = true;
            // A target has its own completion after the scroll attempts.
            if (
              !initialScrollMessageId ||
              !indexMapRef.current.has(initialScrollMessageId)
            ) {
              finishInitialRestore();
            }
          });
        } else if (
          !isDetached &&
          didAppendToEnd &&
          (shouldStickToBottom.current || didAppendOwnMessage)
        ) {
          if (didAppendOwnMessage) {
            hold.stopJump();
            shouldStickToBottom.current = true;
          }
          debugChatScroll("stick to bottom on tail append", {
            messageCount: messages.length,
            safeMessageCount: safeMessages.length,
            didAppendOwnMessage,
            scrollHeight: scrollContainerRef.current?.scrollHeight ?? null,
            scrollTop: scrollContainerRef.current?.scrollTop ?? null,
          });
          scrollToBottomIndex();
        }
      }, [
        awaitingTarget,
        currentUserId,
        didAppendOwnMessage,
        didAppendToEnd,
        finishInitialRestore,
        hold,
        initialScrollMessageId,
        isDetached,
        messages.length,
        mountKey,
        safeMessages.length,
        scrollToBottomIndex,
      ]);

      // ── Initial scroll to specific message ID ──────────────────────────────
      useEffect(() => {
        if (awaitingTarget || initialScrollDoneRef.current) return;
        if (safeMessages.length === 0) return;

        if (!initialScrollMessageId || initialScrollMessageId === "BOTTOM") {
          // The stick-to-bottom effect above handles BOTTOM.
          // shouldStickToBottom starts as true, so first render scrolls to end.
          debugChatScroll("initial scroll target is bottom", {
            messageCount: messages.length,
            safeMessageCount: safeMessages.length,
            initialScrollMessageId,
          });
          initialScrollDoneRef.current = true;
          return;
        }

        const targetIdx = indexMapRef.current.get(initialScrollMessageId);
        if (targetIdx !== undefined) {
          debugChatScroll("initial scroll target found", {
            messageId: initialScrollMessageId,
            targetIdx,
            align: initialScrollAlign,
            messageCount: messages.length,
            safeMessageCount: safeMessages.length,
          });
          shouldStickToBottom.current = false;
          // A later jump can find the restore flag still set, but it centres.
          const toSaved = restoresSavedPlace && initialScrollAlign === "start";
          scrollToVirtualIndex(targetIdx, {
            align: initialScrollAlign as "start" | "center" | "end",
            behavior: initialScrollBehavior,
            preserveAnimation: initialScrollBehavior === "smooth",
            highlight: highlightInitialScroll,
            highlightMessageId: initialScrollMessageId,
            // 1 px into a saved place: a browser can leave the scroll a
            // fraction short of the row, and virtua then takes the row above
            // as in view and lets its late growth push the saved one down.
            offset: toSaved ? 1 : undefined,
            saved: toSaved,
            savedOffset: toSaved ? savedOffset : undefined,
            firstUnread:
              !restoresSavedPlace &&
              initialScrollAlign === "start" &&
              initialScrollMessageId === unreadSeparatorId,
          });
        }
      }, [
        awaitingTarget,
        safeMessages.length,
        messages.length,
        initialScrollMessageId,
        initialScrollAlign,
        initialScrollBehavior,
        highlightInitialScroll,
        restoresSavedPlace,
        savedOffset,
        unreadSeparatorId,
        mountKey,
        scrollToVirtualIndex,
      ]);

      // ── Imperative handle ────────────────────────────────────────────────

      const jumpToMessage = useCallback(
        (
          messageId: string,
          align: "start" | "center" | "end",
          behavior: ScrollBehavior,
          highlight: boolean,
        ) => {
          const arrayIndex = indexMapRef.current.get(messageId);
          if (arrayIndex === undefined) return;
          scrollToVirtualIndex(arrayIndex, {
            align,
            behavior,
            preserveAnimation: behavior === "smooth",
            highlight,
            highlightMessageId: messageId,
          });
        },
        [scrollToVirtualIndex],
      );

      /** A jump to a row of the held page, made once its rows are in. */
      const heldJumpRef = useRef<Parameters<typeof jumpToMessage> | null>(null);
      useEffect(() => {
        const next = heldJumpRef.current;
        if (!next || heldPage.holding) return;
        heldJumpRef.current = null;
        jumpToMessage(...next);
      });

      useImperativeHandle(
        ref,
        () => ({
          firstVisible() {
            const scroller = scrollContainerRef.current;
            if (
              scroller &&
              !hold.jump &&
              !heldJumpRef.current &&
              !awaitedRef.current
            )
              return HoldPlace.firstVisible(scroller);
          },
          isFollowingEnd() {
            // Account for a scroll whose event is still pending. A live row
            // can move the end before the list catches up without a scroll.
            hold.look();
            return shouldStickToBottom.current;
          },
          atReadEnd() {
            if (
              !scrollContainerRef.current ||
              awaitedRef.current ||
              prevIsAtBottomRef.current !== true
            )
              return false;
            checkEndRef.current =
              !!heldJumpRef.current || !!hold.jump || !hold.atTheEnd();
            return !checkEndRef.current;
          },

          scrollToBottom(behavior: ScrollBehavior = "smooth") {
            heldJumpRef.current = null;
            const opened = scrollContainerRef.current;
            hold.stopJump();
            const runId = ++scrollRunIdRef.current;
            // The jump's timer may have cleared it before its placement
            // frames ran. Finish this opening as a normal bottom restore.
            const opening =
              prevIsAtBottomRef.current === null && !awaitedRef.current;
            if (opening) initialScrollDoneRef.current = true;
            shouldStickToBottom.current = true;
            const smooth = behavior === "smooth" && !opening;
            scrollToBottomIndex(smooth);
            // Re-run once after measurement settles for dynamic-height rows.
            if (!smooth && opened) {
              // A channel with no rows removes the scroller without
              // starting a new run until its first rows arrive.
              const current = () =>
                scrollRunIdRef.current === runId &&
                scrollContainerRef.current === opened;
              requestAnimationFrame(() => {
                if (!current()) return;
                scrollToBottomIndex(false);
                if (opening) {
                  requestAnimationFrame(() => {
                    if (current()) finishInitialRestore();
                  });
                }
              });
            }
          },

          scrollToMessageId(
            messageId: string,
            align: "start" | "center" | "end" = "center",
            behavior: ScrollBehavior = "smooth",
            highlight = true,
          ) {
            heldJumpRef.current = null;
            if (
              !indexMapRef.current.has(messageId) &&
              (heldPage.holding || heldPage.passing) &&
              allMessagesRef.current.some((each) => each.id === messageId)
            ) {
              heldJumpRef.current = [messageId, align, behavior, highlight];
              heldPage.release(true);
              return;
            }
            jumpToMessage(messageId, align, behavior, highlight);
          },
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [
          finishInitialRestore,
          heldPage,
          hold,
          jumpToMessage,
          safeMessages.length,
          scrollToBottomIndex,
        ],
      );

      // ── Load-more guards ─────────────────────────────────────────────────

      const loadingRef = useRef(false);
      const handleStartReached = useCallback(async () => {
        // With a page held, a request now would ask for the one before it.
        if (!hasMore || loadingRef.current || heldPage.holding) return;
        loadingRef.current = true;
        try {
          await onLoadMore();
        } finally {
          loadingRef.current = false;
        }
      }, [hasMore, heldPage, onLoadMore]);

      const loadingAfterRef = useRef(false);
      const handleEndReached = useCallback(async () => {
        if (!onLoadAfter || loadingAfterRef.current) return;
        loadingAfterRef.current = true;
        try {
          await onLoadAfter();
        } finally {
          loadingAfterRef.current = false;
        }
      }, [onLoadAfter]);

      // A remount resets the hold. A last page or reconnect can move the end
      // without a scroll. Even an unchanged end needs a fresh report when
      // the reader got there while the refresh was blocking reads.
      useLayoutEffect(() => {
        const refreshed =
          !!refreshPlace && lastRefresh.current !== refreshPlace;
        lastRefresh.current = refreshPlace;
        if (refreshed && refreshPlace.end) hold.toEnd();
        // A shorter page can clamp the list while virtua seeks the row.
        // Once restored, a deletion may have put it at the real end.
        if (
          refreshed &&
          refreshPlace.row &&
          hold.follow &&
          !isDetached &&
          !shouldStickToBottom.current
        ) {
          const deferred = hold.deferUntilRestored(refreshPlace.row, () => {
            if (lastRefresh.current !== refreshPlace) return;
            const atEnd = hold.setFollow(true, true);
            reportBottom(!!atEnd, "settled");
          });
          if (deferred) return;
        }
        // A scroll up can still be waiting for its event when a gap opens.
        // Don't let that event prefetch the page we just declined to show.
        if (refreshed)
          waitForEndRef.current =
            hold.follow && isDetached && !refreshPlace.row;
        const atBottom = hold.setFollow(!isDetached, refreshed);
        if (atBottom === undefined) return;
        if (reportBottom(atBottom, refreshed ? "settled" : "last-page")) {
          debugChatScroll("at bottom changed", {
            atBottom,
            lastPage: !refreshed,
          });
        }
        if (refreshed && atBottom && isDetached && canLoadMoreRef.current) {
          pendingEndReachedRef.current = false;
          void handleEndReached();
        }
      }, [
        hold,
        isDetached,
        mountKey,
        reportBottom,
        refreshPlace,
        handleEndReached,
      ]);
      const setScrollingVisualState = useCallback((scrolling: boolean) => {
        isUserScrollingRef.current = scrolling;
        setMessageListScrolling(scrolling);
        scrollContainerRef.current?.classList.toggle("is-scrolling", scrolling);
      }, []);

      // ── Scroll event handler (from official Chat story) ──────────────────
      // ── Sticky day label ─────────────────────────────────────────────────
      // The day of the topmost row, pinned under the header, hidden while
      // that day's own divider is still on screen. State changes only when
      // the day (or visibility) changes, not per scroll frame.
      const rowsRef = useRef(messageRows);
      useLayoutEffect(() => {
        rowsRef.current = messageRows;
      }, [messageRows]);
      const startMarginRef = useRef(startMargin);
      useLayoutEffect(() => {
        startMarginRef.current = startMargin;
      }, [startMargin]);
      const updateStickyDay = useCallback((offset: number) => {
        const handle = virtualizerRef.current;
        if (!handle || typeof handle.findItemIndex !== "function") return;
        const rows = rowsRef.current;
        if (rows.length === 0) return;
        const index = Math.min(
          rows.length - 1,
          Math.max(0, handle.findItemIndex(offset)),
        );
        const row = rows[index];
        if (!row?.dayKey) return;
        const visible = isStickyDayVisible({
          scrollOffset: offset,
          startMargin: startMarginRef.current,
          rowTop:
            typeof handle.getItemOffset === "function"
              ? handle.getItemOffset(index)
              : 0,
          rowHasDivider: !!row.showDayDivider,
        });
        const iso = row.message.created_at;
        setStickyDay((current) =>
          current?.key === row.dayKey && current.visible === visible
            ? current
            : { key: row.dayKey as string, iso, visible },
        );
      }, []);

      const handleScroll = useCallback(
        (offset: number) => {
          if (!virtualizerRef.current) return;

          const { scrollSize, viewportSize } = virtualizerRef.current;

          if (!isUserScrollingRef.current) {
            setScrollingVisualState(true);
          }

          updateStickyDay(offset);

          heldPage.moved();
          clearTimeout(restTimerRef.current);
          restTimerRef.current = setTimeout(() => {
            // Under a finger, virtua's scroll end says when it has lifted.
            if (!touchingRef.current) handleRestRef.current();
          }, REST_MS);

          const actualDistanceFromBottom = scrollContainerRef.current
            ? scrollContainerRef.current.scrollHeight -
              scrollContainerRef.current.scrollTop -
              scrollContainerRef.current.clientHeight
            : scrollSize - offset - viewportSize;
          hold.scrolled();
          const atBottom =
            shouldStickToBottom.current ||
            actualDistanceFromBottom <= BOTTOM_LOCK_THRESHOLD_PX;

          if (reportBottom(atBottom, "scroll")) {
            debugChatScroll("at bottom changed", {
              atBottom,
              offset,
              scrollSize,
              viewportSize,
              distanceFromBottom: actualDistanceFromBottom,
            });
          }

          checkEnd();
          pendingStartReachedRef.current =
            offset < HISTORY_FETCH_PX && hasMore && canLoadMoreRef.current;
          const distanceFromBottom = scrollSize - offset - viewportSize;
          if (atBottom) waitForEndRef.current = false;
          pendingEndReachedRef.current =
            !waitForEndRef.current &&
            distanceFromBottom <= HISTORY_FETCH_PX &&
            !!onLoadAfter &&
            canLoadMoreRef.current;

          if (
            onScrollRangeChange &&
            canLoadMoreRef.current &&
            !restoreInProgress &&
            !hold.openingUnread &&
            !hold.keepingSaved
          ) {
            const topChildIndex = virtualizerRef.current.findItemIndex(offset);
            const startIndex = Math.max(0, topChildIndex);
            const startId = shownMessagesRef.current[startIndex]?.id;
            if (startId && startId !== lastReportedStartIdRef.current) {
              lastReportedStartIdRef.current = startId;
              debugChatScroll("range changed", {
                offset,
                scrollSize,
                viewportSize,
                topChildIndex,
                startIndex,
                startId,
              });
            }
          }
        },
        [
          checkEnd,
          hasMore,
          heldPage,
          hold,
          reportBottom,
          onLoadAfter,
          onScrollRangeChange,
          restoreInProgress,
          setScrollingVisualState,
          updateStickyDay,
        ],
      );

      // virtua's own scroll end also waits for a turning wheel, which at the top
      // moves nothing and so would hold history back for as long as it turns.
      // Both it and the timer end here; whichever is second does nothing.
      const handleRest = useCallback(() => {
        clearTimeout(restTimerRef.current);
        hold.rested();
        heldPage.rest();
        if (!isUserScrollingRef.current) return;
        setScrollingVisualState(false);

        if (pendingStartReachedRef.current) {
          pendingStartReachedRef.current = false;
          void handleStartReached();
        }
        if (pendingEndReachedRef.current) {
          pendingEndReachedRef.current = false;
          void handleEndReached();
        }

        if (
          onScrollRangeChange &&
          canLoadMoreRef.current &&
          !restoreInProgress &&
          // A kept row moves only to stay put: the row now on top is not one
          // the reader went to, and is not to replace their saved place.
          !hold.openingUnread &&
          !hold.keepingSaved &&
          lastReportedStartIdRef.current != null
        ) {
          const id = lastReportedStartIdRef.current;
          const scroller = scrollContainerRef.current;
          const row = scroller && findRow(scroller, id);
          const below = row
            ? scroller.getBoundingClientRect().top - boxOf(row).top
            : 0;
          onScrollRangeChange(id, Math.round(below) || 0, hold.readerMoved);
        }
      }, [
        handleEndReached,
        handleStartReached,
        heldPage,
        hold,
        onScrollRangeChange,
        restoreInProgress,
        setScrollingVisualState,
      ]);
      useLayoutEffect(() => {
        handleRestRef.current = handleRest;
      }, [handleRest]);

      // A wait started by one list never loads for the next: cancel it on a
      // remount, on another channel and on the way out.
      useLayoutEffect(
        () => () => {
          clearTimeout(restTimerRef.current);
          touchingRef.current = false;
          pendingStartReachedRef.current = false;
          pendingEndReachedRef.current = false;
          setScrollingVisualState(false);
        },
        [mountKey, listChannelId, setScrollingVisualState],
      );

      const handleTouchStart = useCallback(() => {
        touchingRef.current = true;
      }, []);
      const handleTouchEnd = useCallback(() => {
        touchingRef.current = false;
        hold.released();
        heldPage.lifted();
      }, [heldPage, hold]);

      const renderVirtualItem = useCallback(
        (row: MessageRow) => (
          <VirtualMessageRow
            key={row.message.id}
            message={row.message}
            showHeader={row.showHeader}
            showSeparator={row.showSeparator}
            dayLabel={
              row.showDayDivider
                ? formatDayLabel(row.message.created_at)
                : undefined
            }
            entering={animateEnter && row.message.id === enteringId}
            currentUserId={currentUserId}
            canPin={canPin}
            canDeleteMessages={canDeleteMessages}
            onReply={onReply}
            onPin={onPin}
            onUnpin={onUnpin}
            onJump={onJump}
            onKick={onKick}
            onBan={onBan}
            onThread={onThread}
            onMediaPlay={handleMediaPlay}
            onMediaStop={handleMediaStop}
            onMessageVisible={onMessageVisible}
          />
        ),
        [
          animateEnter,
          canDeleteMessages,
          canPin,
          currentUserId,
          enteringId,
          formatDayLabel,
          handleMediaPlay,
          handleMediaStop,
          onKick,
          onBan,
          onJump,
          onMessageVisible,
          onPin,
          onReply,
          onThread,
          onUnpin,
        ],
      );

      // ── Render ────────────────────────────────────────────────────────────

      if (safeMessages.length === 0) {
        return (
          <div className="flex-1 overflow-hidden p-4">
            <ListHeader
              hasMore={hasMore}
              loading={loading}
              hasMessages={false}
              welcomeContent={welcomeContent}
            />
          </div>
        );
      }

      const stickyLabel = stickyDay ? formatDayLabel(stickyDay.iso) : null;

      return (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            key={mountKey}
            ref={scrollContainerRef}
            data-message-scroller
            data-animate-enter={animateEnter || undefined}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
            className={cn(
              "flex-1 overscroll-contain custom-scrollbar",
              // 8px, or 88px to clear a 40px row on the bottom edge and the
              // 32px button 8px above it. As padding it also shrinks the
              // height virtua aligns a jump in.
              endSpace ? "pb-22" : "pb-2",
              "[&.is-scrolling>*]:pointer-events-none",
            )}
            style={{
              overflowY: "auto",
              height: "100%",
              // Opt out of browser's scroll anchoring — it conflicts with
              // virtua's own scroll anchoring via the shift prop.
              overflowAnchor: "none",
            }}
          >
            {showLeadingHeader && (
              <div ref={headerRef}>
                <ListHeader
                  hasMore={moreAbove}
                  loading={loading}
                  hasMessages
                  welcomeContent={welcomeContent}
                />
              </div>
            )}
            <Virtualizer
              ref={virtualizerRef}
              data={messageRows}
              startMargin={startMargin}
              scrollRef={scrollContainerRef}
              shift={wasPrepend || removedAbove}
              onScroll={handleScroll}
              onScrollEnd={() => {
                shiftedRef.current = false;
                onRestRef.current?.();
                handleRest();
              }}
              bufferSize={VIRTUALIZER_BUFFER_PX}
              itemSize={itemSize}
              keepMounted={keepMounted}
            >
              {renderVirtualItem}
            </Virtualizer>
            <HoldPlace
              refresh={refreshPlace?.row}
              rows={messageIndexMap}
              list={`${mountKey}:${listChannelId}`}
              scrollerRef={scrollContainerRef}
              virtualizerRef={virtualizerRef}
              startMargin={startMargin}
              hold={hold}
              onReaim={reaimJump}
              readyRef={canLoadMoreRef}
              heldRef={heldPlaceRef}
            />
          </div>
          {stickyLabel && (
            <div
              aria-hidden
              data-visible={stickyDay?.visible ? "true" : "false"}
              className={cn(
                DIVIDER_ROW,
                "pointer-events-none absolute inset-x-0 top-0 z-10 h-7 border-b border-line bg-ply-0",
                // Opacity-only crossfade with the inline divider; never layout.
                "transition-opacity duration-100 ease-out motion-reduce:transition-none",
                stickyDay?.visible ? "opacity-100" : "opacity-0",
              )}
            >
              <DividerLabel>{stickyLabel}</DividerLabel>
            </div>
          )}
        </div>
      );
    },
  ),
);

VirtualMessageList.displayName = "VirtualMessageList";

export default VirtualMessageList;

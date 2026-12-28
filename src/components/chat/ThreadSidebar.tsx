import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Num } from "@/components/ui/num";
import { describeApiError } from "@/lib/api-errors";
import { SidePanel, type SidePanelMode } from "@/components/ui/side-panel";
import { apiGet, apiPost } from "@/lib/api-client";
import { changeMessage, changeMessages } from "@/lib/chat-reducer";
import {
  subscribeToThreadChanges,
  type ThreadChange,
} from "@/stores/thread-changes";
import type { Message } from "@/lib/types";
import { useCallback, useEffect, useRef, useState } from "react";
import MessageItem from "./MessageItem";

interface Props {
  channelId: string;
  rootMessageId: string;
  currentUserId?: string;
  canPin: boolean;
  canDeleteMessages?: boolean;
  onReply: (message: Message) => void;
  onPin: (message: Message) => void;
  onUnpin: (messageId: string, skipConfirm?: boolean) => void;
  onJump: (messageId: string) => void;
  onKick?: (userId: string, username: string) => void;
  onBan?: (userId: string, username: string) => void;
  onClose: () => void;
  /** False while the panel animates out (the host keeps it mounted). */
  open?: boolean;
  /** Force one panel form (fixtures, tests). */
  forceMode?: SidePanelMode;
}

interface Thread {
  root: Message | null;
  replies: Message[];
}

function applyChange(thread: Thread, change: ThreadChange): Thread {
  const { root, replies } = thread;
  switch (change.type) {
    case "APPEND_MESSAGE": {
      const { message } = change;
      // A fetched reply has no nonce, so its temp copy can coexist until
      // the first confirmation. Keep any edits to the stored row.
      const known = replies.some((row) => row.id === message.id);
      const temp = message.nonce
        ? replies.findIndex(
            (row) =>
              row.id === `temp-${message.nonce}` &&
              (!row.author_id || row.author_id === message.author_id),
          )
        : -1;
      if (temp < 0)
        return known ? thread : { ...thread, replies: [...replies, message] };
      const next = replies.slice();
      if (known) next.splice(temp, 1);
      else next[temp] = message;
      return { ...thread, replies: next };
    }
    case "DELETE_MESSAGE": {
      // Keep the root like native.
      if (!replies.some((row) => row.id === change.id)) return thread;
      return {
        ...thread,
        replies: replies.filter((row) => row.id !== change.id),
      };
    }
    default: {
      const nextRoot = root && changeMessage(root, change);
      const nextReplies = changeMessages(replies, change);
      return nextRoot === root && nextReplies === replies
        ? thread
        : { ...thread, root: nextRoot, replies: nextReplies };
    }
  }
}

/** An answer, with what it can miss: unsent replies and later changes. */
function applyPage(
  page: Thread,
  changes: ThreadChange[],
  shown: Thread,
): Thread {
  const sentLater = new Set(
    changes.map((change) =>
      change.type === "APPEND_MESSAGE" ? change.message.id : null,
    ),
  );
  const unsent = shown.replies.filter(
    (row) => row.id.startsWith("temp-") && !sentLater.has(row.id),
  );
  return changes.reduce<Thread>(applyChange, {
    ...page,
    replies: [...page.replies, ...unsent],
  });
}

/** How close to the end still counts as reading the last reply. */
const AT_END_PX = 32;

export default function ThreadSidebar(props: Props) {
  // A late fetch or send from the preceding thread belongs to that panel.
  return (
    <ThreadContent
      key={JSON.stringify([props.channelId, props.rootMessageId])}
      {...props}
    />
  );
}

function ThreadContent({
  channelId,
  rootMessageId,
  currentUserId,
  canPin,
  canDeleteMessages = false,
  onReply,
  onPin,
  onUnpin,
  onJump,
  onKick,
  onBan,
  onClose,
  open = true,
  forceMode,
}: Props) {
  const [thread, setThread] = useState<Thread>({ root: null, replies: [] });
  const { root, replies } = thread;
  const latest = useRef(thread);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const loaded = useRef(false);
  const request = useRef<AbortController | null>(null);
  const pending = useRef<ThreadChange[]>([]);
  const removed = useRef(new Set<string>());

  const show = useCallback((next: Thread) => {
    latest.current = next;
    setThread(next);
  }, []);

  const receive = useCallback(
    (change: ThreadChange) => {
      if (
        change.type === "APPEND_MESSAGE" &&
        (change.message.channel_id !== channelId ||
          change.message.reply_to_id !== rootMessageId)
      )
        return;
      // A delete can arrive before the page, or after an echo we missed.
      // A late confirmation may clear a temp row but cannot restore the reply.
      if (change.type === "DELETE_MESSAGE") removed.current.add(change.id);
      if (
        change.type === "APPEND_MESSAGE" &&
        removed.current.has(change.message.id)
      ) {
        if (!change.message.nonce) return;
        change = { type: "DELETE_MESSAGE", id: `temp-${change.message.nonce}` };
      }
      if (request.current) pending.current.push(change);
      show(applyChange(latest.current, change));
    },
    [channelId, rootMessageId, show],
  );

  const fetchThread = useCallback(async () => {
    // A newer request replaces a running one. The signal also keeps apiGet
    // from sharing the older request's answer.
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    pending.current = [];
    // Once rows are up, a refetch is silent.
    if (!loaded.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const page = await apiGet<Thread>(
        `/api/channels/${channelId}/thread?message_id=${rootMessageId}`,
        { signal: controller.signal },
      );
      if (request.current !== controller) return;
      loaded.current = true;
      show(applyPage(page, pending.current, latest.current));
    } catch (err) {
      if (request.current === controller && !loaded.current)
        setError(describeApiError(err, "load this thread"));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [channelId, rootMessageId, show]);

  useEffect(() => {
    const unsubscribe = subscribeToThreadChanges((change) => {
      if (change.type === "MARK_MESSAGE_CACHES_STALE") void fetchThread();
      else receive(change);
    });
    void fetchThread();
    return () => {
      unsubscribe();
      request.current?.abort();
      request.current = null;
    };
  }, [fetchThread, receive]);

  // New replies scroll into view only for a reader at the end. Scrolling down
  // keeps the last answer, so a smooth scroll underway still counts.
  const atEnd = useRef(true);
  const lastTop = useRef(0);
  const trackScroll = useCallback((element: HTMLElement) => {
    const { scrollTop, scrollHeight, clientHeight } = element;
    if (scrollHeight - scrollTop - clientHeight <= AT_END_PX)
      atEnd.current = true;
    else if (scrollTop < lastTop.current) atEnd.current = false;
    lastTop.current = scrollTop;
  }, []);
  // The body mounts anew, at its top, each time the panel opens.
  const scrollerRef = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      atEnd.current = false;
      trackScroll(element);
    },
    [trackScroll],
  );
  const lastReplyId = replies.at(-1)?.id;
  useEffect(() => {
    if (!loading && lastReplyId && atEnd.current)
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [loading, replies.length, lastReplyId]);

  const handleSendReply = useCallback(
    async (content: string) => {
      const nonce = crypto.randomUUID();
      const tempId = `temp-${nonce}`;
      const tempMsg: Message = {
        id: tempId,
        channel_id: channelId,
        author_id: currentUserId || "",
        content,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        reply_to_id: rootMessageId,
        is_pinned: false,
        attachments: [],
        author: {
          id: currentUserId || "",
          username: "You",
          created_at: new Date().toISOString(),
        },
      };

      // Optimistically add to replies, and show it wherever the reader is
      atEnd.current = true;
      receive({ type: "APPEND_MESSAGE", message: tempMsg });

      try {
        const newMsg = await apiPost<Message>(
          `/api/channels/${channelId}/messages`,
          {
            content,
            nonce,
            reply_to_id: rootMessageId,
          },
        );

        receive({ type: "APPEND_MESSAGE", message: { ...newMsg, nonce } });
      } catch (err) {
        console.error("Failed to send reply:", err);
        // Revert optimistic add on failure
        receive({ type: "DELETE_MESSAGE", id: tempId });
      }
    },
    [channelId, rootMessageId, currentUserId, receive],
  );

  return (
    <SidePanel
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Thread"
      titleAdornment={
        loading || error ? null : (
          <span className="shrink-0 text-ui-xs text-ink-3">
            <Num>{replies.length}</Num>{" "}
            {replies.length === 1 ? "reply" : "replies"}
          </span>
        )
      }
      forceMode={forceMode}
    >
      {/* Thread body */}
      <div
        ref={scrollerRef}
        onScroll={(event) => trackScroll(event.currentTarget)}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        {loading ? (
          <EmptyState
            size="sm"
            loading
            className="h-full"
            title="Loading thread"
          />
        ) : error ? (
          <div className="flex flex-col items-start gap-3 p-4">
            <p
              role="alert"
              className="flex w-full items-start gap-2 rounded-md bg-danger-tint px-3 py-2 text-ui-sm text-danger-ink"
            >
              <Icon name="warning" size="sm" className="mt-px shrink-0" />
              <span className="min-w-0">{error}</span>
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void fetchThread()}
            >
              Try again
            </Button>
          </div>
        ) : (
          <div className="flex flex-col pb-4">
            {/* Root message: the thread's trunk, on the panel ply with a seam below */}
            {root && (
              <div className="border-b border-line py-3">
                <MessageItem
                  id={`thread-root-${root.id}`}
                  message={root}
                  showHeader={true}
                  hideReplyConnector={true}
                  currentUserId={currentUserId}
                  canPin={canPin}
                  canDeleteMessages={canDeleteMessages}
                  onReply={onReply}
                  onPin={onPin}
                  onUnpin={onUnpin}
                  onJump={onJump}
                  onKick={onKick}
                  onBan={onBan}
                />
              </div>
            )}

            {/* Replies label */}
            {replies.length > 0 ? (
              <p className="px-4 pt-3 pb-1 text-ui-xs text-ink-3">
                <Num>{replies.length}</Num>{" "}
                {replies.length === 1 ? "reply" : "replies"}
              </p>
            ) : root ? (
              <p className="px-4 py-6 text-center text-ui-sm text-ink-3">
                No replies yet. Start the thread below.
              </p>
            ) : null}

            {/* Replies */}
            {replies.map((reply, idx) => {
              // Group messages logically like MessageList
              let showHeader = true;
              if (idx > 0) {
                const prev = replies[idx - 1];
                const hasSameAuthor = prev.author_id === reply.author_id;
                if (hasSameAuthor) {
                  const prevTime = new Date(prev.created_at).getTime();
                  const curTime = new Date(reply.created_at).getTime();
                  showHeader = curTime - prevTime > 5 * 60 * 1000;
                }
              }

              return (
                <div key={reply.id} className="py-0.5">
                  <MessageItem
                    id={`thread-reply-${reply.id}`}
                    message={reply}
                    showHeader={showHeader}
                    hideReplyConnector={true}
                    currentUserId={currentUserId}
                    canPin={canPin}
                    canDeleteMessages={canDeleteMessages}
                    onReply={onReply}
                    onPin={onPin}
                    onUnpin={onUnpin}
                    onJump={onJump}
                    onKick={onKick}
                    onBan={onBan}
                  />
                </div>
              );
            })}
            <div ref={bottomRef} className="h-2" />
          </div>
        )}
      </div>

      {/* Reply input */}
      <ThreadReplyInput onSend={handleSendReply} />
    </SidePanel>
  );
}

function ThreadReplyInput({
  onSend,
}: {
  onSend: (content: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);

  const handleSubmit = async () => {
    const trimmed = value.trim();
    if (!trimmed || sending) return;
    setSending(true);
    await onSend(trimmed);
    setValue("");
    setSending(false);
  };

  return (
    <div className="shrink-0 border-t border-line px-3 pt-3 pb-[max(12px,var(--safe-area-bottom,0px))]">
      <div className="flex min-h-11 items-center gap-2 rounded-lg border border-line bg-ply-2 py-1.5 pr-1.5 pl-3 transition-colors duration-(--dur-1) focus-within:border-line-strong">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Reply to thread"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder="Reply to thread…"
          className="min-w-0 flex-1 bg-transparent text-ui-base text-ink-1 outline-none placeholder:text-ink-3 max-md:text-ui-md"
        />
        <Button
          size="sm"
          onClick={handleSubmit}
          disabled={!value.trim()}
          loading={sending}
        >
          Send
        </Button>
      </div>
    </div>
  );
}

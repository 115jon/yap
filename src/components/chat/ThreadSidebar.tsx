import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Num } from "@/components/ui/num";
import { describeApiError } from "@/lib/api-errors";
import {
  SidePanel,
  useSidePanelLayout,
  type SidePanelMode,
} from "@/components/ui/side-panel";
import { apiGet, apiPost } from "@/lib/api-client";
import { changeMessage, changeMessages } from "@/lib/chat-reducer";
import {
  subscribeToThreadChanges,
  type ThreadChange,
} from "@/stores/thread-changes";
import type { Message } from "@/lib/types";
import { cn } from "@/lib/utils";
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
  onUnpin: (message: Message, skipConfirm?: boolean) => void;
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

/** The last reply sent from the panel. */
interface Send {
  nonce: string;
  authorId?: string;
  content: string;
  /** The server has it, whatever its answer to us was. */
  confirmed?: boolean;
  /** Once failed: the draft with the text put back, and what was typed since. */
  restored?: { draft: string; typed: string };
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
  // Kept here because closing the panel unmounts the input.
  const [draft, setDraft] = useState("");
  const latestDraft = useRef(draft);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const lastSend = useRef<Send | null>(null);

  const changeDraft = useCallback((text: string) => {
    latestDraft.current = text;
    setDraft(text);
    setSendError(null);
    // Once cleared, the same text is a new reply.
    if (!text.trim() && lastSend.current) lastSend.current.restored = undefined;
  }, []);

  const show = useCallback((next: Thread) => {
    latest.current = next;
    setThread(next);
  }, []);

  // Its answer can be lost although the server stored the reply.
  const confirmSend = useCallback(
    (message: Message) => {
      const sent = lastSend.current;
      if (!sent || message.nonce !== sent.nonce) return;
      if (sent.authorId && message.author_id !== sent.authorId) return;
      sent.confirmed = true;
      if (sent.restored && latestDraft.current === sent.restored.draft)
        changeDraft(sent.restored.typed);
    },
    [changeDraft],
  );

  const receive = useCallback(
    (change: ThreadChange) => {
      if (
        change.type === "APPEND_MESSAGE" &&
        (change.message.channel_id !== channelId ||
          change.message.reply_to_id !== rootMessageId)
      )
        return;
      if (change.type === "APPEND_MESSAGE") confirmSend(change.message);
      // A delete can arrive before the page, or after an echo we missed.
      // A late confirmation may clear a temp row but cannot restore the reply.
      // A temp row comes back when its reply is sent again.
      if (change.type === "DELETE_MESSAGE" && !change.id.startsWith("temp-"))
        removed.current.add(change.id);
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
    [channelId, rootMessageId, show, confirmSend],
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

  const handleSendReply = async () => {
    const content = latestDraft.current.trim();
    if (!content || sending) return;
    // The server stores a nonce once, so sending the same text again after a
    // failure cannot post it twice.
    const last = lastSend.current;
    const again = last?.restored && !last.confirmed && last.content === content;
    const nonce = again ? last.nonce : crypto.randomUUID();
    const send: Send = { nonce, authorId: currentUserId, content };
    lastSend.current = send;
    changeDraft("");
    setSending(true);

    const tempId = `temp-${nonce}`;
    const now = new Date().toISOString();
    // Optimistically add to replies, and show it wherever the reader is
    atEnd.current = true;
    receive({
      type: "APPEND_MESSAGE",
      message: {
        id: tempId,
        channel_id: channelId,
        author_id: currentUserId || "",
        content,
        created_at: now,
        updated_at: now,
        reply_to_id: rootMessageId,
        is_pinned: false,
        attachments: [],
        author: {
          id: currentUserId || "",
          username: "You",
          created_at: now,
        },
      },
    });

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
      if (!send.confirmed) {
        const typed = latestDraft.current;
        const restored = typed.trim() ? `${content} ${typed}` : content;
        send.restored = { draft: restored, typed };
        changeDraft(restored);
        setSendError(describeApiError(err, "send your reply"));
      }
    } finally {
      setSending(false);
    }
  };

  // Over the list, the panel would hide the message a link in it jumps to.
  const coversList = useSidePanelLayout(true, forceMode) !== "dock";
  useEffect(() => {
    if (!open || !coversList) return;
    window.addEventListener("jump-to-message", onClose);
    return () => window.removeEventListener("jump-to-message", onClose);
  }, [open, coversList, onClose]);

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
            <ThreadError>{error}</ThreadError>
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
      <ThreadReplyInput
        value={draft}
        onChange={changeDraft}
        onSend={() => void handleSendReply()}
        sending={sending}
        error={sendError}
      />
    </SidePanel>
  );
}

function ThreadError({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <p
      role="alert"
      className={cn(
        "flex w-full items-start gap-2 rounded-md bg-danger-tint px-3 py-2 text-ui-sm text-danger-ink",
        className,
      )}
    >
      <Icon name="warning" size="sm" className="mt-px shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

function ThreadReplyInput({
  value,
  onChange,
  onSend,
  sending,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  sending: boolean;
  error: string | null;
}) {
  return (
    <div className="shrink-0 border-t border-line px-3 pt-3 pb-[max(12px,var(--safe-area-bottom,0px))]">
      {error ? <ThreadError className="mb-2">{error}</ThreadError> : null}
      <div className="flex min-h-11 items-center gap-2 rounded-lg border border-line bg-ply-2 py-1.5 pr-1.5 pl-3 transition-colors duration-(--dur-1) focus-within:border-line-strong">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Reply to thread"
          onKeyDown={(e) => {
            // Enter confirms an IME candidate; it doesn't send.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder="Reply to thread…"
          className="min-w-0 flex-1 bg-transparent text-ui-base text-ink-1 outline-none placeholder:text-ink-3 max-md:text-ui-md"
        />
        <Button
          size="sm"
          onClick={onSend}
          disabled={!sending && !value.trim()}
          loading={sending}
        >
          Send
        </Button>
      </div>
    </div>
  );
}

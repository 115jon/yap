import { anySignal } from "@/lib/any-signal";
import { withAuthDeadline } from "@/lib/auth-deadline";
import { DEFAULT_FETCH_TIMEOUT_MS } from "@/lib/safe-fetch";
import type { HistoryRefresh } from "./chat-history";
import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
  subscribeAuthState,
} from "@/lib/auth-state";
import {
  getAppSessionState,
  isActiveSessionProof,
  noteVerifiedAppSession,
  subscribeAppSessionState,
  type ActiveSessionProof,
} from "@/lib/app-session-recovery";
import { UnverifiedSessionError } from "@/lib/auth-verdict";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { useSyncExternalStore } from "react";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/api-client";
import { parseMediaContentFilter } from "@/lib/media-content-filter";
import { parseUserBadges } from "@/lib/badges";
import { parsePublicConnections } from "@/lib/connections";
import { parseEntitlement } from "@/lib/entitlements";
import type { ChatAction, ChatState } from "@/lib/chat-reducer";
import type {
  Notification as AppNotification,
  Attachment,
  Category,
  Channel,
  Message,
  Relationship,
  Server,
  User,
} from "@/lib/types";
import { toast } from "@/components/ui/toast";
import { describeApiError } from "@/lib/api-errors";
import { blockErrorMessage, blockStateFromError } from "@/lib/blocks";
import {
  dmNotAcceptingErrorMessage,
  dmPermissionOf,
} from "@/lib/dm-permission";
import { useDmBlockStore } from "./useDmBlockStore";
import { returnToDraft } from "./composer-drafts";
import { useMediaSafetySettingsStore } from "./useMediaSafetySettingsStore";
import {
  createNotificationSettingsActions,
  type NotificationSettingsActions,
} from "./notification-settings-actions";
import { createChatSeed } from "./chat-seed";
import { subscribeToThreadChanges } from "./thread-changes";
import { reconcileVoiceJoinNotify } from "@/lib/voice-join-setting-sync";
import { useSoundSettingsStore } from "./useSoundSettingsStore";
import {
  readBootstrapPayload,
  type BootstrapPayload,
} from "@/lib/bootstrap-payload";

/**
 * A request refused for auth: no token to send, a 401 after recovery, or a
 * session recovery could not verify. None of them is helped by a fallback.
 */
function isAuthRefusal(error: unknown): boolean {
  if (error instanceof UnverifiedSessionError) return true;
  if (typeof error !== "object" || error === null) return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  return code === "AUTH_REQUIRED" || status === 401;
}

function isAuthRequiredError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "AUTH_REQUIRED"
  );
}

async function withAuthRequiredRetry<T>(
  operation: () => Promise<T>,
  delayMs = 250,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isAuthRequiredError(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return operation();
  }
}

/**
 * Where a cold load opens, from the URL (or the last channel used in that
 * server). `serverId` null opens the first server; "@me" opens the DMs.
 */
export interface StartupPlace {
  serverId: string | null;
  channelId: string | null;
}

export interface BootstrapChatOptions {
  includeNotifications?: boolean;
  expectedUserId?: string;
  deferNonCritical?: boolean;
  /**
   * A cold load: read the startup data from `GET /api/bootstrap` for this
   * place, and load endpoint by endpoint only if that fails.
   */
  startup?: StartupPlace;
}

export type ReverifyOutcome = "verified" | "lost" | "failed";

export interface VerifiedBootstrapSession extends ActiveSessionProof {
  readonly userId: string;
  readonly signal: AbortSignal;
}

export interface ChatRestActions extends NotificationSettingsActions {
  sendMessage: (
    channelId: string,
    content: string,
    replyToId?: string,
    replyTo?: Message,
    attachmentIds?: string[],
    optimisticAttachments?: Attachment[],
    nsfwAttachmentIds?: string[],
  ) => Promise<void>;
  sendTyping: (channelId: string) => Promise<void>;
  addReaction: (
    channelId: string,
    messageId: string,
    emoji: string,
  ) => Promise<void>;
  removeReaction: (
    channelId: string,
    messageId: string,
    emoji: string,
    targetUserId?: string,
  ) => Promise<void>;
  deleteMessage: (channelId: string, messageId: string) => Promise<void>;
  editMessage: (messageId: string, content: string) => Promise<void>;
  removeEmbeds: (channelId: string, messageId: string) => Promise<void>;
  createMessageShare: (
    messageId: string,
    expires?: "7d" | "30d" | "90d" | "never",
  ) => Promise<string>;
  loadMessages: (
    channelId: string,
    before?: string,
    options?: { signal?: AbortSignal; history?: HistoryRefresh },
  ) => Promise<{
    messages: Message[];
    hasMoreBefore: boolean;
    hasMoreAfter: boolean;
    stale?: boolean;
    failed?: boolean;
  }>;
  loadMessagesAround: (
    channelId: string,
    messageId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<{
    hasMoreBefore: boolean;
    hasMoreAfter: boolean;
    stale?: boolean;
    failed?: boolean;
  }>;
  loadMessagesAfter: (
    channelId: string,
    after: string,
    options?: { signal?: AbortSignal; beforeAppend?: () => void },
  ) => Promise<{ hasMoreAfter: boolean; stale?: boolean; failed?: boolean }>;
  loadServers: () => Promise<void>;
  loadChannels: (
    serverId: string,
    options?: { force?: boolean },
  ) => Promise<void>;
  loadMembers: (
    serverId: string,
    options?: { force?: boolean },
  ) => Promise<void>;
  createServer: (name: string, iconUrl?: string) => Promise<Server | null>;
  createChannel: (
    serverId: string,
    name: string,
    type?: string,
    categoryId?: string,
  ) => Promise<Channel | null>;
  deleteChannel: (channelId: string) => Promise<void>;
  createCategory: (serverId: string, name: string) => Promise<Category | null>;
  deleteCategory: (serverId: string, categoryId: string) => Promise<void>;
  leaveServer: (serverId: string) => Promise<void>;
  updateStatus: (
    status: "online" | "idle" | "dnd" | "offline",
    custom_status?: string | null,
  ) => void;
  /** A status save is under way or the last one failed: save even no change. */
  statusUnsettled: () => boolean;
  loadProfile: () => Promise<void>;
  loadCurrentUser: (expectedUserId?: string) => Promise<boolean>;
  loadReadStates: () => Promise<void>;
  markChannelRead: (channelId: string, messageTimestamp?: string) => void;
  receiveReadState: (
    channelId: string,
    timestamp: string,
    markUnread?: boolean,
  ) => void;
  resetReadStateTracking: (userId: string | null) => void;
  markChannelUnread: (
    channelId: string,
    messageId: string,
    messageCreatedAt: string,
  ) => Promise<void>;
  pinMessage: (channelId: string, message: Message) => Promise<void>;
  unpinMessage: (channelId: string, message: Message) => Promise<void>;
  loadPins: (channelId: string, force?: boolean) => Promise<void>;
  refreshMessageEmbeds: (
    channelId: string,
    messageIds: string[],
  ) => Promise<void>;
  loadDmChannels: () => Promise<void>;
  loadRelationships: () => Promise<void>;
  openDm: (targetUserId: string) => Promise<string | null>;
  loadNotifications: () => Promise<void>;
  bootstrapChat: (options?: BootstrapChatOptions) => Promise<void>;
  getVerifiedBootstrapSession: (
    userId: string,
  ) => VerifiedBootstrapSession | undefined;
  /** Pure read of the verified session: safe in a selector or snapshot. */
  peekVerifiedBootstrapSession: (
    userId: string,
  ) => VerifiedBootstrapSession | undefined;
  /** Fires when a session becomes verified or stops being verified. */
  subscribeVerifiedBootstrap: (listener: () => void) => () => void;
  /**
   * Re-reads the profile under the current token. `verified`: the session is
   * verified again. `lost`: it never will be (another account, signed out, or
   * a newer load took over). `failed`: the read failed; trying again may work.
   */
  reverifyThemeSession: (userId: string) => Promise<ReverifyOutcome>;
  markNotificationsRead: (ids?: string[]) => Promise<void>;
  clearNotifications: () => Promise<void>;
  reorderChannels: (
    serverId: string,
    channels?: Array<{
      id: string;
      position: number;
      category_id: string | null;
    }>,
    categories?: Array<{ id: string; rank: number }>,
  ) => Promise<void>;
}

type MessagePage = {
  messages: Message[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  stale?: boolean;
  /** The request failed: nothing here says what there is to load. */
  failed?: boolean;
};

function normalizeMessagePage(
  data: Message[] | Partial<MessagePage> | null | undefined,
  limit = 50,
): MessagePage {
  if (Array.isArray(data)) {
    return {
      messages: data,
      hasMoreBefore: data.length >= limit,
      hasMoreAfter: false,
    };
  }

  const messages = Array.isArray(data?.messages) ? data.messages : [];
  return {
    messages,
    hasMoreBefore:
      typeof data?.hasMoreBefore === "boolean"
        ? data.hasMoreBefore
        : messages.length >= limit,
    hasMoreAfter:
      typeof data?.hasMoreAfter === "boolean" ? data.hasMoreAfter : false,
  };
}

async function readPage(
  channelId: string,
  query: string,
  options?: { signal?: AbortSignal },
) {
  const data = await apiGet<MessagePage | Message[]>(
    `/api/channels/${channelId}/messages?${query}`,
    options,
  );
  return normalizeMessagePage(data);
}

// A refresh holds reads. Bound the whole attempt, including any search
// for a deleted anchor. Even a stalled session check may ignore the signal.
async function boundedHistory<T>(
  load: (signal: AbortSignal) => Promise<T>,
  owner?: AbortSignal,
) {
  const controller = new AbortController();
  const linked = owner && anySignal([owner, controller.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Message history timed out"));
    }, DEFAULT_FETCH_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      load(linked?.signal ?? controller.signal),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
    linked?.release();
  }
}
function retryableHistoryError(error: unknown) {
  if (isAuthRefusal(error)) return false;
  if (!error || typeof error !== "object" || !("status" in error)) return true;
  const status = Number(error.status);
  return !status || status === 408 || status === 429 || status >= 500;
}
async function refreshHistory(
  channelId: string,
  anchor: string | undefined,
  rows: Message[],
  current: () => boolean,
  signal: AbortSignal,
) {
  const latest = async () => ({
    page: await readPage(channelId, "limit=50", { signal }),
    around: undefined,
  });
  if (!anchor) return latest();
  const i = rows.findIndex((m) => m.id === anchor);
  // Only a missing row warrants moving to its neighbour. Keep one request
  // generation and one snapshot for the whole search.
  for (const row of i < 0 ? [] : [rows[i], rows[i + 1], rows[i - 1]]) {
    if (!row || row.pending) continue;
    try {
      const page = await readPage(
        channelId,
        "around=" + encodeURIComponent(row.id),
        { signal },
      );
      return { page, around: row.id };
    } catch (error) {
      if (
        signal.aborted ||
        !current() ||
        !(
          error &&
          typeof error === "object" &&
          "status" in error &&
          error.status === 404
        )
      )
        throw error;
    }
  }
  return latest();
}

export function compareTimestamps(left: string, right: string): number {
  const leftMs = Date.parse(normalizeTimestamp(left));
  const rightMs = Date.parse(normalizeTimestamp(right));
  if (!Number.isNaN(leftMs) && !Number.isNaN(rightMs)) {
    return leftMs - rightMs;
  }
  return left.localeCompare(right);
}

function normalizeTimestamp(value: string): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)) {
    return `${trimmed.replace(" ", "T")}Z`;
  }
  return trimmed;
}

// ── Failed sends ─────────────────────────────────────────────────────────
// A tiny registry beside the store: the optimistic row stays `pending` in
// the message list, and rows read their failed state from here by nonce.
// No reducer or Message type change, so nothing else has to know about it.

export interface FailedSend {
  nonce: string;
  channelId: string;
  /** The optimistic row's id (`pending-<nonce>`). */
  messageId: string;
  content: string;
  /** True while a retry is in flight. */
  retrying: boolean;
  /** Re-post with the same nonce; the server echo replaces the row. */
  retry: () => Promise<void>;
  /** Drop the row and forget the failure. */
  discard: () => void;
  /** Files of the row a retry sent without. */
  leftOut?: ReadonlySet<string>;
  /** Set when the server refused files of it: `retry` sends without them. */
  refused?: {
    files: Attachment[];
    /** Something is left to send without them. */
    canSendRest: boolean;
    /**
     * Instead of `discard`: the rest goes back to its channel's message box,
     * then the row goes. False, and nothing happens, if the box isn't empty.
     */
    giveBack: () => boolean;
  };
}

/** The files a send was refused for, as the server names them. */
function refusedFileIds(error: unknown): string[] {
  const { code, body } = (error ?? {}) as {
    code?: unknown;
    body?: { attachment_ids?: unknown };
  };
  const ids = body?.attachment_ids;
  return code === "ATTACHMENT_UNAVAILABLE" && Array.isArray(ids) ? ids : [];
}

/**
 * Deleting a failed send puts its text back in the composer (when the
 * composer for that channel is empty). Detail: `{ channelId, content }`.
 */
export const COMPOSER_RESTORE_EVENT = "rm:composer-restore";

const failedSends = new Map<string, FailedSend>();
const failedSendListeners = new Set<() => void>();

function notifyFailedSends() {
  for (const listener of failedSendListeners) listener();
}

function setFailedSend(nonce: string, entry: FailedSend) {
  failedSends.set(nonce, entry);
  notifyFailedSends();
}

function clearFailedSend(nonce: string) {
  if (failedSends.delete(nonce)) notifyFailedSends();
}

function subscribeFailedSends(listener: () => void) {
  failedSendListeners.add(listener);
  return () => {
    failedSendListeners.delete(listener);
  };
}

/** The failed-send entry for an optimistic row's nonce, if its send failed. */
export function useFailedSend(
  nonce: string | undefined,
): FailedSend | undefined {
  return useSyncExternalStore(
    subscribeFailedSends,
    () => (nonce ? failedSends.get(nonce) : undefined),
    () => undefined,
  );
}

/** Test/fixture hook: mark an optimistic row as failed without a network call. */
export function registerFailedSendForFixture(entry: FailedSend) {
  setFailedSend(entry.nonce, entry);
}

/** The body of `GET /api/read-states`. */
type ReadStatesBody = {
  read_states: Array<{ channel_id: string; last_read_at: string }>;
  last_messages: Array<{ channel_id: string; last_message_at: string }>;
};

/** The body of `GET /api/dms`. */
type DmChannelsBody = Array<{ id: string; name: string; recipient: User }>;

/** The body of `GET /api/users/me`, as the store reads it. */
type MeProfile = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  avatar_display?: import("@/lib/avatar-display").AvatarDisplay | string | null;
  banner_url: string | null;
  banner_content_type: string | null;
  nameplate_url: string | null;
  nameplate_content_type: string | null;
  profile_accent_color: string | null;
  profile_background_color: string | null;
  profile_banner_color: string | null;
  display_name_style?:
    | import("@/lib/profile-customization").DisplayNameStyle
    | string
    | null;
  theme_preference: string | null;
  theme_sync_enabled: number;
  /** Both set, or neither; absent from servers that predate them. */
  theme_family?: string | null;
  theme_mode?: string | null;
  media_content_filter: string;
  /** "Who can DM you"; absent from servers that predate it. */
  dm_permission?: string;
  /** "Share my activity"; absent from servers that predate it. */
  share_activity?: boolean;
  /** "Voice channel joins"; absent from servers that predate it. */
  voice_join_notify?: boolean;
  updated_at?: string | null;
  created_at?: string | null;
  bio?: string | null;
  pronouns?: string | null;
  status?: string;
  custom_status?: string;
  sound_settings?: {
    voiceJoinSoundboard?: unknown;
    voiceLeaveSoundboard?: unknown;
    soundboardVolume?: unknown;
  };
  entitlement?: unknown;
  badges?: unknown;
  connections?: unknown;
};

export function createChatActions(
  getStore: () => ChatState,
  dispatchStore: (action: ChatAction) => void,
): ChatRestActions {
  const { get, dispatch, seedInOneUpdate } = createChatSeed(
    getStore,
    dispatchStore,
  );
  let inFlightBootstrap: {
    userId: string | null;
    generation: number;
    promise: Promise<void>;
  } | null = null;
  const lastMarkedReadAtByChannel = new Map<string, string>();
  // The visible read can be ahead of the last successful PUT. Keep the
  // rollback point for the whole batch, including a queued follow-up.
  const readStateWrites = new Map<
    string,
    { latest: string; confirmed: string | undefined; cancelled: boolean }
  >();
  const readStateMutations = new Map<string, Promise<void>>();
  const pendingReadRequests = new Set<string>();
  const pendingReadMessageAt = new Map<string, string>();
  const unreadBarriers = new Map<string, symbol>();
  // The PUT response and its gateway echo can straddle a mark-unread.
  const lastReadPut = new Map<string, { at: string; superseded: boolean }>();
  // The socket can deliver our own PATCH after its response and a later
  // read. Each PATCH accounts for just one echo, even at the same timestamp.
  const unreadEchoes = new Map<string, { at: string; answered: boolean }[]>();
  let readStateOwnerId: string | null = null;
  let readStateGeneration = 0;
  let verifiedBootstrap:
    | (VerifiedBootstrapSession & { abort: () => void })
    | undefined;
  let stopWatchingBootstrapToken: (() => void) | undefined;
  const verifiedBootstrapListeners = new Set<() => void>();
  const notifyVerifiedBootstrap = () => {
    for (const listener of [...verifiedBootstrapListeners]) listener();
  };
  const messageRequestGenerations = new Map<string, number>();

  const clearVerifiedBootstrap = () => {
    const previous = verifiedBootstrap;
    verifiedBootstrap = undefined;
    stopWatchingBootstrapToken?.();
    stopWatchingBootstrapToken = undefined;
    previous?.abort();
    if (previous) notifyVerifiedBootstrap();
  };

  // A session that stops being active takes its verification with it at
  // once, so whatever waits on it (warm voice sessions, held theme writes)
  // hears about it now rather than on its next read.
  subscribeAppSessionState(() => {
    if (getAppSessionState() !== "active") clearVerifiedBootstrap();
  });

  const peekVerifiedBootstrapSession = (userId: string) => {
    const verified = verifiedBootstrap;
    if (verified?.userId !== userId || userId !== getStore().user?.id) return;
    return isActiveSessionProof(verified) ? verified : undefined;
  };

  // A storage event can skip the signed-out state between two sign-ins
  // by the same person. Pending reads belong to the sign-in, not just the id.
  let readSignal: AbortSignal | undefined;
  const readOwner = (userId = readStateOwnerId) => {
    const owner = accountSignal();
    if (readSignal === owner && readStateOwnerId === userId) return owner;
    readSignal = owner;
    lastMarkedReadAtByChannel.clear();
    readStateWrites.clear();
    readStateMutations.clear();
    pendingReadRequests.clear();
    pendingReadMessageAt.clear();
    unreadBarriers.clear();
    lastReadPut.clear();
    unreadEchoes.clear();
    return owner;
  };
  const resetReadStateTracking = (userId: string | null) => {
    readOwner(userId);
    if (readStateOwnerId === userId) return;
    readStateOwnerId = userId;
    readStateGeneration++;
    clearVerifiedBootstrap();
    if (get().dmChannelsUserId !== null) {
      dispatch({ type: "FORGET_DM_CHANNELS_USER" });
    }
  };

  const notificationSettingsActions = createNotificationSettingsActions(
    get,
    dispatch,
    {
      onSaveError: () =>
        toast.error("Couldn't save notification settings", { account: true }),
    },
  );

  const sendMessage = async (
    channelId: string,
    content: string,
    replyToId?: string,
    replyToMsg?: Message,
    attachmentIds?: string[],
    optimisticAttachments?: Attachment[],
    nsfwAttachmentIds?: string[],
  ) => {
    const nonce = crypto.randomUUID();
    const owner = accountSignal();
    const user = get().user;
    const checkedUser = readAuthState()?.userId;
    if (checkedUser && user?.id !== checkedUser) return;

    const optimisticMsg: Message = {
      id: `pending-${nonce}`,
      channel_id: channelId,
      author_id: user?.id ?? "",
      author: user
        ? {
            id: user.id,
            username: user.username,
            display_name: user.display_name,
            avatar_url: user.avatar_url,
          }
        : undefined,
      content,
      reply_to_id: replyToId,
      reply_to: replyToMsg
        ? ({
            id: replyToMsg.id,
            content: replyToMsg.content.slice(0, 200),
            author_id: replyToMsg.author_id,
            author: replyToMsg.author,
          } as Message)
        : undefined,
      is_pinned: false,
      created_at: new Date().toISOString(),
      attachments: optimisticAttachments ?? [],
      reactions: [],
      nonce,
      pending: true,
    };
    dispatch({ type: "APPEND_MESSAGE", message: optimisticMsg });
    dispatch({ type: "CLEAR_TYPING", channelId, userId: user?.id ?? "" });

    const pendingId = `pending-${nonce}`;
    const leftOut = new Set<string>();
    const still = (ids?: string[]) => ids?.filter((id) => !leftOut.has(id));
    // The 201 carries the stored message, so the row is confirmed from it
    // without waiting for the gateway's echo. Both go through APPEND_MESSAGE:
    // whichever arrives first replaces the optimistic row (matched by nonce),
    // and the other is dropped as a repeat of the same id.
    const post = async () => {
      if (!accountIsCurrent(owner)) return;
      const sent = await apiPost<Message | undefined>(
        `/api/channels/${channelId}/messages`,
        {
          content,
          reply_to_id: replyToId,
          nonce,
          attachment_ids: still(attachmentIds),
          nsfw_attachment_ids: still(nsfwAttachmentIds),
        },
        { signal: owner },
      );
      if (
        accountIsCurrent(owner) &&
        sent &&
        typeof sent.id === "string" &&
        sent.channel_id === channelId
      ) {
        dispatch({ type: "APPEND_MESSAGE", message: sent });
      }
    };

    // A failed send stays in the list as "Not sent" with Retry and Delete
    // (the optimistic row keeps `pending: true`; the registry below marks it
    // failed). Retry re-posts with the same nonce, so the server echo still
    // replaces the optimistic row.
    const markFailed = (error: unknown) => {
      if (!accountIsCurrent(owner)) return;
      const ids = refusedFileIds(error);
      const sent = (optimisticAttachments ?? []).filter(
        ({ id }) => !leftOut.has(id),
      );
      const files = sent.filter(({ id }) => ids.includes(id));
      const rest = sent.filter(({ id }) => !ids.includes(id));
      const discard = () => {
        clearFailedSend(nonce);
        dispatch({ type: "DELETE_MESSAGE", id: pendingId });
      };
      const giveBack = () => {
        // A reply to a message that is gone could not be sent.
        const replyTo = get().messagesByChannelId[channelId]?.find(
          ({ id }) => id === replyToMsg?.id,
        );
        if (
          accountIsCurrent(owner) &&
          !returnToDraft(channelId, content.trim(), rest, replyTo)
        ) {
          return false;
        }
        discard();
        return true;
      };
      setFailedSend(nonce, {
        nonce,
        channelId,
        messageId: pendingId,
        content,
        retrying: false,
        retry: async () => {
          if (!accountIsCurrent(owner)) {
            clearFailedSend(nonce);
            return;
          }
          const entry = failedSends.get(nonce);
          if (!entry || entry.retrying) return;
          for (const { id } of files) leftOut.add(id);
          setFailedSend(nonce, { ...entry, retrying: true });
          try {
            await post();
            clearFailedSend(nonce);
          } catch (error) {
            if (refusedByBlock(error)) clearFailedSend(nonce);
            else markFailed(error);
          }
        },
        discard,
        leftOut,
        refused:
          files.length > 0
            ? {
                files,
                canSendRest: !!content.trim() || rest.length > 0,
                giveBack,
              }
            : undefined,
      });
    };

    // A DM closed by a block or by the recipient's "who can DM you"
    // setting: the message was not sent and won't be, so it leaves the list
    // (no Retry) and the composer says why.
    const refusedByBlock = (error: unknown) => {
      const block = blockStateFromError(error);
      const notAccepting = block ? null : dmNotAcceptingErrorMessage(error);
      if (!block && !notAccepting) return false;
      dispatch({ type: "DELETE_MESSAGE", id: pendingId });
      if (block) useDmBlockStore.getState().refuse(channelId, block);
      else if (notAccepting) {
        useDmBlockStore.getState().refuseNotAccepting(channelId, notAccepting);
      }
      return true;
    };

    try {
      await post();
    } catch (error) {
      if (!refusedByBlock(error)) markFailed(error);
    }
  };

  const editMessage = async (messageId: string, content: string) => {
    const channelId = get().activeChannelId;
    if (!channelId) return;
    await apiPatch(`/api/channels/${channelId}/messages`, {
      message_id: messageId,
      content,
    });
  };

  const deleteMessage = async (channelId: string, messageId: string) => {
    await apiDelete(`/api/channels/${channelId}/messages`, {
      message_id: messageId,
    });
  };

  const removeEmbeds = async (channelId: string, messageId: string) => {
    // Optimistically clear embeds locally
    dispatch({ type: "UPDATE_MESSAGE", id: messageId, embeds: [] });
    try {
      await apiPatch(`/api/channels/${channelId}/messages`, {
        message_id: messageId,
        embeds: [],
      });
    } catch {
      // If error, the MESSAGE_UPDATE broadcast won't come, but we already cleared locally
    }
  };

  const addReaction = async (
    channelId: string,
    messageId: string,
    emoji: string,
  ) => {
    const user = get().user;
    const checkedUser = readAuthState()?.userId;
    if (checkedUser && user?.id !== checkedUser) return;
    if (!user) return;

    dispatch({ type: "ADD_REACTION", messageId, emoji, userId: user.id });

    try {
      await apiPut(`/api/channels/${channelId}/reactions`, {
        message_id: messageId,
        emoji,
      });
    } catch (error) {
      dispatch({ type: "REMOVE_REACTION", messageId, emoji, userId: user.id });
      const block = blockStateFromError(error);
      if (block) useDmBlockStore.getState().refuse(channelId, block);
      const notAccepting = block ? null : dmNotAcceptingErrorMessage(error);
      if (notAccepting) {
        useDmBlockStore.getState().refuseNotAccepting(channelId, notAccepting);
      }
    }
  };

  const removeReaction = async (
    channelId: string,
    messageId: string,
    emoji: string,
    targetUserId?: string,
  ) => {
    const user = get().user;
    const checkedUser = readAuthState()?.userId;
    if (checkedUser && user?.id !== checkedUser) return;
    if (!user) return;
    const removedUserId = targetUserId ?? user.id;

    dispatch({
      type: "REMOVE_REACTION",
      messageId,
      emoji,
      userId: removedUserId,
    });

    try {
      await apiDelete(`/api/channels/${channelId}/reactions`, {
        message_id: messageId,
        emoji,
        ...(targetUserId ? { target_user_id: targetUserId } : {}),
      });
    } catch {
      dispatch({
        type: "ADD_REACTION",
        messageId,
        emoji,
        userId: removedUserId,
      });
    }
  };

  const sendTyping = async (channelId: string) => {
    apiPost(`/api/channels/${channelId}/typing`, {}).catch(() => {
      // Typing indicators are best-effort — never surface errors
    });
  };

  const loadMessages = async (
    channelId: string,
    before?: string,
    options?: { signal?: AbortSignal; history?: HistoryRefresh },
  ): Promise<MessagePage> => {
    const requestGeneration =
      (messageRequestGenerations.get(channelId) ?? 0) + 1;
    messageRequestGenerations.set(channelId, requestGeneration);
    const messagesAtRequestStart = get().messagesByChannelId[channelId] ?? [];
    const history = options?.history;
    const current = () =>
      get().activeChannelId === channelId &&
      messageRequestGenerations.get(channelId) === requestGeneration &&
      !options?.signal?.aborted &&
      (!history || history.current());
    const params = new URLSearchParams({ limit: "50" });
    if (before) params.set("before", before);
    const reload = async (reader: HistoryRefresh) => {
      const attempt = () =>
        boundedHistory((signal) =>
          refreshHistory(
            channelId,
            reader.around,
            messagesAtRequestStart,
            current,
            signal,
          ),
        );
      try {
        return await attempt();
      } catch (error) {
        if (!reader.retry || !current() || !retryableHistoryError(error))
          throw error;
        await reader.retry();
        if (!current()) throw error;
        return attempt();
      }
    };
    try {
      const { page: normalized, around } = history
        ? await reload(history)
        : {
            page: await readPage(channelId, params.toString(), options),
            around: undefined,
          };
      const messages = normalized.messages;
      if (!current()) {
        history?.keepWindow();
        return { ...normalized, stale: true };
      }
      if (!before) {
        const commit = () =>
          dispatch({
            type: "SET_MESSAGES",
            messages,
            channelId,
            hasMoreBefore: normalized.hasMoreBefore,
            hasMoreAfter: normalized.hasMoreAfter,
            preserveMessagesFrom: messagesAtRequestStart,
          });
        if (history) history.replace(normalized, around, commit);
        else commit();
      } else {
        dispatch({
          type: "PREPEND_MESSAGES",
          messages,
          channelId,
          hasMoreBefore: normalized.hasMoreBefore,
        });
      }
      return normalized;
    } catch (error) {
      if (history?.retry && !retryableHistoryError(error)) history.release();
      else history?.keepWindow(!!history.retry && current());
      return {
        messages: [],
        hasMoreBefore: false,
        hasMoreAfter: false,
        failed: !options?.signal?.aborted,
        stale:
          messageRequestGenerations.get(channelId) !== requestGeneration ||
          undefined,
      };
    }
  };

  const loadMessagesAround = async (
    channelId: string,
    messageId: string,
    options?: { signal?: AbortSignal },
  ): Promise<{
    hasMoreBefore: boolean;
    hasMoreAfter: boolean;
    stale?: boolean;
    failed?: boolean;
  }> => {
    const requestGeneration =
      (messageRequestGenerations.get(channelId) ?? 0) + 1;
    messageRequestGenerations.set(channelId, requestGeneration);
    try {
      const normalized = await readPage(
        channelId,
        "around=" + encodeURIComponent(messageId),
        options,
      );
      if (
        get().activeChannelId === channelId &&
        messageRequestGenerations.get(channelId) === requestGeneration
      ) {
        dispatch({
          type: "REPLACE_MESSAGES",
          messages: normalized.messages,
          channelId,
          hasMoreBefore: normalized.hasMoreBefore,
          hasMoreAfter: normalized.hasMoreAfter,
        });
      } else {
        return {
          hasMoreBefore: normalized.hasMoreBefore,
          hasMoreAfter: normalized.hasMoreAfter,
          stale: true,
        };
      }
      return {
        hasMoreBefore: normalized.hasMoreBefore,
        hasMoreAfter: normalized.hasMoreAfter,
      };
    } catch {
      return {
        hasMoreBefore: false,
        hasMoreAfter: false,
        failed: !options?.signal?.aborted,
        stale:
          messageRequestGenerations.get(channelId) !== requestGeneration ||
          undefined,
      };
    }
  };

  const loadMessagesAfter = async (
    channelId: string,
    after: string,
    options?: { signal?: AbortSignal; beforeAppend?: () => void },
  ): Promise<{ hasMoreAfter: boolean; stale?: boolean; failed?: boolean }> => {
    const requestGeneration =
      (messageRequestGenerations.get(channelId) ?? 0) + 1;
    messageRequestGenerations.set(channelId, requestGeneration);
    try {
      const normalized = await boundedHistory(
        (signal) =>
          readPage(channelId, `after=${encodeURIComponent(after)}&limit=50`, {
            signal,
          }),
        options?.signal,
      );
      if (
        get().activeChannelId === channelId &&
        messageRequestGenerations.get(channelId) === requestGeneration
      ) {
        // A page of already visible live rows can advance the cursor
        // without moving the end. Never auto-load the same cursor again.
        const last = normalized.messages.at(-1);
        if (
          normalized.hasMoreAfter &&
          (!last || after === last.created_at + "|" + last.id)
        )
          return { hasMoreAfter: true, failed: true };
        options?.beforeAppend?.();
        dispatch({
          type: "APPEND_MESSAGES_AFTER",
          messages: normalized.messages,
          channelId,
          hasMoreAfter: normalized.hasMoreAfter,
        });
      } else {
        return { hasMoreAfter: normalized.hasMoreAfter, stale: true };
      }
      return { hasMoreAfter: normalized.hasMoreAfter };
    } catch {
      return {
        hasMoreAfter: false,
        failed: !options?.signal?.aborted,
        stale:
          messageRequestGenerations.get(channelId) !== requestGeneration ||
          undefined,
      };
    }
  };

  const loadServersFrom = async (
    read: () => Promise<Server[]>,
    generation = readStateGeneration,
  ) => {
    try {
      const servers = await read();
      // Guard: only dispatch if we got a valid array (API errors can return objects)
      if (generation === readStateGeneration && Array.isArray(servers)) {
        dispatch({ type: "SET_SERVERS", servers });
      }
    } catch {
      /* ignore */
    }
  };

  const loadServers = (generation = readStateGeneration) =>
    loadServersFrom(
      () => withAuthRequiredRetry(() => apiGet<Server[]>("/api/servers")),
      generation,
    );

  const loadChannels = async (
    serverId: string,
    options?: { force?: boolean },
  ) => {
    if (!options?.force && get().channelsLoadedByServerId[serverId]) return;

    try {
      const data = await apiGet<{
        channels: Channel[];
        categories?: Category[];
      }>(`/api/servers/${serverId}/channels`);
      dispatch({
        type: "SET_CHANNELS_AND_CATEGORIES",
        serverId,
        channels: data.channels ?? [],
        categories: data.categories ?? [],
      });
    } catch {
      /* ignore */
    }
  };

  const loadMembers = async (
    serverId: string,
    options?: { force?: boolean },
  ) => {
    if (!options?.force && get().membersLoadedByServerId[serverId]) return;

    try {
      const members = await apiGet<Array<{ user: User; role: number }>>(
        `/api/servers/${serverId}/members`,
      );
      dispatch({ type: "SET_MEMBERS", serverId, members });
    } catch {
      /* ignore */
    }
  };

  const createServer = async (
    name: string,
    iconUrl?: string,
  ): Promise<Server | null> => {
    try {
      const server = await apiPost<Server>("/api/servers", {
        name,
        icon_url: iconUrl,
      });
      dispatch({ type: "ADD_SERVER", server });
      return server;
    } catch {
      return null;
    }
  };

  const createChannel = async (
    serverId: string,
    name: string,
    type?: string,
    categoryId?: string,
  ): Promise<Channel | null> => {
    const tempId = `temp-${crypto.randomUUID()}`;
    const tempChannel: Channel = {
      id: tempId,
      server_id: serverId,
      name,
      channel_type: (type ?? "text") as "text" | "voice" | "dm",
      category_id: categoryId ?? undefined,
      position: 999,
      created_at: new Date().toISOString(),
    };
    dispatch({ type: "ADD_CHANNEL_OPTIMISTIC", channel: tempChannel });

    try {
      const channel = await apiPost<Channel>(
        `/api/servers/${serverId}/channels`,
        {
          name,
          channel_type: type ?? "text",
          category_id: categoryId,
        },
      );
      dispatch({
        type: "UPDATE_CHANNEL_ID",
        oldId: tempId,
        newChannel: channel,
      });
      return channel;
    } catch {
      dispatch({ type: "REMOVE_CHANNEL", channelId: tempId });
      return null;
    }
  };

  const createCategory = async (
    serverId: string,
    name: string,
  ): Promise<Category | null> => {
    try {
      const category = await apiPost<Category>(
        `/api/servers/${serverId}/categories`,
        { name },
      );
      dispatch({ type: "ADD_CATEGORY", category });
      return category;
    } catch {
      return null;
    }
  };

  const deleteChannel = async (channelId: string) => {
    await apiDelete(`/api/channels/${channelId}`);
  };

  const deleteCategory = async (serverId: string, categoryId: string) => {
    await apiDelete(`/api/servers/${serverId}/categories/${categoryId}`);
  };

  const leaveServer = async (serverId: string) => {
    await apiDelete(`/api/servers/${serverId}/members/@me`);
    // The gateway sends GUILD_DELETE too; removing is idempotent.
    dispatch({ type: "REMOVE_SERVER", serverId });
  };

  const shownStatus = () => ({
    status: get().user?.status ?? "online",
    custom_status: get().user?.custom_status ?? null,
  });
  type StatusWrite = ReturnType<typeof shownStatus>;
  const sameStatus = (a: StatusWrite, b?: StatusWrite) =>
    a.status === b?.status && a.custom_status === b.custom_status;
  let latestStatus: StatusWrite | undefined;
  /** `saved`: what a failure goes back to, the last status the server took. */
  let statusQueue:
    | { owner: AbortSignal; saved: StatusWrite; next?: StatusWrite }
    | undefined;
  /** The account whose last status save failed: the server may have either. */
  let statusFailedFor: AbortSignal | undefined;
  const statusUnsettled = () => {
    const owner = accountSignal();
    return statusQueue?.owner === owner || statusFailedFor === owner;
  };
  const showStatus = (
    status: StatusWrite["status"],
    customStatus?: string | null,
  ) => {
    dispatch({ type: "SET_STATUS", status, customStatus });
    if (typeof window !== "undefined") {
      localStorage.setItem("user-status", status);
    }
  };
  /**
   * After a save without an answer: show what the server has, unless the
   * screen or the choice moved on since it went back to `shown`.
   */
  const readStatusBack = async (
    owner: AbortSignal,
    sent: StatusWrite,
    shown: StatusWrite,
  ) => {
    try {
      const read = await withAuthDeadline(DEFAULT_FETCH_TIMEOUT_MS, (signal) =>
        apiGet<StatusWrite>("/api/presence", { signal }),
      );
      if (
        latestStatus !== sent ||
        !accountIsCurrent(owner) ||
        !sameStatus(shownStatus(), shown)
      )
        return;
      showStatus(read.status, read.custom_status);
      if (sameStatus(read, sent)) toast.dismiss("status");
    } catch (error) {
      console.error(error);
    }
  };
  /**
   * One write at a time: two at once can arrive in either order, and the last
   * choice has to win. Choices made meanwhile replace each other.
   */
  const saveStatus = async (write: StatusWrite, before: StatusWrite) => {
    const owner = accountSignal();
    const latest = latestStatus;
    latestStatus = write;
    if (statusQueue?.owner === owner) {
      // Another device changed it since our last choice.
      if (!sameStatus(before, latest)) statusQueue.saved = before;
      statusQueue.next = write;
      return;
    }
    const queue: typeof statusQueue = { owner, saved: before, next: write };
    statusQueue = queue;
    while (queue.next && accountIsCurrent(owner)) {
      const sent = queue.next;
      queue.next = undefined;
      try {
        await withAuthDeadline(DEFAULT_FETCH_TIMEOUT_MS, (signal) =>
          apiPost("/api/presence", sent, { signal }),
        );
        queue.saved = sent;
        if (statusFailedFor === owner) statusFailedFor = undefined;
        toast.dismiss("status");
      } catch (error) {
        console.error(error);
        if (!accountIsCurrent(owner)) break;
        statusFailedFor = owner;
        // This one is saved; only others may still see the old status.
        if ((error as { code?: unknown } | null)?.code === "STATUS_NOT_APPLIED")
          queue.saved = sent;
        if (queue.next) continue;
        toast.error(describeApiError(error, "update your status"), {
          id: "status",
          account: true,
        });
        // Unless something else changed it meanwhile.
        if (!sameStatus(shownStatus(), sent)) continue;
        showStatus(queue.saved.status, queue.saved.custom_status);
        if ((error as { status?: unknown } | null)?.status === undefined)
          void readStatusBack(owner, sent, queue.saved);
      }
    }
    if (statusQueue === queue) statusQueue = undefined;
  };

  const updateStatus = (
    status: "online" | "idle" | "dnd" | "offline",
    custom_status?: string | null,
  ) => {
    const before = shownStatus();
    showStatus(status, custom_status);
    // The server clears a custom status the write leaves out.
    void saveStatus({ ...shownStatus(), status }, before);
  };

  const loadProfileFrom = async (
    read: () => Promise<{ status: string; custom_status?: string | null }>,
    generation = readStateGeneration,
  ) => {
    try {
      const data = await read();
      if (generation !== readStateGeneration) return;
      dispatch({
        type: "SET_STATUS",
        status: data.status as "online" | "idle" | "dnd" | "offline",
        customStatus: data.custom_status,
      });
    } catch {
      /* ignore */
    }
  };

  const loadProfile = (generation = readStateGeneration) =>
    loadProfileFrom(
      () => apiGet<{ status: string; custom_status?: string }>("/api/presence"),
      generation,
    );

  const loadCurrentUserFrom = async (
    read: () => Promise<MeProfile>,
    expectedUserId?: string,
    getBootstrapProof?: () => ActiveSessionProof | undefined,
    onSuperseded?: () => void,
  ) => {
    const loadGeneration = readStateGeneration;
    const userIdAtStart = expectedUserId ?? get().user?.id ?? null;
    try {
      const profile = await read();
      if (
        loadGeneration !== readStateGeneration ||
        (userIdAtStart !== null && profile.id !== userIdAtStart)
      ) {
        onSuperseded?.();
        return false;
      }
      const current = get().user;
      resetReadStateTracking(profile.id);
      const generation = readStateGeneration;
      useSoundSettingsStore
        .getState()
        .hydrateFromBackend(profile.sound_settings, profile.id);
      reconcileVoiceJoinNotify(profile.id, profile.voice_join_notify);
      // SET_USER fully replaces state.user — merge D1 profile with existing state
      dispatch({
        type: "SET_USER",
        user: {
          id: profile.id,
          username: profile.username || current?.username || "Guest",
          display_name: profile.display_name ?? undefined,
          avatar_url: profile.avatar_url ?? undefined,
          avatar_display: profile.avatar_display ?? undefined,
          banner_url: profile.banner_url ?? undefined,
          banner_content_type: profile.banner_content_type ?? undefined,
          nameplate_url: profile.nameplate_url ?? undefined,
          nameplate_content_type: profile.nameplate_content_type ?? undefined,
          profile_accent_color: profile.profile_accent_color ?? undefined,
          profile_background_color:
            profile.profile_background_color ?? undefined,
          profile_banner_color: profile.profile_banner_color ?? undefined,
          display_name_style: profile.display_name_style ?? undefined,
          theme_preference: profile.theme_preference ?? undefined,
          theme_sync_enabled: profile.theme_sync_enabled === 1,
          theme_family: profile.theme_family,
          theme_mode: profile.theme_mode,
          media_content_filter: parseMediaContentFilter(
            profile.media_content_filter,
          ),
          dm_permission: dmPermissionOf(profile.dm_permission),
          share_activity: profile.share_activity ?? current?.share_activity,
          updated_at: profile.updated_at ?? current?.updated_at,
          created_at: profile.created_at ?? current?.created_at,
          // users/me sends null for a cleared field: clear it, don't keep
          // the old value (a cleared bio left the profile editor dirty).
          bio:
            profile.bio === undefined
              ? current?.bio
              : (profile.bio ?? undefined),
          pronouns:
            profile.pronouns === undefined
              ? current?.pronouns
              : (profile.pronouns ?? undefined),
          presence_platforms: current?.presence_platforms,
          status: (profile.status as any) ?? current?.status ?? "online",
          custom_status: profile.custom_status ?? current?.custom_status,
          entitlement: parseEntitlement(profile.entitlement),
          badges: parseUserBadges(profile.badges),
          // The profile's own Connections block reads these (no fetch for self).
          connections: parsePublicConnections(profile.connections),
        },
      });
      // Also update member caches and voice states when display-only fields change.
      dispatch({
        type: "UPDATE_MEMBER_PROFILE",
        userId: profile.id,
        avatar_url: profile.avatar_url,
        avatar_display: profile.avatar_display,
        banner_url: profile.banner_url,
        banner_content_type: profile.banner_content_type,
        nameplate_url: profile.nameplate_url,
        nameplate_content_type: profile.nameplate_content_type,
        profile_accent_color: profile.profile_accent_color,
        profile_background_color: profile.profile_background_color,
        profile_banner_color: profile.profile_banner_color,
        display_name_style: profile.display_name_style,
        theme_preference: profile.theme_preference,
        theme_sync_enabled: profile.theme_sync_enabled === 1,
        theme_family: profile.theme_family,
        theme_mode: profile.theme_mode,
        media_content_filter: parseMediaContentFilter(
          profile.media_content_filter,
        ),
        created_at: profile.created_at,
        username: profile.username,
        display_name: profile.display_name,
        bio: profile.bio ?? undefined,
        pronouns: profile.pronouns ?? undefined,
        updated_at: profile.updated_at ?? undefined,
      });
      useMediaSafetySettingsStore.getState().setCurrentUser(profile.id);
      useMediaSafetySettingsStore.getState().hydrateSettings(
        {
          contentFilter: parseMediaContentFilter(profile.media_content_filter),
        },
        profile.id,
      );
      const proof = getBootstrapProof?.();
      if (
        proof &&
        generation === readStateGeneration &&
        (verifiedBootstrap?.token !== proof.token ||
          verifiedBootstrap.account !== proof.account ||
          verifiedBootstrap.userId !== profile.id)
      ) {
        clearVerifiedBootstrap();
        const controller = new AbortController();
        const verified = {
          userId: profile.id,
          ...proof,
          signal: controller.signal,
          abort: () => controller.abort(),
        };
        verifiedBootstrap = verified;
        // Another bearer or another account ends it as the record changes.
        stopWatchingBootstrapToken = subscribeAuthState(() => {
          if (!isActiveSessionProof(verified)) clearVerifiedBootstrap();
        });
        notifyVerifiedBootstrap();
      }
      return true;
    } catch {
      return false;
    }
  };

  const loadCurrentUser = (
    expectedUserId?: string,
    verifyBootstrap = false,
    onSuperseded?: () => void,
  ) => {
    let bootstrapProof: ActiveSessionProof | undefined;
    const onAuthenticatedResponse = verifyBootstrap
      ? (proof: ActiveSessionProof) => {
          bootstrapProof = proof;
        }
      : undefined;
    return loadCurrentUserFrom(
      () =>
        withAuthRequiredRetry(() =>
          apiGet<MeProfile>("/api/users/me", { onAuthenticatedResponse }),
        ),
      expectedUserId,
      verifyBootstrap ? () => bootstrapProof : undefined,
      onSuperseded,
    );
  };

  const loadReadStatesFrom = async (read: () => Promise<ReadStatesBody>) => {
    const loadGeneration = readStateGeneration;
    const readStatesAtStart = { ...get().readStates };
    const lastMessagesAtStart = { ...get().lastMessageAt };
    const mutationsAtStart = new Set(readStateMutations.keys());
    try {
      const data = await read();
      const readStates: Record<string, string> = {};
      for (const rs of data.read_states) {
        readStates[rs.channel_id] = normalizeTimestamp(rs.last_read_at);
      }
      const lastMessageAt: Record<string, string> = {};
      for (const lm of data.last_messages) {
        lastMessageAt[lm.channel_id] = normalizeTimestamp(lm.last_message_at);
      }
      if (loadGeneration !== readStateGeneration) return;
      const currentState = get();
      const mergedReadStates = { ...readStates };
      const mergedLastMessageAt = { ...lastMessageAt };
      let changedDuringLoad = false;

      for (const [channelId, timestamp] of Object.entries(
        currentState.readStates,
      )) {
        if (
          mutationsAtStart.has(channelId) ||
          readStatesAtStart[channelId] !== timestamp
        ) {
          mergedReadStates[channelId] = timestamp;
          changedDuringLoad = true;
        }
      }
      for (const [channelId, timestamp] of Object.entries(
        currentState.lastMessageAt,
      )) {
        if (lastMessagesAtStart[channelId] !== timestamp) {
          mergedLastMessageAt[channelId] = timestamp;
          changedDuringLoad = true;
        }
      }

      dispatch({
        type: "SET_READ_STATES",
        readStates: mergedReadStates,
        lastMessageAt: mergedLastMessageAt,
      });
      if (!changedDuringLoad) {
        lastMarkedReadAtByChannel.clear();
        pendingReadRequests.clear();
        pendingReadMessageAt.clear();
      }
    } catch {
      /* ignore */
    }
  };

  const loadReadStates = () =>
    loadReadStatesFrom(() =>
      withAuthRequiredRetry(() => apiGet<ReadStatesBody>("/api/read-states")),
    );

  const supersedeReadPut = (channelId: string) => {
    const last = lastReadPut.get(channelId);
    if (last) last.superseded = true;
  };
  const receiveReadState = (
    channelId: string,
    timestamp: string,
    markUnread = false,
  ) => {
    readOwner();
    const write = readStateWrites.get(channelId);
    if (markUnread) {
      const echoes = unreadEchoes.get(channelId);
      const index = echoes?.findIndex((echo) => echo.at === timestamp) ?? -1;
      if (echoes && index >= 0) {
        const [echo] = echoes.splice(index, 1);
        if (!echoes.length) unreadEchoes.delete(channelId);
        if (echo.answered) return;
      }
      supersedeReadPut(channelId);
      if (write) write.cancelled = true;
      lastMarkedReadAtByChannel.delete(channelId);
    } else {
      const last = lastReadPut.get(channelId);
      if (last?.superseded && timestamp === last.at) return;
      if (write) {
        // Untagged broadcasts include older servers' mark-unread events.
        // While a PUT is held, only a tagged unread can move us back.
        if (
          write.cancelled ||
          (write.confirmed && compareTimestamps(timestamp, write.confirmed) < 0)
        )
          return;
        write.confirmed = timestamp;
        if (compareTimestamps(timestamp, write.latest) < 0) return;
      }
    }
    dispatch({ type: "UPDATE_READ_STATE", channelId, timestamp });
  };
  const resumeRead = (channelId: string) => {
    if (unreadBarriers.has(channelId) || !pendingReadRequests.delete(channelId))
      return;
    const pendingTimestamp = pendingReadMessageAt.get(channelId);
    pendingReadMessageAt.delete(channelId);
    markChannelRead(channelId, pendingTimestamp);
  };
  const markChannelRead = (channelId: string, messageTimestamp?: string) => {
    const owner = readOwner();
    const state = get();
    if (readAuthState()?.userId && state.user?.id !== readAuthState()?.userId)
      return;
    const currentReadAt = state.readStates[channelId];
    const lastMessageAt = messageTimestamp ?? state.lastMessageAt[channelId];
    let previousMarkedAt = lastMarkedReadAtByChannel.get(channelId);

    if (
      currentReadAt &&
      previousMarkedAt &&
      compareTimestamps(currentReadAt, previousMarkedAt) < 0
    ) {
      lastMarkedReadAtByChannel.delete(channelId);
      previousMarkedAt = undefined;
    }

    if (
      currentReadAt &&
      lastMessageAt &&
      compareTimestamps(currentReadAt, lastMessageAt) >= 0 &&
      (!messageTimestamp ||
        !previousMarkedAt ||
        compareTimestamps(lastMessageAt, previousMarkedAt) <= 0)
    ) {
      lastMarkedReadAtByChannel.set(channelId, currentReadAt);
      return;
    }

    if (
      previousMarkedAt &&
      (!lastMessageAt ||
        compareTimestamps(lastMessageAt, previousMarkedAt) <= 0)
    ) {
      return;
    }

    const active = readStateWrites.get(channelId);
    if (unreadBarriers.has(channelId) || active?.cancelled) {
      // A read requested after mark-unread waits for its PATCH.
      pendingReadRequests.add(channelId);
      if (messageTimestamp) {
        const pendingTimestamp = pendingReadMessageAt.get(channelId);
        if (
          !pendingTimestamp ||
          compareTimestamps(messageTimestamp, pendingTimestamp) > 0
        ) {
          pendingReadMessageAt.set(channelId, messageTimestamp);
        }
      }
      return;
    }

    const latest = lastMessageAt ?? new Date().toISOString();
    if (
      active &&
      (compareTimestamps(latest, active.latest) <= 0 ||
        (active.confirmed && compareTimestamps(latest, active.confirmed) <= 0))
    )
      return;
    const write = active ?? {
      latest,
      confirmed: currentReadAt,
      cancelled: false,
    };
    write.latest = latest;
    readStateWrites.set(channelId, write);
    lastMarkedReadAtByChannel.set(channelId, latest);
    dispatch({ type: "UPDATE_READ_STATE", channelId, timestamp: latest });
    if (active) return;

    const generation = readStateGeneration;
    const current = () =>
      accountIsCurrent(owner) && generation === readStateGeneration;
    const send = async () => {
      while (current()) {
        const sent = write.latest;
        let confirmed: string | undefined;
        try {
          const result = await apiPut<{ last_read_at?: string }>(
            `/api/channels/${channelId}/read-state`,
            {},
            { signal: owner },
          );
          confirmed = result?.last_read_at ?? sent;
        } catch {
          // A newer queued read may still succeed. Roll back only once
          // there is nothing left to send.
        }
        if (!current()) return;
        if (confirmed)
          lastReadPut.set(channelId, {
            at: confirmed,
            superseded: write.cancelled,
          });
        if (write.cancelled) break;
        if (
          confirmed &&
          (!write.confirmed ||
            compareTimestamps(confirmed, write.confirmed) > 0)
        ) {
          write.confirmed = confirmed;
        }
        // A later update from another device owns the displayed value.
        if (get().readStates[channelId] !== write.latest) break;
        if (
          !unreadBarriers.has(channelId) &&
          write.latest !== sent &&
          (!write.confirmed ||
            compareTimestamps(write.latest, write.confirmed) > 0)
        )
          continue;

        const saved = write.confirmed ?? new Date(0).toISOString();
        if (saved !== write.latest) {
          lastMarkedReadAtByChannel.delete(channelId);
          dispatch({ type: "UPDATE_READ_STATE", channelId, timestamp: saved });
        }
        break;
      }
      if (!current()) return;
      readStateWrites.delete(channelId);
      readStateMutations.delete(channelId);
      resumeRead(channelId);
    };
    readStateMutations.set(channelId, send());
  };

  const markChannelUnread = async (
    channelId: string,
    messageId: string,
    messageCreatedAt: string,
  ) => {
    const owner = readOwner();
    if (readAuthState()?.userId && get().user?.id !== readAuthState()?.userId)
      return;
    pendingReadRequests.delete(channelId);
    pendingReadMessageAt.delete(channelId);
    const barrier = Symbol();
    unreadBarriers.set(channelId, barrier);
    const unreadGeneration = readStateGeneration;
    const inFlightReadStateMutation = readStateMutations.get(channelId);
    if (inFlightReadStateMutation) await inFlightReadStateMutation;
    if (!accountIsCurrent(owner) || unreadGeneration !== readStateGeneration)
      return;
    const queuedReadStateMutation = readStateMutations.get(channelId);
    if (queuedReadStateMutation) await queuedReadStateMutation;
    if (!accountIsCurrent(owner) || unreadGeneration !== readStateGeneration)
      return;
    lastMarkedReadAtByChannel.delete(channelId);
    supersedeReadPut(channelId);
    const previous = get().readStates[channelId];
    const createdAt = Date.parse(normalizeTimestamp(messageCreatedAt));
    const optimisticTimestamp = Number.isNaN(createdAt)
      ? new Date(0).toISOString()
      : new Date(Math.max(0, createdAt - 1)).toISOString();

    dispatch({
      type: "UPDATE_READ_STATE",
      channelId,
      timestamp: optimisticTimestamp,
    });

    const echo = { at: optimisticTimestamp, answered: false };
    const echoes = unreadEchoes.get(channelId) ?? [];
    echoes.push(echo);
    unreadEchoes.set(channelId, echoes);
    const patchGeneration = readStateGeneration;
    const patchPromise = apiPatch<{
      channel_id: string;
      last_read_at: string;
    }>(
      `/api/channels/${channelId}/read-state`,
      { message_id: messageId },
      { signal: owner },
    )
      .then(async (result) => {
        if (!accountIsCurrent(owner) || patchGeneration !== readStateGeneration)
          return;
        echo.at = result.last_read_at;
        echo.answered = true;
        if (get().readStates[channelId] !== optimisticTimestamp) return;
        dispatch({
          type: "UPDATE_READ_STATE",
          channelId,
          timestamp: result.last_read_at,
        });
      })
      .catch(() => {
        if (!accountIsCurrent(owner) || patchGeneration !== readStateGeneration)
          return;
        const index = echoes.indexOf(echo);
        if (index >= 0) echoes.splice(index, 1);
        if (!echoes.length && unreadEchoes.get(channelId) === echoes)
          unreadEchoes.delete(channelId);
        if (get().readStates[channelId] !== optimisticTimestamp) return;
        if (previous) {
          dispatch({
            type: "UPDATE_READ_STATE",
            channelId,
            timestamp: previous,
          });
        }
      })
      .finally(() => {
        if (!accountIsCurrent(owner) || patchGeneration !== readStateGeneration)
          return;
        if (readStateMutations.get(channelId) === patchPromise) {
          readStateMutations.delete(channelId);
        }
        if (unreadBarriers.get(channelId) !== barrier) return;
        unreadBarriers.delete(channelId);
        resumeRead(channelId);
      });
    readStateMutations.set(channelId, patchPromise);
    await patchPromise;
  };

  const setPinned = async (
    channelId: string,
    message: Message,
    pinned: boolean,
  ) => {
    const owner = accountSignal();
    const messageId = message.id;
    const loadedRow = () => get().messages.find((m) => m.id === messageId);
    // Someone else pinned it while the dialog was open.
    if (pinned && loadedRow()?.is_pinned) return;
    // The pins list needs the whole row, and a thread reply can be outside the
    // loaded page. A loaded row is newer than the one the dialog opened with.
    const show = (value: boolean) =>
      dispatch({
        type: "PIN_MESSAGE",
        messageId,
        pinned: value,
        fullMessage: loadedRow() ?? message,
      });
    show(pinned);
    // A delete or someone's pin or unpin during the request is newer than a
    // refusal, which then has nothing to put back.
    let changed = false;
    const unsubscribe = subscribeToThreadChanges((change) => {
      if (
        (change.type === "DELETE_MESSAGE" && change.id === messageId) ||
        (change.type === "PIN_MESSAGE" && change.messageId === messageId)
      )
        changed = true;
    });

    try {
      await apiPut(`/api/channels/${channelId}/pins`, {
        message_id: messageId,
        pinned,
      });
    } catch (error) {
      if (!accountIsCurrent(owner)) return;
      const status = (error as { status?: number } | null)?.status;
      // On a 404 the message is gone, and so is its pin.
      if (changed || (!pinned && status === 404)) return;
      show(!pinned);
      toast.error(
        pinned && status === 400
          ? "This channel already has 50 pinned messages. Unpin one first."
          : describeApiError(
              error,
              pinned ? "pin this message" : "unpin this message",
            ),
        { id: `pin-${messageId}`, account: true },
      );
    } finally {
      unsubscribe();
    }
  };

  const pinMessage = (channelId: string, message: Message) =>
    setPinned(channelId, message, true);
  const unpinMessage = (channelId: string, message: Message) =>
    setPinned(channelId, message, false);

  const loadPins = async (channelId: string, force?: boolean) => {
    if (!force && get().pinsLoadedFor === channelId) return;

    dispatch({ type: "SET_LOADING_PINS", loading: true });
    try {
      const messages = await apiGet<Message[]>(
        `/api/channels/${channelId}/pins`,
      );
      dispatch({ type: "SET_PINNED_MESSAGES", messages, channelId });
    } catch {
      dispatch({ type: "SET_LOADING_PINS", loading: false });
    }
  };

  const refreshMessageEmbeds = async (
    channelId: string,
    messageIds: string[],
  ) => {
    const ids = [...new Set(messageIds)].slice(0, 50);
    if (ids.length === 0) return;
    await apiPatch(`/api/channels/${channelId}/messages`, {
      refresh_embeds: true,
      message_ids: ids,
    }).catch(() => undefined);
  };

  const dmChannelIds = () => new Set(get().dmChannels.map((dm) => dm.id));

  const loadDmChannelsFrom = async (
    read: () => Promise<DmChannelsBody>,
    generation = readStateGeneration,
    idsAtStart = dmChannelIds(),
    userId?: string,
  ) => {
    try {
      const data = await read();
      if (generation === readStateGeneration && Array.isArray(data)) {
        // One opened since the request went out is not in its answer.
        const ids = new Set(data.map((dm) => dm.id));
        const added = get().dmChannels.filter(
          (dm) => !idsAtStart.has(dm.id) && !ids.has(dm.id),
        );
        dispatch({
          type: "SET_DM_CHANNELS",
          dmChannels: [...added, ...data],
          userId: userId ?? readStateOwnerId,
        });
      }
    } catch {
      /* ignore */
    }
  };

  const loadDmChannels = (generation = readStateGeneration) =>
    loadDmChannelsFrom(
      () => withAuthRequiredRetry(() => apiGet<DmChannelsBody>("/api/dms")),
      generation,
    );

  const openDm = async (targetUserId: string): Promise<string | null> => {
    try {
      const data = await apiPost<{ id: string; name: string; recipient: User }>(
        "/api/dms",
        { target_user_id: targetUserId },
      );
      dispatch({ type: "ADD_DM_CHANNEL", dmChannel: data });
      return data.id;
    } catch (error) {
      // A block either way, or their "who can DM you" setting: no new DM,
      // and the server's sentence says why.
      const refused =
        blockErrorMessage(error) ?? dmNotAcceptingErrorMessage(error);
      if (refused) toast.error(refused, { account: true });
      return null;
    }
  };

  const loadRelationshipsFrom = async (
    read: () => Promise<Relationship[]>,
    generation = readStateGeneration,
  ) => {
    try {
      const relationships = await read();
      if (generation === readStateGeneration && Array.isArray(relationships)) {
        dispatch({ type: "SET_RELATIONSHIPS", relationships });
      }
    } catch {
      /* ignore */
    }
  };

  const loadRelationships = (generation = readStateGeneration) =>
    loadRelationshipsFrom(
      () => apiGet<Relationship[]>("/api/friends"),
      generation,
    );

  const loadNotifications = async (generation = readStateGeneration) => {
    try {
      const data = await apiGet<{
        notifications: AppNotification[];
        unread_count: number;
      }>("/api/notifications");
      if (generation !== readStateGeneration) return;
      dispatch({
        type: "SET_NOTIFICATIONS",
        notifications: data.notifications,
        unreadCount: data.unread_count,
      });
    } catch {
      /* ignore */
    }
  };

  const createMessageShare = async (
    messageId: string,
    expires: "7d" | "30d" | "90d" | "never" = "30d",
  ) => {
    const data = await apiPost<{ share_url: string }>(
      `/api/messages/${messageId}/share`,
      { expires },
    );
    return data.share_url;
  };

  /**
   * The startup data from one `GET /api/bootstrap`, fed to the loaders the
   * endpoint-by-endpoint load uses, so the store ends up as it would after
   * those requests. True when the load is done: the data is in, or the
   * request was refused for auth (the api client has already tried to
   * recover the session, and every other request would be refused too).
   * False when the caller should load endpoint by endpoint instead: the
   * request failed some other way, or the body is not a bootstrap body.
   */
  const loadFromBootstrap = async (
    startup: StartupPlace,
    options: {
      expectedUserId?: string;
      includeNotifications: boolean;
      deferNonCritical: boolean;
      generation: number;
    },
  ): Promise<boolean> => {
    const params = new URLSearchParams();
    if (startup.serverId !== null && startup.serverId !== "@me") {
      params.set("server", startup.serverId);
      if (startup.channelId !== null) {
        params.set("channel", startup.channelId);
      }
    }
    const query = params.toString();
    const messagesAtRequestStart =
      startup.channelId === null
        ? []
        : (get().messagesByChannelId[startup.channelId] ?? []);
    const dmIdsAtRequestStart = dmChannelIds();

    const owner = accountSignal();
    const bearer = getStoredKovaAuthSessionToken();
    let boot: BootstrapPayload | undefined;
    let bootstrapProof: ActiveSessionProof | undefined;
    try {
      boot = readBootstrapPayload(
        await withAuthRequiredRetry(() =>
          apiGet<unknown>(`/api/bootstrap${query ? `?${query}` : ""}`, {
            onAuthenticatedResponse: (proof) => {
              bootstrapProof = proof;
            },
          }),
        ),
      );
    } catch (error) {
      return options.generation !== readStateGeneration || isAuthRefusal(error);
    }
    if (options.generation !== readStateGeneration) return true;
    if (!boot || !accountIsCurrent(owner)) return false;
    const payload = boot;
    // A payload for another user than the verified one is not this account's.
    const userId = readAuthState()?.userId;
    if (userId && userId !== payload.me.id) return false;
    if (bearer) await noteVerifiedAppSession(bearer, payload.me.id);

    const { generation } = options;
    const from =
      <T>(value: T) =>
      () =>
        Promise.resolve(value);

    // Everything the body carries goes into the store as one update. These
    // loaders only resolve values already in hand, so they all settle before
    // the next network event, and nothing else writes in between.
    const loadNonCritical = () => [
      loadProfileFrom(
        from({
          status:
            typeof payload.me.status === "string"
              ? payload.me.status
              : "online",
          custom_status:
            typeof payload.me.custom_status === "string"
              ? payload.me.custom_status
              : null,
        }),
        generation,
      ),
      loadDmChannelsFrom(
        from(payload.dms),
        generation,
        dmIdsAtRequestStart,
        payload.me.id,
      ),
      loadRelationshipsFrom(from(payload.friends), generation),
    ];
    const loadSeed = (withNonCritical: boolean) =>
      seedInOneUpdate(async () => {
        // The profile first, as in the endpoint-by-endpoint load: it settles
        // whose data the rest is.
        await loadCurrentUserFrom(
          from(payload.me as unknown as MeProfile),
          options.expectedUserId,
          () => bootstrapProof,
        );

        // The trees, members and page go in before the servers: the servers
        // are what open a server and channel, and those then find their data
        // here instead of fetching it.
        if (generation === readStateGeneration) {
          for (const [serverId, tree] of Object.entries(
            payload.channelsByServer,
          )) {
            dispatch({
              type: "SET_CHANNELS_AND_CATEGORIES",
              serverId,
              channels: tree.channels,
              categories: tree.categories,
            });
          }
          const active = payload.active;
          // Only for the server and channel this load opens: with no server
          // asked for, the app opens the first, as the bootstrap does.
          const opensServer =
            active !== undefined &&
            (startup.serverId === null || startup.serverId === active.serverId);
          if (active && opensServer) {
            dispatch({
              type: "SET_MEMBERS",
              serverId: active.serverId,
              members: active.members,
            });
            if (
              active.messages &&
              active.channelId !== null &&
              active.channelId === startup.channelId
            ) {
              dispatch({
                type: "SET_MESSAGES",
                channelId: active.channelId,
                messages: active.messages.messages,
                hasMoreBefore: active.messages.hasMoreBefore,
                hasMoreAfter: active.messages.hasMoreAfter,
                preserveMessagesFrom: messagesAtRequestStart,
              });
            }
          }
        }

        await Promise.all([
          loadServersFrom(from(payload.servers), generation),
          loadReadStatesFrom(from(payload.readStates)),
          notificationSettingsActions.loadNotificationSettings(
            from(payload.notifySettings),
          ),
          ...(withNonCritical ? loadNonCritical() : []),
        ]);
      });

    // The inbox is not the bootstrap's: it holds unread notifications only,
    // and the app's inbox shows read ones too. It is a request of its own, so
    // it lands after the seed.
    const loadInbox = () =>
      options.includeNotifications
        ? loadNotifications(generation)
        : Promise.resolve();

    if (options.deferNonCritical) {
      await loadSeed(false);
      setTimeout(() => {
        void Promise.allSettled([
          seedInOneUpdate(() => Promise.all(loadNonCritical())),
          loadInbox(),
        ]);
      }, 0);
    } else {
      await loadSeed(true);
      await loadInbox();
    }
    return true;
  };

  const bootstrapChat = async (
    options?: BootstrapChatOptions,
  ): Promise<void> => {
    const expectedUserId = options?.expectedUserId ?? get().user?.id ?? null;
    resetReadStateTracking(expectedUserId);
    const bootstrapGeneration = readStateGeneration;
    const existingBootstrap = inFlightBootstrap;
    if (existingBootstrap) {
      if (
        existingBootstrap.userId === expectedUserId &&
        existingBootstrap.generation === bootstrapGeneration
      ) {
        return existingBootstrap.promise;
      }

      const startNextBootstrap = () => {
        if (bootstrapGeneration !== readStateGeneration) return;
        if (inFlightBootstrap?.promise === existingBootstrap.promise) {
          inFlightBootstrap = null;
        }
        return bootstrapChat(options);
      };

      return existingBootstrap.promise.then(
        startNextBootstrap,
        startNextBootstrap,
      );
    }

    const includeNotifications = options?.includeNotifications ?? true;
    const deferNonCritical = options?.deferNonCritical ?? false;
    const runNonCritical = () => [
      loadProfile(bootstrapGeneration),
      loadDmChannels(bootstrapGeneration),
      loadRelationships(bootstrapGeneration),
      includeNotifications
        ? loadNotifications(bootstrapGeneration)
        : Promise.resolve(),
    ];
    const bootstrapPromise = (async () => {
      if (
        options?.startup &&
        (await loadFromBootstrap(options.startup, {
          expectedUserId: options.expectedUserId,
          includeNotifications,
          deferNonCritical,
          generation: bootstrapGeneration,
        }))
      ) {
        return;
      }
      await loadCurrentUser(options?.expectedUserId, true);
      if (deferNonCritical) {
        await Promise.all([
          loadServers(bootstrapGeneration),
          loadReadStates(),
          notificationSettingsActions.loadNotificationSettings(),
        ]);
        setTimeout(() => {
          void Promise.allSettled(runNonCritical());
        }, 0);
      } else {
        await Promise.all([
          loadServers(bootstrapGeneration),
          loadReadStates(),
          notificationSettingsActions.loadNotificationSettings(),
          ...runNonCritical(),
        ]);
      }
    })();
    inFlightBootstrap = {
      userId: expectedUserId,
      generation: bootstrapGeneration,
      promise: bootstrapPromise,
    };
    bootstrapPromise.then(
      () => {
        if (inFlightBootstrap?.promise === bootstrapPromise) {
          inFlightBootstrap = null;
        }
      },
      () => {
        if (inFlightBootstrap?.promise === bootstrapPromise) {
          inFlightBootstrap = null;
        }
      },
    );

    return bootstrapPromise;
  };

  const markNotificationsRead = async (ids?: string[]) => {
    if (ids && ids.length > 0) {
      dispatch({ type: "MARK_NOTIFICATIONS_READ", ids });
      await apiPatch("/api/notifications", { ids });
    } else {
      dispatch({ type: "MARK_NOTIFICATIONS_READ", all: true });
      await apiPatch("/api/notifications", { all: true });
    }
  };

  const clearNotifications = async () => {
    dispatch({ type: "CLEAR_NOTIFICATIONS" });
    await apiDelete("/api/notifications");
  };

  const reorderChannels = async (
    serverId: string,
    channels?: Array<{
      id: string;
      position: number;
      category_id: string | null;
    }>,
    categories?: Array<{ id: string; rank: number }>,
  ) => {
    try {
      await apiPatch(`/api/servers/${serverId}/channels/reorder`, {
        channels,
        categories,
      });
      await loadChannels(serverId);
    } catch {
      /* ignore */
    }
  };

  return {
    sendMessage,
    sendTyping,
    addReaction,
    removeReaction,
    deleteMessage,
    editMessage,
    removeEmbeds,
    createMessageShare,
    loadMessages,
    loadMessagesAround,
    loadMessagesAfter,
    loadServers,
    loadChannels,
    loadMembers,
    createServer,
    createChannel,
    deleteChannel,
    createCategory,
    deleteCategory,
    leaveServer,
    updateStatus,
    statusUnsettled,
    loadProfile,
    loadCurrentUser,
    loadReadStates,
    markChannelRead,
    receiveReadState,
    resetReadStateTracking,
    markChannelUnread,
    pinMessage,
    unpinMessage,
    loadPins,
    refreshMessageEmbeds,
    loadDmChannels,
    loadRelationships,
    openDm,
    loadNotifications,
    bootstrapChat,
    reverifyThemeSession: async (userId) => {
      if (getStore().user?.id !== userId) return "lost";
      let superseded = false;
      await loadCurrentUser(userId, true, () => {
        superseded = true;
      });
      if (peekVerifiedBootstrapSession(userId)) return "verified";
      if (
        superseded ||
        getStore().user?.id !== userId ||
        getAppSessionState() !== "active"
      )
        return "lost";
      return "failed";
    },
    getVerifiedBootstrapSession: (userId) => {
      const verified = verifiedBootstrap;
      if (verified?.userId !== userId || userId !== getStore().user?.id) return;
      if (!isActiveSessionProof(verified)) {
        clearVerifiedBootstrap();
        return;
      }
      return verified;
    },
    peekVerifiedBootstrapSession,
    subscribeVerifiedBootstrap: (listener) => {
      verifiedBootstrapListeners.add(listener);
      return () => verifiedBootstrapListeners.delete(listener);
    },
    markNotificationsRead,
    clearNotifications,
    reorderChannels,
    ...notificationSettingsActions,
  };
}

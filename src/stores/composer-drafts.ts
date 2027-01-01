import type { ComposerCustomEmojiMap } from "@/components/chat/message-input-utils";
import type {
  OversizedBatch,
  PendingUpload,
  UploadedFile,
} from "@/components/chat/useMessageInput";
import { accountSignal, subscribeAuthState } from "@/lib/auth-state";
import type { ChatAction, ChatState } from "@/lib/chat-reducer";
import type { Message } from "@/lib/types";
import { useSyncExternalStore } from "react";

/** What a channel's composer holds and has not sent. In memory only. */
export interface ComposerDraft {
  value: string;
  composerCustomEmojiMap: ComposerCustomEmojiMap;
  uploadedFiles: UploadedFile[];
  pendingUploads: PendingUpload[];
  oversized: OversizedBatch | null;
  replyTo: Message | null;
}

const EMPTY: ComposerDraft = {
  value: "",
  composerCustomEmojiMap: {},
  uploadedFiles: [],
  pendingUploads: [],
  oversized: null,
  replyTo: null,
};

const drafts = new Map<string, ComposerDraft>();
/** Aborted when a channel's draft goes: its uploads stop with it. */
const lives = new Map<string, AbortController>();
/** Unfinished edits by the row they are typed in (the list's, a thread's). */
const edits = new Map<string, { messageId: string; text: string }>();
const listeners = new Set<() => void>();
let account: AbortSignal | undefined;

/** Another account clears everything. False: this write was the old one's. */
function followAccount(): boolean {
  const before = account;
  const now = accountSignal();
  if (before === now) return true;
  clearDrafts();
  account = now;
  return before === undefined;
}
subscribeAuthState(followAccount);

export function readDraft(channelId: string): ComposerDraft {
  return drafts.get(channelId) ?? EMPTY;
}

export type DraftUpdate =
  | Partial<ComposerDraft>
  | ((prev: ComposerDraft) => Partial<ComposerDraft>);

export function updateDraft(channelId: string, payload: DraftUpdate) {
  if (!followAccount()) return;
  const prev = readDraft(channelId);
  const updates = typeof payload === "function" ? payload(prev) : payload;
  const keys = Object.keys(updates) as (keyof ComposerDraft)[];
  if (keys.every((key) => Object.is(prev[key], updates[key]))) return;
  drafts.set(channelId, { ...prev, ...updates });
  notify();
}

/** Follows the draft: aborted when it is dropped, not when it is sent. */
export function draftSignal(channelId: string): AbortSignal {
  followAccount();
  let life = lives.get(channelId);
  if (!life) lives.set(channelId, (life = new AbortController()));
  return life.signal;
}

export function readEdit(row: string | undefined): string | undefined {
  return row ? edits.get(row)?.text : undefined;
}

/** `null`: nothing unfinished is left in this row. */
export function keepEdit(
  row: string | undefined,
  messageId: string,
  text: string | null,
) {
  if (!followAccount() || !row) return;
  if (text === null) edits.delete(row);
  else edits.set(row, { messageId, text });
}

function dropDrafts(channelIds: string[]) {
  for (const id of channelIds) {
    const { uploadedFiles, pendingUploads } = readDraft(id);
    drafts.delete(id);
    lives.get(id)?.abort();
    lives.delete(id);
    for (const { previewUrl } of [...uploadedFiles, ...pendingUploads]) {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    }
  }
  notify();
}

export function clearDrafts() {
  account = undefined;
  edits.clear();
  dropDrafts([...new Set([...drafts.keys(), ...lives.keys()])]);
}

/** Drafts go with their channel or server, a reply or edit with its message. */
export function draftsFollow(action: ChatAction, before: ChatState) {
  const dropServer = (id: string) =>
    dropDrafts((before.channelsByServerId[id] ?? []).map(({ id }) => id));
  switch (action.type) {
    case "REMOVE_CHANNEL":
      return dropDrafts([action.channelId]);
    case "REMOVE_SERVER":
      return dropServer(action.serverId);
    case "SET_SERVERS": {
      const kept = new Set(action.servers.map(({ id }) => id));
      for (const { id } of before.servers) if (!kept.has(id)) dropServer(id);
      return;
    }
    case "UPDATE_CHANNEL_ID": {
      // A new channel gets its real id: what was typed there moves along.
      const draft = drafts.get(action.oldId);
      if (draft) updateDraft(action.newChannel.id, draft);
      drafts.delete(action.oldId);
      return;
    }
    case "DELETE_MESSAGE":
      for (const [row, { messageId }] of edits) {
        if (messageId === action.id) edits.delete(row);
      }
      for (const [id, { replyTo }] of drafts) {
        if (replyTo?.id === action.id) updateDraft(id, { replyTo: null });
      }
  }
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useDraft(channelId: string): ComposerDraft {
  return useSyncExternalStore(
    subscribe,
    () => readDraft(channelId),
    () => EMPTY,
  );
}

/** Only the reply, so the chat does not render on every key. */
export function useDraftReply(channelId: string | null): Message | null {
  return useSyncExternalStore(
    subscribe,
    () => (channelId ? readDraft(channelId).replyTo : null),
    () => null,
  );
}

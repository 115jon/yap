import type { ChatAction, MessageChange } from "@/lib/chat-reducer";

export type ThreadChange =
  | MessageChange
  | Extract<ChatAction, { type: "APPEND_MESSAGE" | "DELETE_MESSAGE" }>;
/** After a reconnect the rows may have missed changes. */
type ThreadStale = Extract<ChatAction, { type: "MARK_MESSAGE_CACHES_STALE" }>;
type Listener = (change: ThreadChange | ThreadStale) => void;
const listeners = new Set<Listener>();

// Rows in an open thread may be outside the channel's loaded page.
export function subscribeToThreadChanges(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyThreadChanges(action: ChatAction) {
  if (!listeners.size) return;
  switch (action.type) {
    case "APPEND_MESSAGE":
    case "DELETE_MESSAGE":
    case "UPDATE_MESSAGE":
    case "PIN_MESSAGE":
    case "ADD_REACTION":
    case "REMOVE_REACTION":
    case "MARK_MESSAGE_CACHES_STALE":
      if (action.type === "APPEND_MESSAGE" && action.message.pending) return;
      for (const listener of listeners) {
        try {
          listener(action);
        } catch (error) {
          console.error("Could not update thread", error);
        }
      }
  }
}

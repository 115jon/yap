import { expect, it } from "vitest";
import {
  chatReducer,
  initialState,
  type ChatAction,
  type ChatState,
} from "./chat-reducer";
import type { Message } from "./types";
const frozen = { emoji: "👍", users: ["other"], count: 1, me: false };
Object.freeze(frozen.users);
Object.freeze(frozen);
function rows(): Message[] {
  const message: Message = {
    id: "m",
    channel_id: "c",
    author_id: "other",
    created_at: "2026-01-01T00:00:00Z",
    content: "Hello",
    is_pinned: true,
    reactions: [frozen],
  };
  Object.freeze(message.reactions);
  return [Object.freeze(message)];
}
it.each(["👍", "❤️"])(
  "keeps immutable %s changes in cached messages and pins before the next fetch",
  (emoji) => {
    let state: ChatState = {
      ...initialState,
      activeChannelId: "c",
      messages: rows(),
      pinnedMessages: rows(),
      messagesByChannelId: { c: rows() },
      pinnedMessagesByChannelId: { c: rows() },
    };
    const send = (action: ChatAction) => {
      state = chatReducer(state, action);
    };
    const assertCopies = (added: boolean) => {
      for (const list of [state.messages, state.pinnedMessages]) {
        const reactions = list[0]!.reactions!;
        expect(
          reactions.find((r) => r.emoji === emoji)?.users?.includes("me") ??
            false,
        ).toBe(added);
        expect(reactions[0]!.users).toContain("other");
        expect(reactions.reduce((sum, r) => sum + r.count, 0)).toBe(
          added ? 2 : 1,
        );
      }
    };
    for (const type of ["ADD_REACTION", "REMOVE_REACTION"] as const) {
      const action = { type, messageId: "m", emoji, userId: "me" };
      send(action);
      assertCopies(type === "ADD_REACTION");
      const before = state.messages[0];
      send(action);
      expect(state.messages[0]).toBe(before);
      send({ type: "SET_ACTIVE_CHANNEL", channelId: "elsewhere" });
      send({ type: "SET_ACTIVE_CHANNEL", channelId: "c" });
      assertCopies(type === "ADD_REACTION");
    }
  },
);

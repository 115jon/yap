// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { useChatStore } from "./chat-store";
import { subscribeToThreadChanges } from "./thread-changes";
it("notifies after dispatch, isolates a failing listener and stops on unsubscribe", () => {
  const initial = useChatStore.getState();
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const stop = subscribeToThreadChanges(() => {
    throw new Error("Failed listener");
  });
  const received: string[] = [];
  const unsubscribe = subscribeToThreadChanges(() => {
    received.push(useChatStore.getState().messages[0]!.content);
  });
  try {
    useChatStore.setState({
      messages: [
        {
          id: "m",
          content: "First",
          author_id: "me",
          channel_id: "c",
          created_at: "",
          is_pinned: false,
        },
      ],
    });
    initial.dispatch({ type: "UPDATE_MESSAGE", id: "m", content: "Second" });
    expect(error).toHaveBeenCalledTimes(1);
    unsubscribe();
    initial.dispatch({ type: "DELETE_MESSAGE", id: "m" });
    expect(received).toEqual(["Second"]);
  } finally {
    stop();
    unsubscribe();
    error.mockRestore();
    useChatStore.setState(initial, true);
  }
});

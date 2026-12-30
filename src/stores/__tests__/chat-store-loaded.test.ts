import { expect, it } from "vitest";

// Imported here, not in the test: the whole chat store takes seconds to load,
// and that would count against the test's own time limit.
import "@/stores/chat-store";
import { isChatStoreLoaded } from "@/stores/chat-store-loaded";

it("is marked by importing the chat store", () => {
  expect(isChatStoreLoaded()).toBe(true);
});

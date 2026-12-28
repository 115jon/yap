// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useChatStore } from "@/stores/chat-store";
import type { Message } from "@/lib/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import MessageItem from "../MessageItem";
import { PinModal } from "../PinModal";
import { PinnedMessagesSidebar } from "../PinnedMessagesSidebar";
import ThreadSidebar from "../ThreadSidebar";
import { useChatArea } from "../useChatArea";

const { apiGet, apiPut } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
}));
vi.mock("@/lib/api-client", () => ({
  apiGet,
  apiPut,
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPatch: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => new Promise(() => {})),
}));

const pinned: Message = {
  id: "pinned",
  channel_id: "c",
  author_id: "other",
  author: { id: "other", username: "Other" },
  content: "Keep this",
  is_pinned: true,
  created_at: "2026-01-01T00:00:00Z",
  reply_to_id: "root",
};
const root = { ...pinned, id: "root", content: "Root", is_pinned: false };
const initial = useChatStore.getState();
type Surface = "channel" | "thread" | "pins";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  apiPut.mockResolvedValue({});
  apiGet.mockImplementation((url: string) =>
    url.includes("/thread?")
      ? Promise.resolve({ root, replies: [pinned] })
      : new Promise(() => {}),
  );
});
afterEach(() => {
  cleanup();
  useChatStore.setState(initial, true);
  vi.resetAllMocks();
});

/** One surface over the real hook and the real confirm dialog, as ChatArea. */
function Area({ surface }: { surface: Surface }) {
  const area = useChatArea({ channelId: "c" });
  const { pinModal, handleUnpin, confirmPinAction, setLocalState } = area;
  return (
    <TooltipProvider>
      {surface === "channel" && (
        <MessageItem
          message={pinned}
          showHeader
          canPin
          onReply={vi.fn()}
          onPin={vi.fn()}
          onUnpin={handleUnpin}
          onJump={vi.fn()}
        />
      )}
      {surface === "thread" && (
        <ThreadSidebar
          channelId="c"
          rootMessageId="root"
          canPin
          onReply={vi.fn()}
          onPin={vi.fn()}
          onUnpin={handleUnpin}
          onJump={vi.fn()}
          onClose={vi.fn()}
          forceMode="dock"
        />
      )}
      {surface === "pins" && (
        <PinnedMessagesSidebar
          open
          isLoading={false}
          messages={[pinned]}
          onClose={vi.fn()}
          onJumpToMessage={vi.fn()}
          onUnpin={handleUnpin}
          canUnpin
          forceMode="dock"
        />
      )}
      {pinModal.message ? (
        <PinModal
          isOpen={pinModal.isOpen}
          onClose={() =>
            setLocalState({ pinModal: { ...pinModal, isOpen: false } })
          }
          onConfirm={confirmPinAction}
          message={pinModal.message}
          mode={pinModal.mode}
          channelName="general"
        />
      ) : null}
    </TooltipProvider>
  );
}

async function unpin(surface: Surface, pinsLoaded: boolean, shiftKey = false) {
  useChatStore.setState({
    // A thread reply can be outside both the channel's page and its pins.
    messages: surface === "channel" ? [pinned] : [],
    pinnedMessages: pinsLoaded ? [pinned] : [],
    pinsLoadedFor: pinsLoaded ? "c" : null,
  });
  render(<Area surface={surface} />);
  await act(async () => {});
  if (surface === "pins") {
    fireEvent.click(
      screen.getByRole("button", { name: /^Unpin message from Other/ }),
      { shiftKey },
    );
    return;
  }
  if (shiftKey) fireEvent.keyDown(window, { key: "Shift", shiftKey });
  fireEvent.contextMenu(screen.getByText("Keep this"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin message" }), {
    shiftKey,
  });
  if (shiftKey) fireEvent.keyUp(window, { key: "Shift" });
}
const request = [
  "/api/channels/c/pins",
  { message_id: "pinned", pinned: false },
];

const cases = [
  ["channel", false],
  ["channel", true],
  ["thread", false],
  ["thread", true],
  // The pins panel only has rows once its list is loaded.
  ["pins", true],
] as const;
it.each(cases)(
  "asks before unpinning from the %s (pins loaded: %s)",
  async (surface, pinsLoaded) => {
    await unpin(surface, pinsLoaded);
    const dialog = screen.getByRole("dialog", { name: "Unpin message" });
    expect(within(dialog).getByText("Keep this")).toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unpin" }));
    await act(async () => {});
    expect(apiPut.mock.calls).toEqual([request]);
  },
);
it.each(cases)(
  "sends nothing when an unpin from the %s is cancelled (pins loaded: %s)",
  async (surface, pinsLoaded) => {
    await unpin(surface, pinsLoaded);
    const dialog = screen.getByRole("dialog", { name: "Unpin message" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(apiPut).not.toHaveBeenCalled();
  },
);
it.each(["channel", "thread", "pins"] as const)(
  "skips the question with Shift from the %s",
  async (surface) => {
    await unpin(surface, surface === "pins", true);
    await act(async () => {});
    expect(screen.queryByRole("dialog", { name: "Unpin message" })).toBeNull();
    expect(apiPut.mock.calls).toEqual([request]);
  },
);

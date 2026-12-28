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
import { resetAuthStateForTests } from "@/lib/auth-state";
import { useChatStore } from "@/stores/chat-store";
import type { Message } from "@/lib/types";
import { toast } from "@/components/ui/toast";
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
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

/** One surface over the real hook and the real confirm dialog, as ChatArea. */
function Area({
  surface,
  channelId = "c",
  message = pinned,
}: {
  surface: Surface;
  channelId?: string | null;
  message?: Message;
}) {
  const area = useChatArea({ channelId });
  const { pinModal, handlePin, handleUnpin, confirmPinAction, setLocalState } =
    area;
  return (
    <TooltipProvider>
      {surface === "channel" && (
        <MessageItem
          message={message}
          showHeader
          canPin
          onReply={vi.fn()}
          onPin={handlePin}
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

const button = (name: string) =>
  within(screen.getByRole("dialog")).getByRole("button", { name });
const pinIds = () =>
  useChatStore.getState().pinnedMessages.map((message) => message.id);
const refusal = (status: number) =>
  Object.assign(new Error("Refused"), { status });

it.each([
  ["pin", "d"],
  ["unpin", "d"],
  ["unpin", null],
])(
  "closes the %s dialog when the channel changes to %s",
  async (mode, next) => {
    const message = { ...pinned, is_pinned: mode === "unpin" };
    useChatStore.setState({ activeChannelId: "c", messages: [message] });
    const view = render(<Area surface="channel" message={message} />);
    await act(async () => {});
    fireEvent.contextMenu(screen.getByText("Keep this"));
    fireEvent.click(screen.getByRole("menuitem", { name: /in message$/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    view.rerender(<Area surface="pins" channelId={next} message={message} />);
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiPut).not.toHaveBeenCalled();
  },
);
it.each(["fails", "finds the message deleted"])(
  "restores the pin of a thread reply only while it exists: the unpin %s",
  async (outcome) => {
    const error = vi.spyOn(toast, "error");
    const at = (id: string, day: number) => ({
      ...pinned,
      id,
      created_at: `2026-01-0${day}T00:00:00Z`,
    });
    const list = [at("newer", 3), at("pinned", 2), at("older", 1)];
    useChatStore.setState({
      activeChannelId: "c",
      messages: [],
      pinnedMessages: list,
      pinnedMessagesByChannelId: { c: list },
      pinsLoadedFor: "c",
    });
    let refuse!: (reason: Error) => void;
    apiPut.mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = reject)),
    );
    apiGet.mockResolvedValue({ root, replies: [list[1]] });
    render(<Area surface="thread" />);
    fireEvent.contextMenu(await screen.findByText("Keep this"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin message" }));
    fireEvent.click(button("Unpin"));
    expect(pinIds()).toEqual(["newer", "older"]);
    await act(async () => refuse(refusal(outcome === "fails" ? 500 : 404)));
    if (outcome === "fails") {
      expect(pinIds()).toEqual(["newer", "pinned", "older"]);
      expect(error.mock.calls).toEqual([
        [
          "Unable to unpin this message. Try again in a moment.",
          { id: "pin-pinned", account: true },
        ],
      ]);
    } else {
      expect(pinIds()).toEqual(["newer", "older"]);
      expect(error).not.toHaveBeenCalled();
    }
  },
);
it.each([
  [500, "Unable to pin this message. Try again in a moment."],
  [400, "This channel already has 50 pinned messages. Unpin one first."],
])("takes a refused pin back and says why (%s)", async (status, text) => {
  const error = vi.spyOn(toast, "error");
  const message = { ...pinned, is_pinned: false };
  useChatStore.setState({
    activeChannelId: "c",
    // Not in the loaded page: the pins list still gets the whole row.
    messages: [],
    pinnedMessages: [],
    pinsLoadedFor: "c",
  });
  let refuse!: (reason: Error) => void;
  apiPut.mockImplementationOnce(
    () => new Promise((_, reject) => (refuse = reject)),
  );
  render(<Area surface="channel" message={message} />);
  await act(async () => {});
  fireEvent.contextMenu(screen.getByText("Keep this"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Pin message" }));
  fireEvent.click(button("Pin"));
  expect(pinIds()).toEqual(["pinned"]);
  await act(async () => refuse(refusal(status)));
  expect(pinIds()).toEqual([]);
  expect(apiPut).toHaveBeenCalledTimes(1);
  expect(error.mock.calls).toEqual([
    [text, { id: "pin-pinned", account: true }],
  ]);
});
it("keeps the dialog open when a failed opening recovers", async () => {
  useChatStore.setState({ activeChannelId: "c", messages: [] });
  apiGet.mockImplementation((url: string) =>
    url.includes("/thread?")
      ? Promise.resolve({ root, replies: [pinned] })
      : Promise.reject(refusal(500)),
  );
  render(<Area surface="thread" />);
  fireEvent.contextMenu(await screen.findByText("Keep this"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin message" }));
  await act(async () =>
    useChatStore.setState({ messagesLoadedByChannelId: { c: true } }),
  );
  fireEvent.click(button("Unpin"));
  await act(async () => {});
  // Opening the channel also saves its read state.
  expect(apiPut.mock.calls).toContainEqual(request);
});
it("sends no pin for a message someone pinned meanwhile", async () => {
  const message = { ...pinned, is_pinned: false };
  useChatStore.setState({ activeChannelId: "c", messages: [message] });
  render(<Area surface="channel" message={message} />);
  await act(async () => {});
  fireEvent.contextMenu(screen.getByText("Keep this"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Pin message" }));
  act(() =>
    useChatStore.getState().dispatch({
      type: "PIN_MESSAGE",
      messageId: "pinned",
      pinned: true,
      fullMessage: pinned,
    }),
  );
  fireEvent.click(button("Pin"));
  await act(async () => {});
  expect(apiPut).not.toHaveBeenCalled();
  expect(pinIds()).toEqual(["pinned"]);
});
it.each([
  ["someone pinned it", "pin", ["pinned"]],
  ["it was deleted", "unpin", []],
  ["the account changed", "unpin", []],
])("puts nothing back when %s during the %s", async (event, mode, left) => {
  const error = vi.spyOn(toast, "error");
  const message = { ...pinned, is_pinned: mode === "unpin" };
  const { dispatch, actions } = useChatStore.getState();
  useChatStore.setState({
    activeChannelId: "c",
    messages: [message],
    pinsLoadedFor: "c",
  });
  let refuse!: (reason: Error) => void;
  apiPut.mockImplementationOnce(
    () => new Promise((_, reject) => (refuse = reject)),
  );
  const done = (mode === "pin" ? actions.pinMessage : actions.unpinMessage)(
    "c",
    message,
  );
  if (event === "someone pinned it") {
    dispatch({
      type: "PIN_MESSAGE",
      messageId: "pinned",
      pinned: true,
      fullMessage: pinned,
    });
  } else if (event === "it was deleted") {
    dispatch({ type: "DELETE_MESSAGE", id: "pinned" });
  } else {
    resetAuthStateForTests();
  }
  refuse(refusal(mode === "pin" ? 400 : 500));
  await done;
  expect(pinIds()).toEqual(left);
  expect(error).not.toHaveBeenCalled();
});

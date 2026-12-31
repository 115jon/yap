// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useChatStore } from "@/stores/chat-store";
import { useCallStore } from "@/stores/useCallStore";
import { IncomingCallModal } from "../IncomingCallModal";

vi.mock("@/lib/voice/prewarm-audio-context", () => ({
  disposePrewarmedAudioContext: vi.fn(),
  prewarmAudioContext: vi.fn(),
}));

const sendCallAccept = vi.fn();
const sendCallDecline = vi.fn();
const escaped = vi.fn();
vi.mock("@/lib/sounds", () => ({
  playRingStop: vi.fn(),
  resumeSoundContext: vi.fn(),
}));
const before = useChatStore.getState();

/** Long enough for a dialog layer to listen for clicks outside it. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
/** Long enough for the announcement. */
const announced = () => act(() => new Promise((done) => setTimeout(done, 150)));
async function ring(callId = "call-1") {
  act(() =>
    useCallStore.setState({
      status: "ringing_incoming",
      callId,
      channelId: "dm-1",
      remoteUser: { id: "u-1", username: "caller", display_name: "Caller" },
    }),
  );
  await waitFor(() => expect(card()).toBeVisible());
  await settle();
}
const hangUp = () =>
  act(() =>
    useCallStore.setState({ status: "idle", callId: null, remoteUser: null }),
  );
const card = () => screen.getByRole("dialog", { name: "Caller" });
const noCard = () =>
  waitFor(() =>
    expect(
      document.querySelector('[data-incoming-call][data-state="open"]'),
    ).toBeNull(),
  );
const focused = () => document.activeElement as HTMLElement;
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const key = (name: string) => screen.getByRole("button", { name });

function Search({ modal }: { modal: boolean }) {
  const [open, setOpen] = useState(false);
  const name = modal ? "search" : "picker";
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open {name}
      </button>
      <Dialog open={open} onOpenChange={setOpen} modal={modal}>
        <DialogContent>
          <DialogTitle>Search</DialogTitle>
          <input aria-label="Query" />
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("an incoming call and the keyboard", () => {
  beforeEach(() => {
    for (const spy of [sendCallAccept, sendCallDecline, escaped])
      spy.mockClear();
    useChatStore.setState({
      activeChannelId: "elsewhere",
      gateway: { ...before.gateway, sendCallAccept, sendCallDecline },
    });
    render(
      <>
        <textarea
          aria-label="Message"
          onKeyDown={(event) => {
            if (event.key === "Escape") escaped(event.defaultPrevented);
          }}
        />
        <p>A message</p>
        <Search modal />
        <Search modal={false} />
        <DropdownMenu>
          <DropdownMenuTrigger>Options</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Copy</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <IncomingCallModal />
      </>,
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    hangUp();
    cleanup();
    useChatStore.setState(before, true);
  });
  const nothingSent = () => {
    expect(sendCallAccept).not.toHaveBeenCalled();
    expect(sendCallDecline).not.toHaveBeenCalled();
  };

  it("leaves the text to someone who is typing", async () => {
    const user = userEvent.setup();
    await user.click(box());
    await user.keyboard("hello ");
    await ring();
    await user.keyboard("there you{Enter}");
    expect(box()).toHaveFocus();
    expect(box()).toHaveValue("hello there you\n");
    nothingSent();
  });

  it("leaves the focus on a button", async () => {
    key("Open search").focus();
    await ring();
    expect(key("Open search")).toHaveFocus();
  });

  it("leaves an open menu alone, and Escape to it", async () => {
    const user = userEvent.setup();
    await user.click(key("Options"));
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(menu).toContainElement(focused()));
    await ring();
    expect(menu).toContainElement(focused());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    nothingSent();
  });

  it("behaves the same for a second call", async () => {
    const user = userEvent.setup();
    await ring();
    hangUp();
    await noCard();
    await user.click(box());
    await ring("call-2");
    await user.keyboard("hi there{Enter}");
    expect(box()).toHaveValue("hi there\n");
    hangUp();
    await noCard();
    act(() => box().blur());
    await ring("call-3");
    expect(card()).toHaveFocus();
    nothingSent();
  });

  it("takes a free focus, and no single key answers", async () => {
    const user = userEvent.setup();
    expect(document.body).toHaveFocus();
    await ring();
    expect(card()).toHaveFocus();
    await user.keyboard(" {Enter}");
    nothingSent();
    expect(card()).toBeVisible();
  });

  it("rings on after a click elsewhere", async () => {
    const user = userEvent.setup();
    await ring();
    await user.click(screen.getByText("A message"));
    await user.click(box());
    await user.pointer({ keys: "[TouchA]", target: box() });
    await settle();
    nothingSent();
    expect(card()).toBeVisible();
  });

  it("rings on when the focus moves elsewhere", async () => {
    await ring();
    act(() => key("Accept").focus());
    act(() => box().focus());
    await settle();
    nothingSent();
    expect(card()).toBeVisible();
  });

  it("leaves Escape to the text box", async () => {
    const user = userEvent.setup();
    box().focus();
    await ring();
    act(() => box().focus());
    await user.keyboard("{Escape}");
    expect(escaped).toHaveBeenCalledExactlyOnceWith(false);
    nothingSent();
    expect(card()).toBeVisible();
  });

  it("leaves Escape to a dialog that was open before", async () => {
    const user = userEvent.setup();
    await user.click(key("Open search"));
    const query = await screen.findByLabelText("Query");
    act(() => query.focus());
    await ring();
    act(() => query.focus());
    expect(query).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByLabelText("Query")).toBeNull());
    nothingSent();
  });

  it("reaches the card with F8, and only while it rings", async () => {
    const user = userEvent.setup();
    await user.click(box());
    await user.keyboard("{F8}");
    expect(box()).toHaveFocus();
    await ring();
    act(() => box().focus());
    await user.keyboard("{Control>}{F8}{/Control}");
    expect(box()).toHaveFocus();
    await user.keyboard("{F8}");
    expect(card()).toHaveFocus();
    nothingSent();
    await user.tab();
    expect(key("Decline")).toHaveFocus();
    await user.tab();
    expect(key("Accept")).toHaveFocus();
    hangUp();
    await noCard();
    await waitFor(() => expect(box()).toHaveFocus());
    nothingSent();
  });

  it("reaches the card with F8 over an open dialog", async () => {
    const user = userEvent.setup();
    await user.click(key("Open search"));
    const query = await screen.findByLabelText("Query");
    await ring();
    act(() => query.focus());
    await user.keyboard("{F8}");
    await settle();
    expect(card()).toHaveFocus();
    nothingSent();
  });

  it.each(["Open search", "Open picker"])(
    "reaches the card with F8 over what opened while it rang (%s)",
    async (opener) => {
      const user = userEvent.setup();
      act(() => box().focus());
      await ring();
      act(() => key(opener).click());
      const query = await screen.findByLabelText("Query");
      await waitFor(() =>
        expect(query.closest("[role=dialog]")).toContainElement(focused()),
      );
      expect(card()).toBeVisible();
      await user.keyboard("{F8}");
      await settle();
      expect(card()).toHaveFocus();
      expect(screen.getByLabelText("Query")).toBeInTheDocument();
      await user.tab();
      expect(key("Decline")).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(sendCallDecline).toHaveBeenCalledExactlyOnceWith("call-1");
      expect(screen.getByLabelText("Query")).toBeInTheDocument();
    },
  );

  it("leaves a dialog open that is under the card", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(key("Open search"));
    await screen.findByLabelText("Query");
    await ring();
    await user.click(key("Decline"));
    await settle();
    expect(screen.getByLabelText("Query")).toBeInTheDocument();
    expect(sendCallDecline).toHaveBeenCalledOnce();
  });

  it("gives the focus back only when it still has it", async () => {
    const user = userEvent.setup();
    await user.click(box());
    await ring();
    await user.keyboard("{F8}");
    expect(card()).toHaveFocus();
    await user.click(screen.getByText("A message"));
    hangUp();
    await noCard();
    await settle();
    expect(box()).not.toHaveFocus();
  });

  it("tells screen readers once who calls", async () => {
    const text = "Incoming call from Caller. Press F8 to answer or decline.";
    act(() => box().focus());
    await ring();
    await announced();
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    // The conversation with the caller hides the card, another shows it.
    act(() => useChatStore.setState({ activeChannelId: "dm-1" }));
    await noCard();
    act(() => useChatStore.setState({ activeChannelId: "elsewhere" }));
    await announced();
    expect(card()).toBeVisible();
    expect(screen.queryByText(text)).toBeNull();
  });

  it("leaves the telling to the card when that has the focus", async () => {
    await ring();
    await announced();
    expect(card()).toHaveFocus();
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("is told under a dialog, too", async () => {
    const user = userEvent.setup();
    await user.click(key("Open search"));
    await screen.findByLabelText("Query");
    await ring();
    await announced();
    expect(screen.getByRole("alert")).toHaveTextContent("Incoming call");
  });

  it("names no key on a touch screen", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: coarse)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    act(() => box().focus());
    await ring();
    await announced();
    expect(screen.getByRole("alert").textContent).toBe(
      "Incoming call from Caller.",
    );
  });

  it("declines once with Escape inside the card", async () => {
    const user = userEvent.setup();
    await ring();
    act(() => key("Accept").focus());
    await user.keyboard("{Escape}{Escape}");
    expect(sendCallDecline).toHaveBeenCalledExactlyOnceWith("call-1");
  });

  it("declines with F8 and Escape, not with Escape alone", async () => {
    const user = userEvent.setup();
    await ring();
    expect(card()).toHaveFocus();
    await user.keyboard("{Escape}");
    nothingSent();
    await user.keyboard("{F8}{Escape}");
    expect(sendCallDecline).toHaveBeenCalledExactlyOnceWith("call-1");
  });

  it("declines once with two clicks", async () => {
    const user = userEvent.setup();
    await ring();
    await user.dblClick(key("Decline"));
    expect(sendCallDecline).toHaveBeenCalledOnce();
  });

  it.each(["Accept", "Decline"])("answers once with %s", async (name) => {
    const user = userEvent.setup();
    await ring();
    await user.click(key(name));
    const [sent, other] =
      name === "Accept"
        ? [sendCallAccept, sendCallDecline]
        : [sendCallDecline, sendCallAccept];
    expect(sent).toHaveBeenCalledExactlyOnceWith("call-1");
    expect(other).not.toHaveBeenCalled();
  });

  it.each([
    ["Decline", 1],
    ["Accept", 2],
  ])("answers with Tab and Enter (%s)", async (name, tabs) => {
    const user = userEvent.setup();
    await ring();
    act(() => card().focus());
    for (let i = 0; i < tabs; i++) await user.tab();
    expect(key(name)).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(sendCallDecline).toHaveBeenCalledTimes(name === "Decline" ? 1 : 0);
    expect(sendCallAccept).toHaveBeenCalledTimes(name === "Accept" ? 1 : 0);
  });

  it("closes without a word when the caller hangs up", async () => {
    await ring();
    hangUp();
    await noCard();
    nothingSent();
  });
});

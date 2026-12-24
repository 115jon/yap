// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiGet,
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPut: vi.fn(() => new Promise(() => {})),
}));

// The list, reduced to what this file asks of it.
type List = {
  endSpace?: boolean;
  initialScrollMessageId?: string | null;
  onJump: (messageId: string) => void;
  onLoadAfter?: () => void;
  onLoadMore: () => void;
};
vi.mock("../VirtualMessageList", () => ({
  default: ({
    endSpace,
    initialScrollMessageId,
    onJump,
    onLoadAfter,
    onLoadMore,
  }: List) => (
    <div data-message-scroller data-testid="list">
      <p>Opens at: {initialScrollMessageId}</p>
      <p>End space: {endSpace ? "yes" : "no"}</p>
      <button type="button" onClick={() => onJump("m-old")}>
        Jump to a reply
      </button>
      <button type="button" onClick={() => onJump("m-gone")}>
        Jump to a lost reply
      </button>
      <button type="button" onClick={() => onJump("m-new")}>
        Jump to a loaded reply
      </button>
      <button type="button" onClick={() => onLoadAfter?.()}>
        Scroll to the end
      </button>
      <button type="button" onClick={() => onLoadMore()}>
        Scroll to the start
      </button>
    </div>
  ),
}));
vi.mock("../MessageInput", () => ({
  default: () => null,
  ComposerReadOnly: () => null,
}));
vi.mock("../ChatHeader", () => ({ ChatHeader: () => null }));

import { toast, Toaster } from "@/components/ui/toast";
import { useChatStore } from "@/stores/chat-store";
import ChatArea from "../ChatArea";
import { clearJumpToast } from "../jumpToast";
import { modRoles, seedServer } from "./member-removal-fixture";

const initialState = useChatStore.getState();

afterEach(() => {
  cleanup();
  useChatStore.setState(initialState, true);
});

const message = (id: string, minute: number) => ({
  id,
  channel_id: "c-1",
  author_id: "u-lower",
  content: id,
  is_pinned: false,
  created_at: `2026-01-01T00:0${minute}:00.000Z`,
});

/** The row's live region, and the box that places "Jump to present". */
const row = () =>
  screen.getByText("Couldn't load messages.").closest('[role="status"]');
const jumpBox = () =>
  screen.getByRole("button", { name: "Jump to present" }).parentElement;

describe('chat: the focus after "Try again"', () => {
  it.each([
    ["newer", "after=", "Scroll to the end"],
    ["older", "before=", "Scroll to the start"],
  ])("goes to the list with the row of %s messages", async (_, part, edge) => {
    let answers = false;
    apiGet.mockImplementation((url: string) => {
      if (url.includes("around=")) {
        return Promise.resolve({
          messages: [message("m-old", 1)],
          hasMoreBefore: true,
          hasMoreAfter: true,
        });
      }
      if (!url.includes(part)) return new Promise(() => {});
      if (!answers) return Promise.reject(new Error("offline"));
      return Promise.resolve({
        messages: [message("m-more", 2)],
        hasMoreBefore: false,
        hasMoreAfter: false,
      });
    });
    seedServer(modRoles);
    useChatStore.setState({ activeChannelId: "c-1" });
    render(
      <ChatArea
        channelId="c-1"
        channelName="general"
        serverId="s-1"
        showMembers={false}
        onMenuClick={vi.fn()}
      />,
    );
    const list = screen.getByTestId("list");

    fireEvent.click(screen.getByRole("button", { name: "Jump to a reply" }));
    await screen.findByRole("button", { name: "Jump to present" });
    fireEvent.click(screen.getByRole("button", { name: edge }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    // A click in the list is left as it was.
    expect(list.hasAttribute("tabindex")).toBe(false);

    answers = true;
    retry.focus();
    await act(async () => void fireEvent.click(retry));
    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(list.getAttribute("tabindex")).toBe("-1");

    // Focusable for no longer than it holds the focus.
    await act(async () =>
      screen.getByRole("button", { name: "Jump to a reply" }).focus(),
    );
    expect(list.hasAttribute("tabindex")).toBe(false);
  });
});

describe('chat: "Jump to present" from the keyboard', () => {
  it("hands the focus to the list as the button goes", async () => {
    let atPresent = false;
    apiGet.mockImplementation((url: string) => {
      if (url.includes("around=")) {
        return Promise.resolve({
          messages: [message("m-old", 1)],
          hasMoreBefore: true,
          hasMoreAfter: true,
        });
      }
      if (!atPresent || !url.includes("/messages?")) {
        return new Promise(() => {});
      }
      return Promise.resolve({
        messages: [message("m-new", 2)],
        hasMoreBefore: true,
      });
    });
    seedServer(modRoles);
    useChatStore.setState({ activeChannelId: "c-1" });
    render(
      <ChatArea
        channelId="c-1"
        channelName="general"
        serverId="s-1"
        showMembers={false}
        onMenuClick={vi.fn()}
      />,
    );
    const list = screen.getByTestId("list");

    fireEvent.click(screen.getByRole("button", { name: "Jump to a reply" }));
    const jump = await screen.findByRole("button", {
      name: "Jump to present",
    });
    atPresent = true;
    jump.focus();
    await act(async () => void fireEvent.click(jump));
    await waitFor(() => expect(jump.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(list));
  });
});

describe("chat: an opening that fails with a jump pending", () => {
  it("leaves it to the row, whose retry ends at the target", async () => {
    const said = vi.spyOn(toast, "error");
    onTestFinished(() => said.mockRestore());
    let answers = false;
    apiGet.mockImplementation((url: string) => {
      if (url.includes("around=")) {
        return Promise.resolve({
          messages: [message("m-old", 1)],
          hasMoreBefore: false,
          hasMoreAfter: true,
        });
      }
      if (!url.includes("/messages?")) return new Promise(() => {});
      if (!answers) return Promise.reject(new Error("offline"));
      return Promise.resolve({
        messages: [message("m-new", 2)],
        hasMoreBefore: true,
      });
    });
    seedServer(modRoles);
    useChatStore.setState({ activeChannelId: "c-1" });
    render(
      <ChatArea
        channelId="c-1"
        channelName="general"
        serverId="s-1"
        showMembers={false}
        onMenuClick={vi.fn()}
        jumpToMessageId="m-old"
        onJumped={vi.fn()}
      />,
    );

    await screen.findByText("Couldn't load messages.");
    expect(said).not.toHaveBeenCalled();

    answers = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Opens at: m-old");
    expect(screen.queryByText("Couldn't load messages.")).toBeNull();
    expect(said).not.toHaveBeenCalled();
  });
});

describe("chat: a failed load of newer messages", () => {
  it("lies on the bottom edge, with the list and the jump clear of it", async () => {
    let newerAnswers = false;
    apiGet.mockImplementation((url: string) => {
      if (url.includes("around=")) {
        return Promise.resolve({
          messages: [message("m-old", 1)],
          hasMoreBefore: true,
          hasMoreAfter: true,
        });
      }
      if (!url.includes("after=")) return new Promise(() => {});
      if (!newerAnswers) return Promise.reject(new Error("offline"));
      return Promise.resolve({
        messages: [message("m-new", 2)],
        hasMoreAfter: false,
      });
    });
    seedServer(modRoles);
    useChatStore.setState({ activeChannelId: "c-1" });
    render(
      <ChatArea
        channelId="c-1"
        channelName="general"
        serverId="s-1"
        showMembers={false}
        onMenuClick={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Jump to a reply" }));
    await waitFor(() => expect(jumpBox()).toHaveClass("bottom-2"));
    screen.getByText("End space: no");

    fireEvent.click(screen.getByRole("button", { name: "Scroll to the end" }));
    await screen.findByText("Couldn't load messages.");
    expect(row()).toHaveClass("bottom-0");
    expect(jumpBox()).toHaveClass("bottom-12");
    expect(jumpBox()).not.toHaveClass("bottom-2");
    screen.getByText("End space: yes");

    newerAnswers = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("End space: no");
    expect(screen.queryByText("Couldn't load messages.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Jump to present" }),
    ).toBeNull();
  });
});

describe("chat: the toast of a failed jump", () => {
  afterEach(() => {
    clearJumpToast();
    toast.dismiss();
  });

  const said = "Couldn't jump to that message.";
  const page = (id: string, minute: number) => ({
    messages: [message(id, minute)],
    hasMoreBefore: true,
    hasMoreAfter: true,
  });
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const gone = () => waitFor(() => expect(screen.queryByText(said)).toBeNull());

  type Answer = (url: string) => Promise<ReturnType<typeof page>>;

  /** The chat of c-1 at its newest message, with a toaster beside it. */
  async function opened(
    around: Answer,
    messages: Answer = async () => page("m-new", 2),
  ) {
    apiGet.mockImplementation((url: string) => {
      if (url.includes("around=")) return around(url);
      if (url.includes("/messages?")) return messages(url);
      return new Promise(() => {});
    });
    seedServer(modRoles);
    useChatStore.setState({ activeChannelId: "c-1" });
    const chat = (channelId: string, jumpToMessageId?: string) => (
      <>
        <ChatArea
          channelId={channelId}
          channelName="general"
          serverId="s-1"
          showMembers={false}
          onMenuClick={vi.fn()}
          jumpToMessageId={jumpToMessageId}
          onJumped={vi.fn()}
        />
        <Toaster />
      </>
    );
    const view = render(chat("c-1"));
    await waitFor(() =>
      expect(useChatStore.getState().messages).toHaveLength(1),
    );
    return { view, chat };
  }

  const offline = () => Promise.reject(new Error("offline"));
  const unanswered = () => new Promise<never>(() => {});

  it("goes as the reader asks for another jump", async () => {
    let answer: Answer = offline;
    await opened((url) => answer(url));

    click("Jump to a reply");
    await screen.findByText(said);
    answer = unanswered;
    click("Jump to a lost reply");

    await gone();
  });

  it("goes with a jump within the loaded messages", async () => {
    await opened(offline);

    click("Jump to a reply");
    await screen.findByText(said);
    click("Jump to a loaded reply");

    await gone();
  });

  it("goes with a jump to the present", async () => {
    await opened((url) =>
      url.includes("m-old") ? Promise.resolve(page("m-old", 1)) : offline(),
    );
    click("Jump to a reply");
    await screen.findByRole("button", { name: "Jump to present" });
    click("Jump to a lost reply");
    await screen.findByText(said);

    click("Jump to present");

    await gone();
  });

  it("goes with a jump from another channel", async () => {
    // The target is among the newest there, so nothing else is asked for.
    const { view, chat } = await opened(offline, async (url) =>
      url.includes("c-2") ? page("m-far", 3) : page("m-new", 2),
    );
    click("Jump to a reply");
    await screen.findByText(said);

    act(() => useChatStore.setState({ activeChannelId: "c-2" }));
    view.rerender(chat("c-2", "m-far"));

    await screen.findByText("Opens at: m-far");
    await gone();
  });
});

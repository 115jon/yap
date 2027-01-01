// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountSignal,
  AUTH_STORAGE_KEY,
  resetAuthStateForTests,
} from "@/lib/auth-state";
import type { ChatAction } from "@/lib/chat-reducer";
import type { Message } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import {
  clearDrafts,
  keepEdit,
  readDraft,
  updateDraft,
} from "@/stores/composer-drafts";
import MessageItem from "../MessageItem";

const { apiPatch, toastError } = vi.hoisted(() => ({
  apiPatch: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/components/ui/toast", async (original) => {
  const real = await original<typeof import("@/components/ui/toast")>();
  return { ...real, toast: Object.assign(vi.fn(), { error: toastError }) };
});
vi.mock("@/lib/api-client", () => ({
  apiGet: vi.fn(() => new Promise(() => {})),
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPut: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => Promise.resolve()),
  apiPatch,
}));

const said = (id: string, channel_id: string, content: string) =>
  ({
    id,
    channel_id,
    author_id: "me",
    author: { id: "me", username: "me" },
    content,
    content_revision: 1,
    is_pinned: false,
    created_at: "2026-01-01T00:00:00Z",
  }) as unknown as Message;
const byChannel = {
  "c-1": [said("m-1", "c-1", "First"), said("m-2", "c-1", "Second")],
  "c-2": [said("m-3", "c-2", "Elsewhere")],
};

const initial = useChatStore.getState();
const dispatch = (action: ChatAction) =>
  act(async () => useChatStore.getState().dispatch(action));

/** A row as the list (`message-`) or the open thread (`thread-root-`) has it. */
const row = (message: Message, prefix = "message-") => (
  <MessageItem
    key={prefix + message.id}
    id={prefix + message.id}
    message={message}
    currentUserId="me"
    showHeader
    canPin={false}
    onReply={vi.fn()}
    onPin={vi.fn()}
    onUnpin={vi.fn()}
    onJump={vi.fn()}
  />
);
function Chat({ thread }: { thread?: string }) {
  const messages = useChatStore((s) => s.messages);
  const root = messages.find(({ id }) => id === thread);
  return (
    <>
      {messages.map((message) => row(message))}
      {root && row(root, "thread-root-")}
      <textarea aria-label="Message box" />
    </>
  );
}
const show = (
  channelId: keyof typeof byChannel,
  messages = byChannel[channelId],
) =>
  act(async () =>
    useChatStore.setState({ activeChannelId: channelId, messages }),
  );
const editor = () =>
  screen.queryByRole("textbox", {
    name: "Edit message",
  }) as HTMLTextAreaElement | null;
const openEditOn = (el: HTMLElement) => {
  fireEvent.contextMenu(el);
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit message" }));
};
const openEdit = (text: string) => openEditOn(screen.getByText(text));
/** The nth row that still shows the first message's text. */
const openEditIn = (nth: number) =>
  openEditOn(screen.getAllByText("First")[nth]!);
const type = (value: string) =>
  fireEvent.change(editor()!, { target: { value } });
const awayAndBack = async (messages?: Message[]) => {
  await show("c-2");
  expect(editor()).toBeNull();
  await show("c-1", messages);
};

beforeEach(async () => {
  apiPatch.mockReset().mockResolvedValue({});
  toastError.mockReset();
  await show("c-1");
});
afterEach(() => {
  cleanup();
  act(clearDrafts);
  localStorage.clear();
  resetAuthStateForTests();
  useChatStore.setState(initial, true);
});

describe("an edit in progress", () => {
  it("is still open with its text after a look at another channel", async () => {
    render(<Chat />);
    openEdit("First");
    type("First, and more");
    await awayAndBack();
    expect(editor()).toHaveValue("First, and more");
    expect(screen.getByText("Second")).toBeInTheDocument();
    expect(apiPatch).not.toHaveBeenCalled();

    fireEvent.keyDown(editor()!, { key: "Enter" });
    expect(apiPatch).toHaveBeenCalledExactlyOnceWith(
      "/api/channels/c-1/messages",
      { message_id: "m-1", content: "First, and more" },
    );
  });

  it("two at once: each keeps its own", async () => {
    render(<Chat />);
    openEdit("First");
    type("one");
    openEdit("Second");
    fireEvent.change(screen.getByDisplayValue("Second"), {
      target: { value: "two" },
    });
    await awayAndBack();
    expect(
      screen
        .getAllByRole("textbox", { name: "Edit message" })
        .map((el) => (el as HTMLTextAreaElement).value),
    ).toEqual(["one", "two"]);
  });

  it("does not take the focus when it comes back", async () => {
    const focused = vi.spyOn(HTMLTextAreaElement.prototype, "focus");
    render(<Chat />);
    openEdit("First");
    expect(editor()).toHaveFocus();
    type("First, and more");
    await show("c-2");
    screen.getByRole("textbox", { name: "Message box" }).focus();
    focused.mockClear();
    await show("c-1");
    expect(editor()).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message box" })).toHaveFocus();
    expect(focused).not.toHaveBeenCalled();
    focused.mockRestore();
  });

  it("the arrow up key goes to it and keeps its text", async () => {
    render(<Chat />);
    openEdit("Second");
    type("Second, and more");
    await awayAndBack();
    act(() => void window.dispatchEvent(new CustomEvent("edit-message-m-2")));
    expect(editor()).toHaveValue("Second, and more");
    expect(editor()).toHaveFocus();
    expect(editor()!.selectionStart).toBe("Second, and more".length);
    // Asked for again while typing in the middle: the caret stays there.
    editor()!.setSelectionRange(2, 2);
    act(() => void window.dispatchEvent(new CustomEvent("edit-message-m-2")));
    expect(editor()!.selectionStart).toBe(2);
  });

  it("the text stays when another device changed the message, and nothing is sent", async () => {
    render(<Chat />);
    openEdit("First");
    type("mine");
    await awayAndBack([
      { ...said("m-1", "c-1", "Theirs"), content_revision: 2 } as Message,
    ]);
    expect(editor()).toHaveValue("mine");
    expect(apiPatch).not.toHaveBeenCalled();
    fireEvent.keyDown(editor()!, { key: "Escape" });
    expect(screen.getByText("Theirs")).toBeInTheDocument();
  });

  it("stays when another message is deleted", async () => {
    render(<Chat />);
    openEdit("First");
    type("First, and more");
    await show("c-2");
    await dispatch({ type: "DELETE_MESSAGE", id: "m-3" } as ChatAction);
    await show("c-1");
    expect(editor()).toHaveValue("First, and more");
  });

  it("is apart from the message box's text", async () => {
    updateDraft("c-1", { value: "a new message" });
    render(<Chat />);
    openEdit("First");
    type("First, and more");
    await awayAndBack();
    expect(readDraft("c-1").value).toBe("a new message");
    fireEvent.keyDown(editor()!, { key: "Escape" });
    expect(readDraft("c-1").value).toBe("a new message");
  });

  it("is kept in memory only", async () => {
    render(<Chat />);
    openEdit("First");
    type("nowhere on disk");
    await awayAndBack();
    expect(editor()).toHaveValue("nowhere on disk");
    expect(
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    ).not.toContain("nowhere on disk");
  });

  it("of a thread's root stays in the place it was typed", async () => {
    const view = render(<Chat />);
    openEdit("First");
    type("in the channel");
    view.rerender(<Chat thread="m-1" />);
    expect(
      screen.getAllByRole("textbox", { name: "Edit message" }),
    ).toHaveLength(1);
    // Nor does the thread's own edit, dropped, take the channel's along.
    openEdit("First");
    fireEvent.keyDown(screen.getByDisplayValue("First"), { key: "Escape" });
    await awayAndBack();
    expect(editor()).toHaveValue("in the channel");
  });
});

it("the list and an open thread each keep their own edit of one message", async () => {
  const view = render(<Chat thread="m-1" />);
  openEditIn(0);
  type("in the channel");
  openEditIn(0);
  fireEvent.change(screen.getByDisplayValue("First"), {
    target: { value: "in the thread" },
  });
  await awayAndBack();
  expect(
    screen
      .getAllByRole("textbox", { name: "Edit message" })
      .map((el) => (el as HTMLTextAreaElement).value),
  ).toEqual(["in the channel", "in the thread"]);
  await dispatch({ type: "DELETE_MESSAGE", id: "m-1" } as ChatAction);
  view.rerender(<Chat thread="m-1" />);
  await awayAndBack();
  expect(editor()).toBeNull();
});

describe("an edit does not come back", () => {
  const gone = async () => {
    await awayAndBack();
    expect(editor()).toBeNull();
  };

  it("after Escape", async () => {
    render(<Chat />);
    openEdit("First");
    type("never mind");
    fireEvent.keyDown(editor()!, { key: "Escape" });
    await gone();
    openEdit("First");
    expect(editor()).toHaveValue("First");
  });

  it("after it is saved", async () => {
    render(<Chat />);
    openEdit("First");
    type("saved");
    await act(async () => void fireEvent.keyDown(editor()!, { key: "Enter" }));
    expect(apiPatch).toHaveBeenCalledOnce();
    await gone();
  });

  it("when nothing was changed, or it was changed back", async () => {
    render(<Chat />);
    openEdit("First");
    await gone();
    openEdit("First");
    type("First!");
    type("First");
    await gone();
  });

  it("when its message is deleted", async () => {
    render(<Chat />);
    openEdit("First");
    type("too late");
    await dispatch({ type: "DELETE_MESSAGE", id: "m-1" } as ChatAction);
    expect(editor()).toBeNull();
    await gone();
  });

  it("for another account", async () => {
    render(<Chat />);
    openEdit("First");
    type("private");
    await show("c-2");
    await act(async () => {
      localStorage.setItem(AUTH_STORAGE_KEY, "not a record");
      accountSignal();
    });
    await show("c-1");
    expect(editor()).toBeNull();
  });
});

describe("a save the server refuses gives the text back", () => {
  /** Saves `text` in the open editor; the answer comes when the test says so. */
  const save = (text: string) => {
    const answer = Promise.withResolvers<object>();
    apiPatch.mockReturnValueOnce(answer.promise);
    type(text);
    fireEvent.keyDown(editor()!, { key: "Enter" });
    expect(editor()).toBeNull();
    return {
      refuse: () => act(async () => answer.reject(new Error("refused"))),
      accept: () => act(async () => answer.resolve({})),
    };
  };
  const told = (description: string) =>
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't save your edit",
      expect.objectContaining({ description }),
    );
  const messageBox = () => screen.getByRole("textbox", { name: "Message box" });

  it("in the row, ready to send again", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    await refuse();
    expect(editor()).toHaveValue("First, and more");
    expect(editor()).toHaveFocus();
    expect(editor()!.selectionStart).toBe("First, and more".length);
    told("Your message is unchanged. What you typed is still in the edit box.");

    fireEvent.keyDown(editor()!, { key: "Enter" });
    expect(apiPatch).toHaveBeenCalledTimes(2);
    expect(apiPatch).toHaveBeenLastCalledWith("/api/channels/c-1/messages", {
      message_id: "m-1",
      content: "First, and more",
    });
  });

  it("without the focus when the reader has gone elsewhere", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    messageBox().focus();
    await refuse();
    expect(editor()).toHaveValue("First, and more");
    expect(messageBox()).toHaveFocus();
  });

  it("without the focus when the reader has scrolled it off screen", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    vi.spyOn(
      document.getElementById("message-m-1")!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, window.innerHeight + 50, 300, 40));
    await refuse();
    expect(editor()).toHaveValue("First, and more");
    expect(editor()).not.toHaveFocus();
  });

  it("to a row that is gone at that moment", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    await show("c-2");
    await refuse();
    expect(editor()).toBeNull();
    await show("c-1");
    expect(editor()).toHaveValue("First, and more");
    expect(editor()).not.toHaveFocus();
  });

  it("to a row that went and came back before the answer", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    await awayAndBack();
    expect(editor()).toBeNull();
    await refuse();
    expect(editor()).toHaveValue("First, and more");
    expect(editor()).not.toHaveFocus();
    await awayAndBack();
    expect(editor()).toHaveValue("First, and more");
  });

  it("still after a channel switch, and not again after Escape", async () => {
    render(<Chat />);
    openEdit("First");
    await save("First, and more").refuse();
    await awayAndBack();
    expect(editor()).toHaveValue("First, and more");
    fireEvent.keyDown(editor()!, { key: "Escape" });
    await awayAndBack();
    expect(editor()).toBeNull();
  });

  it("only in the place it was typed", async () => {
    render(<Chat thread="m-1" />);
    openEditIn(1);
    await save("in the thread").refuse();
    expect(
      screen.getAllByRole("textbox", { name: "Edit message" }),
    ).toHaveLength(1);
    expect(editor()!.closest("#thread-root-m-1")).not.toBeNull();
  });

  it("to the editor opened on it again", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    openEdit("First, and more");
    editor()!.setSelectionRange(2, 2);
    await refuse();
    expect(editor()).toHaveValue("First, and more");
    expect(editor()!.selectionStart).toBe(2);
    await awayAndBack();
    expect(editor()).toHaveValue("First, and more");
  });

  it("but not over a newer edit that is open", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("older");
    await awayAndBack();
    openEdit("First");
    await refuse();
    expect(editor()).toHaveValue("First");
    told("Your message is unchanged. Try editing it again.");
    await awayAndBack();
    expect(editor()).toBeNull();
  });

  it("nor over one that is kept", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("older");
    openEdit("older");
    type("newer");
    await show("c-2");
    await refuse();
    await show("c-1");
    expect(editor()).toHaveValue("newer");
  });

  it("nor over a newer save", async () => {
    render(<Chat />);
    openEdit("First");
    const first = save("older");
    openEdit("older");
    const second = save("newer");
    await first.refuse();
    expect(editor()).toBeNull();
    expect(screen.getByText("newer")).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
    await second.accept();
    await awayAndBack();
    expect(editor()).toBeNull();
  });

  it("after a newer edit was given up", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    openEdit("First, and more");
    fireEvent.keyDown(editor()!, { key: "Escape" });
    await refuse();
    expect(editor()).toHaveValue("First, and more");
  });

  it("not when the message was deleted meanwhile", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("too late");
    await show("c-2");
    await dispatch({ type: "DELETE_MESSAGE", id: "m-1" } as ChatAction);
    await refuse();
    expect(toastError).not.toHaveBeenCalled();
    await show("c-1");
    expect(editor()).toBeNull();
  });

  it("also when another message was deleted meanwhile", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("First, and more");
    await show("c-2");
    await dispatch({ type: "DELETE_MESSAGE", id: "m-3" } as ChatAction);
    await refuse();
    await show("c-1");
    expect(editor()).toHaveValue("First, and more");
  });

  it("not when nothing has noticed yet that the account changed", async () => {
    render(<Chat />);
    openEdit("First");
    const { refuse } = save("private");
    localStorage.setItem(AUTH_STORAGE_KEY, "not a record");
    await refuse();
    expect(editor()).toBeNull();
  });

  it.each(["open", "gone"])(
    "not to another account, with the row %s",
    async (place) => {
      render(<Chat />);
      openEdit("First");
      const { refuse } = save("private");
      if (place === "gone") await show("c-2");
      await act(async () => {
        localStorage.setItem(AUTH_STORAGE_KEY, "not a record");
        accountSignal();
      });
      // The new account has an unfinished edit of its own elsewhere.
      keepEdit("message-m-2", "m-2", "theirs");
      await refuse();
      await show("c-1");
      await awayAndBack();
      expect(editor()).toHaveValue("theirs");
      expect(
        screen.getAllByRole("textbox", { name: "Edit message" }),
      ).toHaveLength(1);
    },
  );
});

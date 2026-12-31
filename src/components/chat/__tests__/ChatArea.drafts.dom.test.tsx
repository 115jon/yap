// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiPost, apiUpload } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  apiUpload: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiGet: vi.fn(() => new Promise(() => {})),
  apiPost,
  apiPut: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => Promise.resolve()),
  apiUpload,
}));

// The list, reduced to its Reply.
vi.mock("../VirtualMessageList", () => ({
  default: ({ onReply }: { onReply: (message: Message) => void }) => (
    <button type="button" onClick={() => onReply(replyTarget)}>
      Reply to Ada
    </button>
  ),
}));
vi.mock("../ChatHeader", () => ({ ChatHeader: () => null }));
// The picker, reduced to its search, which stays while it is closed.
vi.mock("../EmojiPicker", async () => {
  const { useState } = await import("react");
  return {
    default: function EmojiPicker({
      open,
      onSelect,
    }: {
      open: boolean;
      onSelect: (emoji: string) => void;
    }) {
      const [search, setSearch] = useState("");
      return open ? (
        <>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" onClick={() => onSelect("!")}>
            Pick the emoji
          </button>
        </>
      ) : null;
    },
  };
});
vi.mock("../lazy-panels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lazy-panels")>()),
  LazyGifPickerModal: ({ onSelect }: { onSelect: (gif: unknown) => void }) => (
    <button
      type="button"
      onClick={() =>
        onSelect({
          id: "g",
          provider: "x",
          send: { url: "/g.gif", contentType: "image/gif" },
        })
      }
    >
      Pick the GIF
    </button>
  ),
}));

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  accountSignal,
  AUTH_STORAGE_KEY,
  resetAuthStateForTests,
} from "@/lib/auth-state";
import type { ChatAction } from "@/lib/chat-reducer";
import type { Channel, Message, Server } from "@/lib/types";
import { COMPOSER_RESTORE_EVENT } from "@/stores/chat-actions";
import { useChatStore } from "@/stores/chat-store";
import { clearDrafts } from "@/stores/composer-drafts";
import ChatArea from "../ChatArea";
import { adminRoles, seedServer } from "./member-removal-fixture";

const replyTarget = {
  id: "m-1",
  channel_id: "c-1",
  author_id: "u-ada",
  content: "Lunch?",
  created_at: "2026-01-01T00:00:00.000Z",
  author: { id: "u-ada", username: "ada", display_name: "Ada" },
  attachments: [],
} as unknown as Message;

const initialState = useChatStore.getState();
const sendMessage = vi.fn();
const sendTyping = vi.fn();

const at = (channelId: string, isDM = false) => (
  <TooltipProvider>
    <ChatArea
      channelId={channelId}
      channelName={channelId}
      serverId={isDM ? undefined : "s-1"}
      isDM={isDM}
      showMembers={false}
      onMenuClick={() => {}}
    />
  </TooltipProvider>
);

/** The chat in one place, and a way to open another. */
function open(channelId: string, isDM = false) {
  const view = render(at(channelId, isDM));
  return (next: string, nextIsDM = isDM) => view.rerender(at(next, nextIsDM));
}

const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
function type(value: string) {
  fireEvent.change(box(), {
    target: { value, selectionStart: value.length, selectionEnd: value.length },
  });
}
const drop = (name: string, type = "text/plain") =>
  act(async () => {
    window.dispatchEvent(
      new CustomEvent("drop-files", {
        detail: [new File(["x"], name, { type })],
      }),
    );
  });
const answer = (name: string) => ({
  id: `f-${name}`,
  file_url: `/files/${name}`,
  file_name: name,
  file_size: 1,
  content_type: "text/plain",
});
/** An upload that answers when told to, as fetch does with its signal. */
function heldUpload() {
  let finish!: (value: unknown) => void;
  let fail!: (error: Error) => void;
  let signal: AbortSignal | undefined;
  apiUpload.mockImplementationOnce(
    (_url: string, _body: FormData, init: { signal: AbortSignal }) => {
      signal = init.signal;
      return new Promise((resolve, reject) => {
        finish = resolve;
        fail = reject;
        init.signal.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    },
  );
  return {
    finish: (value: unknown) => act(async () => finish(value)),
    fail: (error: Error) => act(async () => fail(error)),
    stopped: () => signal?.aborted,
  };
}
const dispatch = (action: ChatAction) =>
  act(async () => useChatStore.getState().dispatch(action));
const giveBack = (channelId: string, content: string) =>
  act(() => {
    window.dispatchEvent(
      new CustomEvent(COMPOSER_RESTORE_EVENT, {
        detail: { channelId, content },
        cancelable: true,
      }),
    );
  });
const pickEmoji = () => {
  fireEvent.click(screen.getByRole("button", { name: "Open emoji picker" }));
  fireEvent.click(screen.getByRole("button", { name: "Pick the emoji" }));
};
const twoFrames = () =>
  act(async () => {
    for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
  });
const attached = (name: string) =>
  screen.queryByRole("button", { name: `Mark ${name} as sensitive` });
const uploading = (name: string) =>
  screen.queryByRole("button", { name: `Cancel uploading ${name}` });
const replyBar = () => screen.queryByTestId("reply-indicator");
const chooseReply = () =>
  fireEvent.click(screen.getByRole("button", { name: "Reply to Ada" }));

beforeEach(() => {
  apiPost.mockReset().mockImplementation(() => new Promise(() => {}));
  apiUpload.mockReset();
  sendMessage.mockReset();
  sendTyping.mockReset();
  seedServer(adminRoles);
  const { actions } = useChatStore.getState();
  const channels = ["c-1", "c-2"].map((id) => ({
    id,
    name: id,
    server_id: "s-1",
    channel_type: "text",
  })) as Channel[];
  useChatStore.setState({
    actions: { ...actions, sendMessage, sendTyping },
    channels,
    channelsByServerId: { "s-1": channels },
  });
});
afterEach(() => {
  cleanup();
  clearDrafts();
  localStorage.clear();
  resetAuthStateForTests();
  useChatStore.setState(initialState, true);
});

describe("chat: what is unsent stays in its channel", () => {
  it.each([
    ["channel to channel", false, false],
    ["DM to DM", true, true],
    ["server channel to DM", false, true],
  ])("%s: the text", (_, fromDM, toDM) => {
    const go = open("c-1", fromDM);
    type("for the first");
    go("c-2", toDM);
    expect(box().value).toBe("");
    type("for the second");
    go("c-1", fromDM);
    expect(box().value).toBe("for the first");
    go("c-2", toDM);
    expect(box().value).toBe("for the second");
  });

  it("a finished attachment", async () => {
    apiUpload.mockResolvedValueOnce(answer("a.txt"));
    const go = open("c-1");
    await drop("a.txt");
    expect(attached("a.txt")).toBeInTheDocument();
    go("c-2");
    expect(attached("a.txt")).toBeNull();
    go("c-1");
    expect(attached("a.txt")).toBeInTheDocument();
  });

  it("an upload that finishes while another channel is open", async () => {
    const upload = heldUpload();
    const go = open("c-1");
    await drop("a.txt");
    go("c-2");
    expect(uploading("a.txt")).toBeNull();
    await upload.finish(answer("a.txt"));
    expect(attached("a.txt")).toBeNull();
    go("c-1");
    expect(attached("a.txt")).toBeInTheDocument();
  });

  it("an upload that fails while another channel is open", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const upload = heldUpload();
    const go = open("c-1");
    await drop("a.txt");
    go("c-2");
    await upload.fail(new Error("network"));
    expect(screen.queryByText(/Upload failed/)).toBeNull();
    go("c-1");
    expect(
      screen.getByRole("button", { name: "Retry uploading a.txt" }),
    ).toBeInTheDocument();
  });

  it("the reply", () => {
    const go = open("c-1");
    chooseReply();
    expect(replyBar()).toBeInTheDocument();
    go("c-2");
    expect(replyBar()).toBeNull();
    go("c-1");
    expect(replyBar()).toBeInTheDocument();
  });

  it("closes the @ list", async () => {
    const go = open("c-1");
    type("@");
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    go("c-2");
    expect(screen.queryByRole("listbox")).toBeNull();
    go("c-1");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box().value).toBe("@");
  });

  it.each(["Open emoji picker", "Open GIF picker", "Open sticker picker"])(
    "closes what is open over the box: %s",
    (name) => {
      const key = () => screen.getByRole("button", { name });
      const go = open("c-1");
      fireEvent.click(key());
      expect(key()).toHaveAttribute("aria-expanded", "true");
      go("c-2");
      expect(key()).toHaveAttribute("aria-expanded", "false");
    },
  );

  it("the emoji search does not come along either", () => {
    const go = open("c-1");
    const toggle = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Open emoji picker" }),
      );
    toggle();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "cat" },
    });
    go("c-2");
    toggle();
    expect(screen.getByRole("searchbox")).toHaveValue("");
  });

  // The browser's undo history and an unfinished composition belong to the
  // element, so no two channels may share one.
  it("each channel has its own text field", () => {
    const go = open("c-1");
    const first = box();
    go("c-2");
    expect(box()).not.toBe(first);
  });
});

describe("chat: sending with something unsent elsewhere", () => {
  it("leaves the other channel's alone", async () => {
    apiUpload.mockResolvedValueOnce(answer("a.txt"));
    const go = open("c-1");
    type("for the first");
    chooseReply();
    await drop("a.txt");
    go("c-2");
    type("for the second");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      "c-2",
      "for the second",
      undefined,
      undefined,
      undefined,
      [],
      undefined,
    );
    expect(box().value).toBe("");
    go("c-1");
    expect(box().value).toBe("for the first");
    expect(attached("a.txt")).toBeInTheDocument();
    expect(replyBar()).toBeInTheDocument();
  });

  it("Enter and a switch at once: goes where it was typed, with its file and reply", async () => {
    apiUpload.mockResolvedValueOnce(answer("a.txt"));
    const go = open("c-2");
    type("for the second");
    go("c-1");
    type("for the first");
    chooseReply();
    await drop("a.txt");
    act(() => {
      fireEvent.keyDown(box(), { key: "Enter" });
      go("c-2");
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0].slice(0, 5)).toEqual([
      "c-1",
      "for the first",
      "m-1",
      expect.objectContaining({ id: "m-1" }),
      ["f-a.txt"],
    ]);
    expect(box().value).toBe("for the second");
    go("c-1");
    expect(box().value).toBe("");
    expect(attached("a.txt")).toBeNull();
    expect(replyBar()).toBeNull();
  });

  it("a deleted failed send gives its text back to its own channel, never over other text", () => {
    const go = open("c-2");
    giveBack("c-1", "did not send");
    expect(box().value).toBe("");
    go("c-1");
    expect(box().value).toBe("did not send");
    go("c-2");
    giveBack("c-1", "another");
    go("c-1");
    expect(box().value).toBe("did not send");
  });
});

describe("chat: what the box does after a switch", () => {
  it("typing is told to the channel it happened in", () => {
    const go = open("c-1");
    type("x");
    go("c-2");
    expect(sendTyping.mock.calls).toEqual([["c-1"]]);
    type("y");
    expect(sendTyping.mock.calls).toEqual([["c-1"], ["c-2"]]);
  });

  it("arrow up asks for the last message only when this channel's box is empty", () => {
    const edit = vi.fn();
    window.addEventListener("edit-last-message", edit);
    const go = open("c-1");
    type("for the first");
    go("c-2");
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(edit).toHaveBeenCalledTimes(1);
    go("c-1");
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(edit).toHaveBeenCalledTimes(1);
    window.removeEventListener("edit-last-message", edit);
  });

  it("the box fits the channel's text, with the caret at its end", () => {
    const tall = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return (this as HTMLTextAreaElement).value ? 250 : 0;
      });
    const go = open("c-1");
    type("one\ntwo\nthree");
    box().setSelectionRange(1, 1);
    go("c-2");
    expect(box().style.height).toBe("");
    go("c-1");
    expect(box().style.height).toBe("200px");
    expect(box().selectionStart).toBe(box().value.length);
    expect(box().scrollTop).toBe(250);
    tall.mockRestore();
  });

  it("a GIF answered late is sent to its channel and leaves this one's box alone", async () => {
    let sent!: (value: unknown) => void;
    apiPost.mockImplementation(
      (url: string) =>
        new Promise((f) => {
          if (url.endsWith("/messages/gif")) sent = f;
        }),
    );
    const go = open("c-1");
    fireEvent.click(screen.getByRole("button", { name: "Open GIF picker" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick the GIF" }));
    go("c-2");
    fireEvent.click(screen.getByRole("button", { name: "Open GIF picker" }));
    await act(async () => sent(answer("g.gif")));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toBe("c-1");
    expect(
      screen.getByRole("button", { name: "Pick the GIF" }),
    ).toBeInTheDocument();
    expect(box()).not.toHaveFocus();
  });

  it("keeps the focus if the box had it, and never takes it", () => {
    const go = open("c-1");
    chooseReply();
    box().focus();
    go("c-2");
    expect(box()).toHaveFocus();
    box().blur();
    // The reply kept here must not pull the focus in again either.
    go("c-1");
    expect(replyBar()).toBeInTheDocument();
    expect(box()).not.toHaveFocus();
  });
});

describe("chat: the focus after a switch", () => {
  it("goes to the new box when the quick switcher was opened from the old one", async () => {
    const withDialog = (channelId: string, isOpen: boolean) => (
      <>
        {at(channelId)}
        <Dialog open={isOpen}>
          <DialogContent>
            <input aria-label="Where to" />
          </DialogContent>
        </Dialog>
      </>
    );
    const view = render(withDialog("c-1", false));
    box().focus();
    view.rerender(withDialog("c-1", true));
    await vi.waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(
        document.activeElement as HTMLElement,
      ),
    );
    view.rerender(withDialog("c-2", false));
    await vi.waitFor(() => expect(box()).toHaveFocus());
  });

  it("does not go to the box on touch", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: coarse)",
      addEventListener() {},
      removeEventListener() {},
    }));
    const go = open("c-1");
    box().focus();
    go("c-2");
    expect(box()).not.toHaveFocus();
    vi.unstubAllGlobals();
  });

  it.each([
    ["an emoji", pickEmoji],
    ["a message given back", () => giveBack("c-1", "did not send")],
  ])("%s put in just before does not reach over", async (_, put) => {
    const go = open("c-2");
    type("for the second");
    go("c-1");
    act(() => box().blur());
    put();
    go("c-2");
    act(() => box().blur());
    box().setSelectionRange(3, 3);
    await twoFrames();
    expect(box()).not.toHaveFocus();
    expect(box().selectionStart).toBe(3);
    go("c-1");
    expect(box().value).not.toBe("");
  });
});

describe("chat: when what is unsent goes away", () => {
  it("the message replied to is deleted: only the reply goes", async () => {
    const go = open("c-1");
    type("for the first");
    chooseReply();
    go("c-2");
    await dispatch({ type: "DELETE_MESSAGE", id: replyTarget.id });
    go("c-1");
    expect(replyBar()).toBeNull();
    expect(box().value).toBe("for the first");
  });

  it("a reply chosen while a GIF is on its way stays", async () => {
    let sent!: (value: unknown) => void;
    apiPost.mockImplementation(
      (url: string) =>
        new Promise((f) => {
          if (url.endsWith("/messages/gif")) sent = f;
        }),
    );
    open("c-1");
    fireEvent.click(screen.getByRole("button", { name: "Open GIF picker" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick the GIF" }));
    chooseReply();
    await act(async () => sent(answer("g.gif")));
    type("the answer");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(sendMessage.mock.calls.map((call) => call[2])).toEqual([
      undefined,
      "m-1",
    ]);
  });

  it("a new channel gets its real id: its text moves along", async () => {
    const go = open("temp-1");
    type("already typing");
    await dispatch({
      type: "UPDATE_CHANNEL_ID",
      oldId: "temp-1",
      newChannel: { id: "c-9", name: "c-9", server_id: "s-1" } as Channel,
    });
    go("c-9");
    expect(box().value).toBe("already typing");
  });

  it("a server missing from a fresh list is gone too, and previews are freed", async () => {
    const free = vi.fn();
    URL.createObjectURL = () => "blob:a";
    URL.revokeObjectURL = free;
    apiUpload.mockResolvedValueOnce(answer("a.png"));
    useChatStore.setState({ servers: [{ id: "s-1" }] as Server[] });
    const go = open("c-1");
    type("for the first");
    await drop("a.png", "image/png");
    go("c-3", true);
    type("in a DM");
    await dispatch({
      type: "SET_SERVERS",
      servers: [{ id: "s-1" }] as Server[],
    });
    expect(free).not.toHaveBeenCalled();
    await dispatch({ type: "SET_SERVERS", servers: [] });
    expect(free).toHaveBeenCalledWith("blob:a");
    expect(box().value).toBe("in a DM");
    go("c-1");
    expect(box().value).toBe("");
  });

  async function leaveSomething() {
    const upload = heldUpload();
    const go = open("c-1");
    type("for the first");
    chooseReply();
    await drop("a.txt");
    go("c-2");
    type("for the second");
    return { go, upload };
  }
  const expectEmpty = () => {
    expect(box().value).toBe("");
    expect(replyBar()).toBeNull();
    expect(uploading("a.txt")).toBeNull();
    expect(attached("a.txt")).toBeNull();
  };

  it("the channel is deleted: only its own goes, and the upload stops", async () => {
    const { go, upload } = await leaveSomething();
    await act(async () =>
      useChatStore
        .getState()
        .dispatch({ type: "REMOVE_CHANNEL", channelId: "c-1" }),
    );
    expect(upload.stopped()).toBe(true);
    expect(box().value).toBe("for the second");
    go("c-1");
    expectEmpty();
  });

  it("the server is gone: all of its channels'", async () => {
    const { go, upload } = await leaveSomething();
    go("c-3", true);
    type("in a DM");
    await act(async () =>
      useChatStore
        .getState()
        .dispatch({ type: "REMOVE_SERVER", serverId: "s-1" }),
    );
    expect(upload.stopped()).toBe(true);
    expect(box().value).toBe("in a DM");
    go("c-1", true);
    expectEmpty();
    go("c-2", true);
    expect(box().value).toBe("");
  });

  it("the account changes: everything", async () => {
    const { go, upload } = await leaveSomething();
    await act(async () => {
      localStorage.setItem(AUTH_STORAGE_KEY, "not a record");
      accountSignal();
    });
    expect(box().value).toBe("");
    expect(upload.stopped()).toBe(true);
    go("c-1");
    expectEmpty();
  });
});

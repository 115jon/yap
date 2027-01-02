// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useChatStore } from "@/stores/chat-store";
import { buildMessageLink } from "@/lib/message-link";
import type { Message } from "@/lib/types";
import ThreadSidebar from "../ThreadSidebar";

const { apiGet, apiPatch, apiPut, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock("@/lib/api-client", () => ({
  apiGet,
  apiPatch,
  apiPut,
  apiDelete: vi.fn(),
  apiPost,
}));
vi.mock("@/lib/voice/socket-ticket-client", () => ({
  fetchSocketProtocols: async () => [],
  SocketTicketError: class extends Error {},
}));
vi.mock("@/lib/app-session-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-session-recovery")>()),
  getAppSessionState: () => "active",
}));
class Socket {
  static latest: Socket;
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  readyState = 0;
  onmessage?: (e: MessageEvent<string>) => void;
  onopen?: () => void;
  constructor() {
    Socket.latest = this;
  }
  close() {
    this.readyState = 3;
  }
  send() {}
}
const initial = useChatStore.getState();
const me = { id: "me", username: "Me" };
beforeEach(async () => {
  vi.stubGlobal("WebSocket", Socket);
  Element.prototype.scrollIntoView = vi.fn();
  useChatStore.setState({ activeChannelId: "c", user: me });
  initial.gateway.initGateway("me");
  await new Promise((resolve) => setTimeout(resolve, 0));
  Socket.latest.readyState = 1;
  Socket.latest.onopen?.();
  expect(Socket.latest.onmessage).toBeTypeOf("function");
});
afterEach(() => {
  cleanup();
  initial.gateway.disconnectGateway();
  useChatStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function live(event: string, data: unknown) {
  act(() =>
    Socket.latest.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({ op: 19, d: { event, data } }),
      }),
    ),
  );
}
const preview = {
  id: "p",
  type: "link" as const,
  url: "https://example.org/",
  rawTitle: "A preview",
  fields: [],
};
const reaction = { emoji: "👍", count: 1, me: false, users: ["other"] };
function row(id: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    channel_id: "c",
    author_id: "other",
    author: { id: "other", username: "Other" },
    content: "Original " + id,
    content_revision: 1,
    is_pinned: false,
    created_at: "2026-01-01T00:00:00Z",
    reply_to_id: id === "root" ? undefined : "root",
    ...extra,
  };
}
function panel() {
  return render(thread());
}
function thread(id = "root", channel = "c") {
  return (
    <ThreadSidebar
      channelId={channel}
      rootMessageId={id}
      currentUserId="me"
      canPin
      onReply={vi.fn()}
      onPin={vi.fn()}
      onUnpin={vi.fn()}
      onJump={vi.fn()}
      onClose={vi.fn()}
    />
  );
}
async function open(extra: Partial<Message> = {}, root: Partial<Message> = {}) {
  apiGet.mockResolvedValueOnce({
    root: row("root", root),
    replies: [row("reply", extra)],
  });
  panel();
  await screen.findByText("Original reply");
}
const mine = { author_id: me.id, author: me };
for (const id of ["root", "reply"]) {
  it("removes a reaction on " + id, async () => {
    const withReaction = { reactions: [reaction] };
    await open(...(id === "root" ? [{}, withReaction] : [withReaction]));
    expect(
      screen.getByRole("button", { name: /Add .* reaction, 1/ }),
    ).toBeTruthy();
    live("REACTION_REMOVE", {
      channel_id: "c",
      message_id: id,
      user_id: "other",
      emoji: "👍",
    });
    expect(
      screen.queryByRole("button", { name: /Add .* reaction, 1/ }),
    ).toBeNull();
  });
  it("shows an unpin on " + id, async () => {
    const pinned = { is_pinned: true };
    await open(...(id === "root" ? [{}, pinned] : [pinned]));
    expect(screen.getByTitle("Pinned")).toBeTruthy();
    live("MESSAGE_UNPIN", { id, channel_id: "c" });
    expect(screen.queryByTitle("Pinned")).toBeNull();
  });
  it("shows a live edit on " + id, async () => {
    await open();
    live("MESSAGE_UPDATE", {
      id,
      channel_id: "c",
      content: "Edited",
      content_revision: 2,
    });
    expect(screen.queryByText("Edited")).toBeTruthy();
  });
  it("shows a new preview on " + id, async () => {
    await open();
    live("MESSAGE_UPDATE", {
      id,
      channel_id: "c",
      embeds: [preview],
      content_revision: 2,
    });
    expect(
      await screen.findByText("A preview", {}, { timeout: 5000 }),
    ).toBeTruthy();
  });
  it("adds a reaction on " + id, async () => {
    await open();
    live("REACTION_ADD", {
      channel_id: "c",
      message_id: id,
      user_id: "other",
      emoji: "👍",
    });
    expect(
      screen.queryByRole("button", { name: /Add .* reaction, 1/ }),
    ).toBeTruthy();
  });
  it("shows a pin on " + id, async () => {
    await open();
    live("MESSAGE_PIN", row(id, { is_pinned: true }));
    expect(screen.queryByTitle("Pinned")).toBeTruthy();
  });
}
it("keeps my edit through save, then accepts a newer edit after the echo", async () => {
  await open(mine);
  apiPatch.mockResolvedValueOnce({});
  fireEvent.contextMenu(screen.getByText("Original reply"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit message" }));
  const editor = screen.getByRole("textbox", { name: "Edit message" });
  fireEvent.change(editor, { target: { value: "My edit" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(screen.getByText("My edit")).toBeTruthy();
  await act(async () => {});
  expect(apiPatch).toHaveBeenCalledWith("/api/channels/c/messages", {
    message_id: "reply",
    content: "My edit",
  });
  expect(screen.getByText("My edit")).toBeTruthy();
  live("MESSAGE_UPDATE", {
    id: "reply",
    channel_id: "c",
    content: "My edit",
    content_revision: 2,
  });
  expect(screen.getByText("My edit")).toBeTruthy();
  live("MESSAGE_UPDATE", {
    id: "reply",
    channel_id: "c",
    content: "Next edit",
    content_revision: 3,
  });
  expect(screen.queryByText("Next edit")).toBeTruthy();
});
it("clears my preview immediately", async () => {
  await open({ ...mine, embeds: [preview] });
  apiPatch.mockResolvedValueOnce({});
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Remove embeds" },
      { timeout: 5000 },
    ),
    { shiftKey: true },
  );
  expect(apiPatch).toHaveBeenCalledWith("/api/channels/c/messages", {
    message_id: "reply",
    embeds: [],
  });
  expect
    .soft(screen.queryByRole("button", { name: "Remove embeds" }))
    .toBeNull();
  await act(async () => {});
  live("MESSAGE_UPDATE", {
    id: "reply",
    channel_id: "c",
    content_revision: 2,
    embeds: [],
  });
  expect(screen.queryByRole("button", { name: "Remove embeds" })).toBeNull();
});
it("adds my reaction immediately", async () => {
  await open({ reactions: [reaction] });
  apiPut.mockResolvedValueOnce({});
  fireEvent.click(screen.getByRole("button", { name: /Add .* reaction, 1/ }));
  expect(apiPut).toHaveBeenCalledWith("/api/channels/c/reactions", {
    message_id: "reply",
    emoji: "👍",
  });
  expect
    .soft(screen.queryByRole("button", { name: /Remove .* reaction, 2/ }))
    .toBeTruthy();
  await act(async () => {});
  live("REACTION_ADD", {
    message_id: "reply",
    channel_id: "c",
    user_id: "me",
    emoji: "👍",
  });
  expect(
    screen.queryByRole("button", { name: /Remove .* reaction, 2/ }),
  ).toBeTruthy();
});
it("retains a deleted root like native and drops a deleted reply", async () => {
  await open();
  live("MESSAGE_DELETE", { id: "reply", channel_id: "c" });
  expect(screen.queryByText("Original reply")).toBeNull();
  live("MESSAGE_DELETE", { id: "root", channel_id: "c" });
  expect(screen.queryByText("Original root")).toBeTruthy();
});
it("keeps changes received during the initial request", async () => {
  let answer!: () => void;
  apiGet.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ root: row("root"), replies: [row("reply")] });
      }),
  );
  panel();
  live("MESSAGE_UPDATE", {
    id: "root",
    channel_id: "c",
    content: "Changed",
    content_revision: 2,
  });
  live("MESSAGE_CREATE", row("new"));
  live("MESSAGE_DELETE", { id: "reply", channel_id: "c" });
  await act(async () => answer());
  expect.soft(screen.queryByText("Changed")).toBeTruthy();
  expect.soft(screen.queryByText("Original new")).toBeTruthy();
  expect.soft(screen.queryByText("Original reply")).toBeNull();
});

it("renders a fetched preview and a live reply", async () => {
  await open({ embeds: [preview] });
  expect(
    await screen.findByText("A preview", {}, { timeout: 5000 }),
  ).toBeTruthy();
  live("MESSAGE_CREATE", row("late"));
  expect(screen.queryByText("Original late")).toBeTruthy();
});

function hold(request: typeof apiGet) {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: Error) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      }),
  );
  return {
    answer: (value: unknown) => act(async () => resolve(value)),
    fail: () => act(async () => reject(new Error("Failed"))),
  };
}
it.each(["HTTP", "echo", "failure"])(
  "only takes confirmed main replies (%s first)",
  async (first) => {
    await open();
    const post = hold(apiPost);
    let sent!: Promise<void>;
    act(() => {
      sent = initial.actions.sendMessage("c", "Sending", "root");
    });
    const pending = useChatStore.getState().messages.at(-1)!;
    expect(pending.pending).toBe(true);
    expect(screen.queryByText("Sending")).toBeNull();
    if (first === "failure") {
      await post.fail();
      await sent;
      expect(screen.queryByText("Sending")).toBeNull();
      return;
    }
    const message = row("sent", {
      ...mine,
      content: "Sending",
      nonce: pending.nonce,
    });
    const echo = () => live("MESSAGE_CREATE", message);
    if (first === "echo") echo();
    else await post.answer(message);
    expect(screen.getAllByText("Sending")).toHaveLength(1);
    if (first === "echo") await post.answer(message);
    else echo();
    await sent;
    expect(screen.getAllByText("Sending")).toHaveLength(1);
  },
);
it.each(["GET", "POST"])(
  "keeps a panel send during loading (%s first)",
  async (first) => {
    const get = hold(apiGet),
      post = hold(apiPost);
    panel();
    const input = screen.getByRole("textbox", { name: "Reply to thread" });
    fireEvent.change(input, { target: { value: "Writing" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const sent = row("sent", { ...mine, content: "Saved" });
    const page = { root: row("root"), replies: [] };
    if (first === "GET") {
      await get.answer(page);
      expect.soft(screen.queryByText("Writing")).toBeTruthy();
      await post.answer(sent);
    } else {
      await post.answer(sent);
      await get.answer(page);
    }
    expect(screen.queryByText("Writing")).toBeNull();
    expect(screen.getAllByText("Saved")).toHaveLength(1);
    live("MESSAGE_CREATE", sent);
    expect(screen.getAllByText("Saved")).toHaveLength(1);
  },
);
it.each(["error", "success"])(
  "ignores a late %s after switching threads",
  async (outcome) => {
    const old = hold(apiGet);
    const view = render(thread());
    live("MESSAGE_CREATE", row("old"));
    const next = hold(apiGet);
    view.rerender(thread("next", "d"));
    if (outcome === "error") await old.fail();
    else await old.answer({ root: row("root"), replies: [] });
    expect.soft(screen.queryByRole("alert")).toBeNull();
    expect.soft(screen.queryByText("Original root")).toBeNull();
    expect.soft(screen.queryByText("Loading thread")).toBeTruthy();
    await next.answer({ root: row("next", { channel_id: "d" }), replies: [] });
    expect(screen.queryByText("Original next")).toBeTruthy();
    expect(screen.queryByText("Original old")).toBeNull();
  },
);
it("drops a failed request's events and subscribes before retrying", async () => {
  const get = hold(apiGet);
  panel();
  live("MESSAGE_CREATE", row("old"));
  await get.fail();
  apiGet.mockImplementationOnce(async () => {
    live("MESSAGE_CREATE", row("during"));
    live("MESSAGE_UPDATE", {
      id: "during",
      channel_id: "c",
      content: "During retry",
      content_revision: 3,
    });
    return { root: row("root"), replies: [] };
  });
  fireEvent.click(screen.getByText("Try again"));
  await screen.findByText("Original root");
  expect(screen.queryByText("Original old")).toBeNull();
  expect(screen.queryByText("During retry")).toBeTruthy();
});
it("rolls back a refused local reaction", async () => {
  await open({ reactions: [reaction] });
  const put = hold(apiPut);
  fireEvent.click(screen.getByRole("button", { name: /Add .* reaction, 1/ }));
  expect
    .soft(screen.queryByRole("button", { name: /Remove .* reaction, 2/ }))
    .toBeTruthy();
  await put.fail();
  expect(
    screen.queryByRole("button", { name: /Add .* reaction, 1/ }),
  ).toBeTruthy();
});

it("keeps a live reply when the panel POST follows the echo", async () => {
  await open();
  const post = hold(apiPost);
  const input = screen.getByRole("textbox", { name: "Reply to thread" });
  fireEvent.change(input, { target: { value: "Writing" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const nonce = apiPost.mock.calls[0]![1].nonce;
  const sent = row("sent", { ...mine, content: "Saved", nonce });
  live("MESSAGE_CREATE", sent);
  expect.soft(screen.queryByText("Writing")).toBeNull();
  expect.soft(nonce).toBeTruthy();
  live("MESSAGE_UPDATE", {
    id: "sent",
    channel_id: "c",
    content: "Edited",
    content_revision: 2,
  });
  await post.answer(sent);
  expect(screen.queryByText("Writing")).toBeNull();
  expect(screen.queryByText("Saved")).toBeNull();
  expect(screen.getAllByText("Edited")).toHaveLength(1);
});
it("replays a newer preview before a delayed edit without replacing either", async () => {
  const get = hold(apiGet);
  panel();
  live("MESSAGE_UPDATE", {
    id: "root",
    channel_id: "c",
    embeds: [preview],
    content_revision: 3,
  });
  live("MESSAGE_UPDATE", {
    id: "root",
    channel_id: "c",
    embeds: [],
    content: "Edited",
    content_revision: 2,
  });
  live("MESSAGE_CREATE", row("wrong", { channel_id: "d" }));
  live("MESSAGE_CREATE", row("unrelated", { reply_to_id: "elsewhere" }));
  await get.answer({ root: row("root"), replies: [] });
  expect(screen.getByText("Edited")).toBeTruthy();
  expect(
    await screen.findByText("A preview", {}, { timeout: 5000 }),
  ).toBeTruthy();
  expect(screen.queryByText("Original wrong")).toBeNull();
  expect(screen.queryByText("Original unrelated")).toBeNull();
});
it.each(["panel", "main", "loading"])(
  "a deleted %s reply stays gone after late confirmations",
  async (source) => {
    const get = source === "loading" ? hold(apiGet) : null;
    if (get) panel();
    else await open();
    const post = hold(apiPost);
    if (source === "main") {
      act(() => {
        void initial.actions.sendMessage("c", "Writing", "root");
      });
    } else {
      const input = screen.getByRole("textbox", { name: "Reply to thread" });
      fireEvent.change(input, { target: { value: "Writing" } });
      fireEvent.keyDown(input, { key: "Enter" });
    }
    const sent = row("sent", {
      ...mine,
      content: "Saved",
      nonce: apiPost.mock.calls[0]![1].nonce,
    });
    live("MESSAGE_CREATE", sent);
    live("MESSAGE_DELETE", { id: sent.id, channel_id: "c" });
    await post.answer(sent);
    if (get) await get.answer({ root: row("root"), replies: [sent] });
    expect.soft(screen.queryByText("Saved")).toBeNull();
    live("MESSAGE_CREATE", sent);
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.queryByText("Writing")).toBeNull();
  },
);
it("remembers a deletion during loading even when the page already omits the reply", async () => {
  const post = hold(apiPost);
  const sentPromise = initial.actions.sendMessage("c", "Writing", "root");
  const sent = row("sent", { ...mine, nonce: apiPost.mock.calls[0]![1].nonce });
  live("MESSAGE_CREATE", sent);
  const get = hold(apiGet);
  panel();
  live("MESSAGE_DELETE", { id: sent.id, channel_id: "c" });
  await get.answer({ root: row("root"), replies: [] });
  await post.answer(sent);
  await sentPromise;
  expect(screen.queryByText(sent.content)).toBeNull();
});
it.each(["echo", "HTTP", "failure"])(
  "keeps just the stored reply when the page includes my send before %s",
  async (first) => {
    const get = hold(apiGet),
      post = hold(apiPost);
    panel();
    const input = screen.getByRole("textbox", { name: "Reply to thread" });
    fireEvent.change(input, { target: { value: "Writing" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const stored = row("sent", { ...mine, content: "Writing" });
    const sent = { ...stored, nonce: apiPost.mock.calls[0]![1].nonce };
    await get.answer({ root: row("root"), replies: [stored] });
    if (first === "failure") {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await post.fail();
      } finally {
        error.mockRestore();
      }
    } else if (first === "echo") live("MESSAGE_CREATE", sent);
    else await post.answer(sent);
    expect(screen.getAllByText("Writing")).toHaveLength(1);
    expect(document.getElementById("thread-reply-sent")).toBeTruthy();
    if (first === "echo") await post.answer(sent);
    if (first === "HTTP") live("MESSAGE_CREATE", sent);
    expect(screen.getAllByText("Writing")).toHaveLength(1);
  },
);

it.each([
  ["drawer", 1],
  ["sheet", 1],
  ["dock", 0],
] as const)(
  "a message link in a %s jumps, and uncovers the list",
  async (mode, closed) => {
    const link = buildMessageLink(
      "0f8fad5b-d9cb-469f-a165-70867728950e",
      "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      "3d6f0a52-9c1e-4b7a-8f2d-5e4c3b2a1908",
    );
    apiGet.mockResolvedValueOnce({
      root: row("root", { content: link }),
      replies: [],
    });
    const onClose = vi.fn();
    render(
      <ThreadSidebar {...thread().props} forceMode={mode} onClose={onClose} />,
    );
    const jumps = vi.fn();
    window.addEventListener("navigate-channel", jumps);
    fireEvent.click(await screen.findByText(link));
    window.removeEventListener("navigate-channel", jumps);
    expect(jumps).toHaveBeenCalledTimes(1);
    // Not by the click: a chat that is not available leaves the panel open.
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("jump-to-message", { detail: { messageId: "m" } }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(closed);
  },
);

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
import type { Message } from "@/lib/types";
import ThreadSidebar from "../ThreadSidebar";

const { apiGet, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock("@/lib/api-client", () => ({
  apiGet,
  apiPost,
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

const initial = useChatStore.getState();
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  useChatStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const root: Message = {
  id: "root",
  channel_id: "c",
  author_id: "other",
  author: { id: "other", username: "Other" },
  content: "Root",
  is_pinned: false,
  created_at: "2026-01-01T00:00:00Z",
};
const stored = (content: string, id = "sent"): Message => ({
  ...root,
  id,
  author_id: "me",
  author: { id: "me", username: "Me" },
  content,
  reply_to_id: "root",
});
function thread(open = true) {
  return (
    <ThreadSidebar
      open={open}
      forceMode="dock"
      channelId="c"
      rootMessageId="root"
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
async function show() {
  apiGet.mockResolvedValueOnce({ root, replies: [] });
  const view = render(thread());
  await screen.findByText("Root");
  return view;
}
const input = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Reply to thread" });
const type = (value: string) =>
  fireEvent.change(input(), { target: { value } });
function submit() {
  let resolve!: (value: Message) => void;
  let reject!: (reason: Error) => void;
  apiPost.mockImplementationOnce(
    () =>
      new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      }),
  );
  fireEvent.keyDown(input(), { key: "Enter" });
  return {
    nonce: apiPost.mock.lastCall![1].nonce as string,
    answer: (message: Message) => act(async () => resolve(message)),
    fail: () => act(async () => reject(new Error("Failed to fetch"))),
  };
}
const send = (value: string) => {
  type(value);
  return submit();
};
const echo = (message: Message, nonce: string) =>
  act(() =>
    initial.dispatch({
      type: "APPEND_MESSAGE",
      message: { ...message, nonce },
    }),
  );
const shown = () =>
  [...document.querySelectorAll('[id^="thread-reply-"]')].map((element) =>
    element.id.replace("thread-reply-", ""),
  );

it("clears the input at submit and keeps what is typed while sending", async () => {
  await show();
  const post = send("First");
  expect(input().value).toBe("");
  type("Second");
  await post.answer(stored("First"));
  expect(input().value).toBe("Second");
  expect(shown()).toEqual(["sent"]);
});
it("puts a failed reply back and says why", async () => {
  await show();
  const post = send("  Hello  ");
  await post.fail();
  expect(shown()).toEqual([]);
  expect(input().value).toBe("Hello");
  expect(screen.getByRole("alert").textContent).toMatch(
    /^Unable to send your reply/,
  );
});
it("puts a failed reply in front of what was typed since", async () => {
  await show();
  const post = send("First");
  type("second");
  await post.fail();
  expect(input().value).toBe("First second");
});
it.each(["edit", "send"])("drops the error on the next %s", async (next) => {
  await show();
  await send("Hello").fail();
  expect(screen.getByRole("alert")).toBeTruthy();
  if (next === "edit") type("Hello there");
  else submit();
  expect(screen.queryByRole("alert")).toBeNull();
});
it("sends unchanged text again under the same nonce, with its temp row", async () => {
  await show();
  const first = send("Hello");
  await first.fail();
  const second = submit();
  expect(second.nonce).toBe(first.nonce);
  expect(shown()).toEqual([`temp-${first.nonce}`]);
  await second.fail();
  expect(shown()).toEqual([]);
  const third = submit();
  expect(third.nonce).toBe(first.nonce);
  await third.answer(stored("Hello"));
  expect(shown()).toEqual(["sent"]);
  expect(input().value).toBe("");
});
it("uses a new nonce for changed text", async () => {
  await show();
  const first = send("Hello");
  await first.fail();
  expect(send("Hello there").nonce).not.toBe(first.nonce);
});
it("uses a new nonce when a sent text is sent again on purpose", async () => {
  await show();
  const first = send("Hello");
  await first.answer(stored("Hello"));
  const second = send("Hello");
  expect(second.nonce).not.toBe(first.nonce);
  await second.fail();
  echo(stored("Hello", "again"), second.nonce);
  expect(send("Hello").nonce).not.toBe(second.nonce);
});
it.each([
  ["", ""],
  ["second", "second"],
])(
  "takes the text back out when the reply arrives after all (typed: '%s')",
  async (typed, left) => {
    await show();
    const post = send("First");
    if (typed) type(typed);
    await post.fail();
    expect(input().value).toBe(typed ? "First second" : "First");
    echo(stored("First"), post.nonce);
    expect(input().value).toBe(left);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shown()).toEqual(["sent"]);
  },
);
it("leaves an edited draft alone when the reply arrives after all", async () => {
  await show();
  const post = send("First");
  await post.fail();
  type("First, edited");
  echo(stored("First"), post.nonce);
  expect(input().value).toBe("First, edited");
});
it("restores nothing when the reply arrived before the failure", async () => {
  await show();
  const post = send("First");
  echo(stored("First"), post.nonce);
  await post.fail();
  expect(input().value).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(shown()).toEqual(["sent"]);
});
it("keeps the failed reply while the panel is closed", async () => {
  const view = await show();
  const post = send("Hello");
  view.rerender(thread(false));
  await post.fail();
  view.rerender(thread());
  expect(input().value).toBe("Hello");
  expect(screen.getByRole("alert")).toBeTruthy();
});
it("uses a new nonce once the restored text was cleared", async () => {
  await show();
  const first = send("Hello");
  await first.fail();
  type("");
  expect(send("Hello").nonce).not.toBe(first.nonce);
});
it("ignores someone else's reply that carries the nonce", async () => {
  await show();
  const post = send("Hello");
  await post.fail();
  echo({ ...stored("Hello"), author_id: "other" }, post.nonce);
  expect(input().value).toBe("Hello");
  expect(screen.getByRole("alert")).toBeTruthy();
});
it("does not send while an input method is composing", async () => {
  await show();
  type("にほん");
  fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
  expect(apiPost).not.toHaveBeenCalled();
  expect(input().value).toBe("にほん");
});
it("keeps focus on Send while the reply is on its way", async () => {
  await show();
  type("Hello");
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Send",
  });
  button.focus();
  apiPost.mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.click(button);
  expect(input().value).toBe("");
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(apiPost).toHaveBeenCalledTimes(1);
});

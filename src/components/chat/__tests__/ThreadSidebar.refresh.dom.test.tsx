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
const scrollIntoView = vi.fn();
beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
});
afterEach(() => {
  cleanup();
  useChatStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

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
const page = (...replies: Message[]) => ({ root: row("root"), replies });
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
async function show() {
  const get = hold(apiGet);
  const view = render(thread());
  await get.answer(page(row("reply")));
  return view;
}
const dispatch = (action: Parameters<typeof initial.dispatch>[0]) =>
  act(() => initial.dispatch(action));
// The gateway dispatches this after every reconnect, replayed or not.
const reconnect = () => dispatch({ type: "MARK_MESSAGE_CACHES_STALE" });
const reply = (id: string) =>
  dispatch({ type: "APPEND_MESSAGE", message: row(id) });
function send(text: string): string {
  const input = screen.getByRole("textbox", { name: "Reply to thread" });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
  return apiPost.mock.lastCall![1].nonce;
}
const shown = () =>
  [...document.querySelectorAll('[id^="thread-reply-"]')].map((element) =>
    element.id.replace("thread-reply-", ""),
  );

it("refetches once per reconnect without a spinner or cleared rows", async () => {
  await show();
  const get = hold(apiGet);
  reconnect();
  expect(apiGet).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Loading thread")).toBeNull();
  expect(shown()).toEqual(["reply"]);
  await get.answer(page(row("reply", { content: "Edited" }), row("missed")));
  expect(shown()).toEqual(["reply", "missed"]);
  expect(screen.queryByText("Edited")).toBeTruthy();
  expect(apiGet).toHaveBeenCalledTimes(2);
});
it("covers a reconnect while the panel is closed", async () => {
  const view = await show();
  view.rerender(thread(false));
  const get = hold(apiGet);
  reconnect();
  await get.answer(page(row("reply"), row("missed")));
  view.rerender(thread());
  expect(shown()).toEqual(["reply", "missed"]);
});
it("keeps the rows and stays quiet when the refetch fails", async () => {
  await show();
  const get = hold(apiGet);
  reconnect();
  expect(apiGet).toHaveBeenCalledTimes(2);
  reply("during");
  await get.fail();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(shown()).toEqual(["reply", "during"]);
  reply("after");
  expect(shown()).toEqual(["reply", "during", "after"]);
});
it("shows live changes during the refetch and keeps them after it", async () => {
  await show();
  const get = hold(apiGet);
  reconnect();
  expect(apiGet).toHaveBeenCalledTimes(2);
  reply("new");
  dispatch({
    type: "UPDATE_MESSAGE",
    id: "root",
    content: "Changed",
    content_revision: 2,
  });
  dispatch({ type: "DELETE_MESSAGE", id: "reply" });
  expect.soft(shown()).toEqual(["new"]);
  expect.soft(screen.queryByText("Changed")).toBeTruthy();
  await get.answer(page(row("reply")));
  expect(shown()).toEqual(["new"]);
  expect(screen.queryByText("Changed")).toBeTruthy();
});
it.each(["loading", "refetching"])(
  "uses only the fresh answer after a reconnect while %s",
  async (when) => {
    const first = hold(apiGet);
    render(thread());
    let old = first;
    if (when === "refetching") {
      await first.answer(page(row("reply")));
      old = hold(apiGet);
      reconnect();
    }
    const fresh = hold(apiGet);
    reconnect();
    // Without its own signal, apiGet would hand back the running request.
    const [before, after] = apiGet.mock.calls.slice(-2);
    expect(before![1].signal.aborted).toBe(true);
    expect(after![1].signal.aborted).toBe(false);
    await old.answer(page(row("stale")));
    expect.soft(shown()).toEqual(when === "loading" ? [] : ["reply"]);
    await fresh.answer(page(row("fresh")));
    expect(shown()).toEqual(["fresh"]);
    expect(screen.queryByText("Loading thread")).toBeNull();
  },
);
it("still reports an error when the reconnect's first page fails", async () => {
  const old = hold(apiGet);
  render(thread());
  const fresh = hold(apiGet);
  reconnect();
  await old.fail();
  expect(screen.queryByRole("alert")).toBeNull();
  await fresh.fail();
  expect(screen.queryByRole("alert")).toBeTruthy();
});
it("recovers from a load error on reconnect", async () => {
  const first = hold(apiGet);
  render(thread());
  await first.fail();
  expect(screen.queryByRole("alert")).toBeTruthy();
  const get = hold(apiGet);
  reconnect();
  await get.answer(page(row("reply")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(shown()).toEqual(["reply"]);
});

// A send that started before the request is in neither its page nor its queue.
it.each(["refetch", "retry"])(
  "keeps an unsent reply across a %s",
  async (kind) => {
    const first = hold(apiGet);
    render(thread());
    if (kind === "retry") await first.fail();
    else await first.answer(page(row("reply")));
    const post = hold(apiPost);
    const nonce = send("Writing");
    const get = hold(apiGet);
    if (kind === "retry") fireEvent.click(screen.getByText("Try again"));
    else reconnect();
    await get.answer(page(row("reply"), row("missed")));
    expect(shown()).toEqual(["reply", "missed", `temp-${nonce}`]);
    await post.answer(row("sent", { author_id: "me" }));
    expect(shown()).toEqual(["reply", "missed", "sent"]);
  },
);
it.each(["answers", "fails"])(
  "does not bring a temp row back when its send %s during the refetch",
  async (outcome) => {
    await show();
    const post = hold(apiPost);
    send("Writing");
    const get = hold(apiGet);
    reconnect();
    expect(apiGet).toHaveBeenCalledTimes(2);
    const sent = row("sent", { author_id: "me" });
    if (outcome === "answers") await post.answer(sent);
    else {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await post.fail();
    }
    await get.answer(page(row("reply")));
    expect(shown()).toEqual(
      outcome === "answers" ? ["reply", "sent"] : ["reply"],
    );
  },
);

/** Layout for jsdom: a 1000px thread in a 400px panel. */
function tall() {
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
}
function scrollTo(top: number) {
  const element = document.querySelector(".overscroll-contain")!;
  element.scrollTop = top;
  fireEvent.scroll(element);
}
it("jumps to the end on first load, even if its replies arrived live", async () => {
  const get = hold(apiGet);
  render(thread());
  reply("reply");
  scrollIntoView.mockClear();
  await get.answer(page(row("reply")));
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});
it.each([
  ["live reply", "up", false],
  ["live reply", "bottom", true],
  ["refetch", "up", false],
  ["refetch", "bottom", true],
  ["own send", "up", true],
] as const)("%s with the reader at %s", async (source, where, follows) => {
  await show();
  tall();
  scrollTo(600);
  if (where === "up") scrollTo(100);
  scrollIntoView.mockClear();
  if (source === "live reply") reply("new");
  else if (source === "own send") {
    hold(apiPost);
    send("Writing");
  } else {
    const get = hold(apiGet);
    reconnect();
    await get.answer(page(row("reply"), row("missed")));
  }
  expect(shown()).toHaveLength(2);
  expect(scrollIntoView).toHaveBeenCalledTimes(follows ? 1 : 0);
});
it("keeps following while the scroll to the last reply is still moving", async () => {
  await show();
  tall();
  scrollTo(200);
  scrollTo(400);
  scrollIntoView.mockClear();
  reply("new");
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});
it("does not pull a reader who reopened a long thread at its top", async () => {
  const view = await show();
  view.rerender(thread(false));
  tall();
  view.rerender(thread());
  scrollIntoView.mockClear();
  reply("new");
  expect(shown()).toEqual(["reply", "new"]);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

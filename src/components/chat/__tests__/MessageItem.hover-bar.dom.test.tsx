// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-client", () => ({
  apiGet: vi.fn(() => new Promise(() => {})),
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPut: vi.fn(() => new Promise(() => {})),
  apiPatch: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => new Promise(() => {})),
}));

import type { Message } from "@/lib/types";
import MessageItem from "../MessageItem";

afterEach(cleanup);

const quoted = {
  id: "m-1",
  channel_id: "c-1",
  author_id: "u-1",
  author: { id: "u-1", username: "ada" },
  content: "The question",
  created_at: "2026-01-02T03:04:05.000Z",
};

const reply = {
  ...quoted,
  id: "m-2",
  content: "The answer",
  reply_to_id: quoted.id,
  reply_to: quoted,
} as unknown as Message;

/** The hover bar's classes. jsdom has no layout, so they stand for its place. */
function barOf(message: Message, hideReplyConnector = false) {
  const { container } = render(
    <MessageItem
      id="row"
      message={message}
      showHeader
      hideReplyConnector={hideReplyConnector}
      currentUserId="u-2"
      canPin={false}
      onReply={vi.fn()}
      onPin={vi.fn()}
      onUnpin={vi.fn()}
      onJump={vi.fn()}
    />,
  );
  fireEvent.pointerEnter(container.querySelector("[data-message-row]")!);
  return screen.getByRole("toolbar", { name: "Message actions" }).classList;
}

describe("the hover bar over a reply quote", () => {
  it("starts below the quote", () => {
    const bar = barOf(reply);
    expect(bar).toContain("top-0");
    expect(bar).not.toContain("-top-4");
  });

  it("straddles the message's top edge without a quote", () => {
    const bar = barOf(quoted as unknown as Message);
    expect(bar).toContain("-top-4");
    expect(bar).not.toContain("top-0");
  });

  it("does the same where the quote is hidden", () => {
    const bar = barOf(reply, true);
    expect(screen.queryByRole("button", { name: /^Reply to/ })).toBeNull();
    expect(bar).toContain("-top-4");
    expect(bar).not.toContain("top-0");
  });
});

describe("the hover bar's classes", () => {
  // Whether a tap gets through needs a browser: jsdom has no layout.
  it("open it on visible focus, not on the focus a tap leaves", () => {
    const bar = [...barOf(quoted as unknown as Message)];
    expect(bar).toContain("group-has-focus-visible/row:pointer-events-auto");
    expect(bar).toContain("group-has-focus-visible/row:opacity-100");
    expect(bar.filter((name) => /focus(?!-visible)/.test(name))).toEqual([]);
  });
});

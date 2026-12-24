// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const message = {
  id: "m-1",
  channel_id: "c-1",
  author_id: "u-1",
  author: { id: "u-1", username: "ada" },
  content: "Hello",
  created_at: "2026-01-02T03:04:05.000Z",
} as unknown as Message;

/** The header time of a freshly drawn row. */
function headerTime() {
  const { container } = render(
    <MessageItem
      id="row"
      message={message}
      showHeader
      currentUserId="u-2"
      canPin={false}
      onReply={vi.fn()}
      onPin={vi.fn()}
      onUnpin={vi.fn()}
      onJump={vi.fn()}
    />,
  );
  const find = () => container.querySelector("time")!;
  return { find, time: find() };
}

describe("the header time, on its first hover", () => {
  // Chromium sends no `pointerout` for an element removed under the pointer,
  // and React then misses the next `pointerenter`.
  it("keeps the elements that are under the pointer", () => {
    const { find, time } = headerTime();
    const num = time.querySelector('[data-slot="num"]')!;

    fireEvent.pointerEnter(num);

    expect(find()).toBe(time);
    expect(time.querySelector('[data-slot="num"]')).toBe(num);
  });

  it("opens the tooltip with the full date", () => {
    vi.useFakeTimers();
    const { find, time } = headerTime();
    const full = time.getAttribute("aria-label")!;

    fireEvent.pointerEnter(time);
    // The next move lands on whatever now lies on top of the time.
    fireEvent.pointerMove(find().querySelector("[aria-hidden]") ?? find());
    act(() => void vi.advanceTimersByTime(500));

    expect(screen.getByRole("tooltip")).toHaveTextContent(full);
  });

  it("adds a trigger that a screen reader and the layout do not see", () => {
    const { find, time } = headerTime();
    const full = time.getAttribute("aria-label");
    const text = time.textContent;
    expect(full).toContain("2026");

    fireEvent.pointerEnter(time);

    const trigger = find().querySelector('[data-slot="tooltip-trigger"]');
    expect(trigger).toHaveAttribute("aria-hidden", "true");
    expect(trigger).toHaveClass("absolute", "inset-0");
    expect(find()).toHaveClass("relative");
    expect(find().getAttribute("aria-label")).toBe(full);
    expect(find().textContent).toBe(text);
    expect(screen.getByLabelText(full!)).toBe(find());
  });
});

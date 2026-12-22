// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  type ComponentProps,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const virtuaCallbacks = vi.hoisted(() => ({
  onScroll: undefined as ((offset: number) => void) | undefined,
  onScrollEnd: undefined as (() => void) | undefined,
  scrollToIndex: vi.fn(),
  isMounted: undefined as ((index: number) => boolean) | undefined,
}));

vi.mock("virtua", () => ({
  Virtualizer: forwardRef<
    unknown,
    {
      children: ReactNode | ((item: unknown, index: number) => ReactNode);
      data?: ArrayLike<unknown>;
      keepMounted?: number[];
      onScroll?: (offset: number) => void;
      onScrollEnd?: () => void;
    }
  >(({ children, data, keepMounted = [], onScroll, onScrollEnd }, ref) => {
    useEffect(() => {
      virtuaCallbacks.onScroll = onScroll;
      virtuaCallbacks.onScrollEnd = onScrollEnd;
      return () => {
        virtuaCallbacks.onScroll = undefined;
        virtuaCallbacks.onScrollEnd = undefined;
      };
    }, [onScroll, onScrollEnd]);
    useImperativeHandle(
      ref,
      () => ({
        scrollToIndex: virtuaCallbacks.scrollToIndex,
        findItemIndex: () => 0,
        scrollOffset: 0,
        scrollSize: 4000,
        viewportSize: 400,
      }),
      [],
    );
    const content =
      typeof children === "function"
        ? Array.from(data ?? []).map((item, index) =>
            virtuaCallbacks.isMounted?.(index) === false
              ? null
              : children(item, index),
          )
        : children;
    return (
      <div data-testid="virtualizer" data-keep-mounted={keepMounted.join(",")}>
        {content}
      </div>
    );
  }),
}));

vi.mock("../MessageItem", () => ({
  default: ({ message }: { message: { id: string } }) => (
    <div id={`message-${message.id}`} data-testid={`row-${message.id}`}>
      {message.id}
    </div>
  ),
}));

import type { Message } from "@/lib/types";
import { setMessageListScrolling } from "../message-list-scroll";
import VirtualMessageList from "../VirtualMessageList";

const message: Message = {
  id: "message-1",
  channel_id: "channel-1",
  author_id: "user-1",
  content: "hello",
  is_pinned: false,
  created_at: "2026-01-01T00:00:00.000Z",
};

function listProps(
  overrides: Partial<ComponentProps<typeof VirtualMessageList>> = {},
) {
  return {
    messages: [message],
    canPin: false,
    hasMore: true,
    loading: false,
    onLoadMore: () => {},
    onReply: () => {},
    onPin: () => {},
    onUnpin: () => {},
    onJump: () => {},
    ...overrides,
  };
}

async function flushRestore() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
}

describe("VirtualMessageList fast scroll", () => {
  afterEach(() => {
    setMessageListScrolling(false);
  });

  it("does not fetch older history until scrolling stops", async () => {
    const onLoadMore = vi.fn();
    render(<VirtualMessageList {...listProps({ onLoadMore })} />);
    await flushRestore();

    expect(virtuaCallbacks.onScroll).toBeTypeOf("function");
    act(() => {
      virtuaCallbacks.onScroll?.(0);
    });
    expect(onLoadMore).not.toHaveBeenCalled();

    await act(async () => {
      virtuaCallbacks.onScrollEnd?.();
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("marks the scroller while the thumb is moving", async () => {
    render(<VirtualMessageList {...listProps()} />);
    await flushRestore();

    const scroller = screen.getByTestId("virtualizer").parentElement;
    expect(scroller).not.toHaveClass("is-scrolling");

    act(() => {
      virtuaCallbacks.onScroll?.(1200);
    });
    expect(scroller).toHaveClass("is-scrolling");

    act(() => {
      virtuaCallbacks.onScrollEnd?.();
    });
    expect(scroller).not.toHaveClass("is-scrolling");
  });

  it("reports the visible range once when scrolling ends", async () => {
    const onScrollRangeChange = vi.fn();
    render(<VirtualMessageList {...listProps({ onScrollRangeChange })} />);
    await flushRestore();

    act(() => {
      virtuaCallbacks.onScroll?.(200);
      virtuaCallbacks.onScroll?.(80);
      virtuaCallbacks.onScroll?.(0);
    });
    expect(onScrollRangeChange).not.toHaveBeenCalled();

    act(() => {
      virtuaCallbacks.onScrollEnd?.();
    });
    expect(onScrollRangeChange).toHaveBeenCalledTimes(1);
    expect(onScrollRangeChange).toHaveBeenCalledWith(0);
  });
});

// virtua's scroll end never comes while a wheel keeps turning at the top, so
// the list counts itself at rest after the last real scroll event.
describe("VirtualMessageList at rest", () => {
  afterEach(() => {
    vi.useRealTimers();
    setMessageListScrolling(false);
  });

  async function renderList(
    overrides: Partial<ComponentProps<typeof VirtualMessageList>> = {},
  ) {
    const onLoadMore = vi.fn();
    const view = render(
      <VirtualMessageList {...listProps({ onLoadMore, ...overrides })} />,
    );
    await flushRestore();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const scroller = screen.getByTestId("virtualizer").parentElement!;
    return { onLoadMore, scroller, view };
  }

  const scrollTo = (offset: number) =>
    act(() => {
      virtuaCallbacks.onScroll?.(offset);
    });
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const virtuaScrollEnd = () =>
    act(async () => {
      virtuaCallbacks.onScrollEnd?.();
    });

  it("fetches older history 150 ms after the last scroll event", async () => {
    const onScrollRangeChange = vi.fn();
    const { onLoadMore, scroller } = await renderList({ onScrollRangeChange });

    scrollTo(300);
    await wait(100);
    scrollTo(0);
    await wait(149);
    expect(onLoadMore).not.toHaveBeenCalled();
    expect(scroller).toHaveClass("is-scrolling");

    await wait(1);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(scroller).not.toHaveClass("is-scrolling");

    // virtua's own end, once the wheel stops, adds nothing.
    await virtuaScrollEnd();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(onScrollRangeChange).toHaveBeenCalledTimes(1);
  });

  it("fetches newer history at rest too", async () => {
    const onLoadAfter = vi.fn();
    await renderList({ hasMore: false, isDetached: true, onLoadAfter });

    scrollTo(3600);
    await wait(150);

    expect(onLoadAfter).toHaveBeenCalledTimes(1);
  });

  it("waits for virtua's scroll end while a finger is down", async () => {
    const { onLoadMore, scroller } = await renderList();

    fireEvent.touchStart(scroller, { touches: [{}] });
    scrollTo(0);
    await wait(1000);
    expect(onLoadMore).not.toHaveBeenCalled();
    expect(scroller).toHaveClass("is-scrolling");

    fireEvent.touchEnd(scroller, { touches: [] });
    expect(onLoadMore).not.toHaveBeenCalled();
    await virtuaScrollEnd();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("tells virtua before paint when the history intro moves the rows", async () => {
    const { scroller, view } = await renderList();
    const moved = vi.fn();
    scroller.addEventListener("scroll", moved);

    await act(async () => {
      view.rerender(<VirtualMessageList {...listProps({ hasMore: false })} />);
    });

    expect(moved).toHaveBeenCalledTimes(1);
  });

  it("drops the wait when the channel changes", async () => {
    const { onLoadMore, scroller, view } = await renderList();

    scrollTo(0);
    view.rerender(
      <VirtualMessageList
        {...listProps({
          onLoadMore,
          messages: [{ ...message, id: "other", channel_id: "channel-2" }],
        })}
      />,
    );
    await wait(1000);

    expect(onLoadMore).not.toHaveBeenCalled();
    expect(scroller).not.toHaveClass("is-scrolling");
  });

  it("drops the wait when the list is remounted or removed", async () => {
    const { onLoadMore, view } = await renderList();

    scrollTo(0);
    view.rerender(
      <VirtualMessageList
        {...listProps({ onLoadMore, initialScrollMessageId: "message-1" })}
      />,
    );
    expect(vi.getTimerCount()).toBe(0);

    scrollTo(0);
    view.unmount();
    await wait(1000);

    expect(onLoadMore).not.toHaveBeenCalled();
  });
});

// Rows are 100px in a 400px list, and the history intro is 131px.
describe("VirtualMessageList holding the reader", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
    virtuaCallbacks.isMounted = undefined;
    virtuaCallbacks.scrollToIndex.mockClear();
    setMessageListScrolling(false);
  });

  const rows = (...numbers: number[]) =>
    numbers.map((n) => ({ ...message, id: `m${n}` }));
  const all = Array.from({ length: 12 }, (_, n) => n);
  const without = (...gone: number[]) =>
    rows(...all.filter((n) => !gone.includes(n)));

  async function renderAt(top: number | "bottom") {
    const view = render(
      <VirtualMessageList {...listProps({ messages: rows(...all) })} />,
    );
    await flushRestore();
    const virtualizer = screen.getByTestId("virtualizer");
    const scroller = virtualizer.parentElement!;
    const mounted = () => [...scroller.querySelectorAll("[data-row-id]")];
    const intro = () => (scroller.firstElementChild === virtualizer ? 0 : 131);
    const height = () => intro() + mounted().length * 100;
    let scrollTop = 0;
    const gaps = new Map<string, number>();
    Object.defineProperties(scroller, {
      clientHeight: { get: () => 400 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => Math.min(scrollTop, Math.max(0, height() - 400)),
        set: (value: number) => {
          scrollTop = Math.max(0, value);
        },
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement === scroller && this !== virtualizer
          ? 131
          : 0;
      },
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        if (this === scroller) return new DOMRect(0, 0, 300, 400);
        const row = this.closest("[data-row-id]");
        const index = row ? mounted().indexOf(row) : -1;
        if (index < 0) return new DOMRect();
        const gap = this === row ? 0 : (gaps.get(this.id) ?? 0);
        const top = intro() + index * 100 - scroller.scrollTop;
        return new DOMRect(0, top + gap, 300, 100 - gap);
      },
    );
    if (top === "bottom") {
      scroller.scrollTop = height() - 400;
    } else {
      scroller.scrollTop = top;
      act(() => {
        virtuaCallbacks.onScroll?.(top);
      });
    }
    const told = vi.fn();
    scroller.addEventListener("scroll", told);
    // Async, so virtua has been told by the time it resolves.
    const update = (
      overrides: Partial<ComponentProps<typeof VirtualMessageList>>,
    ) =>
      act(async () => {
        view.rerender(<VirtualMessageList {...listProps(overrides)} />);
      });
    return { scroller, told, update, gaps };
  }

  it("holds the row in view when a message above is deleted", async () => {
    const { scroller, told, update } = await renderAt(500);

    await update({ messages: without(1) });

    expect(scroller.scrollTop).toBe(400);
    expect(told).toHaveBeenCalled();
  });

  it("holds it when several rows go at once", async () => {
    const { scroller, update } = await renderAt(500);

    await update({ messages: without(1, 2, 3) });

    expect(scroller.scrollTop).toBe(200);
  });

  it("puts the next row where a deleted top row was in view", async () => {
    const { scroller, update } = await renderAt(550);

    await update({ messages: without(5) });

    expect(scroller.scrollTop).toBe(500);
  });

  it("places the message itself when it gains a header's gap", async () => {
    const { scroller, update, gaps } = await renderAt(550);
    gaps.set("message-m6", 16);

    await update({ messages: without(5) });

    expect(scroller.scrollTop).toBe(516);
  });

  it("holds it when a new message comes with the delete", async () => {
    const { scroller, update } = await renderAt(500);

    await update({ messages: [...without(1), ...rows(12)] });

    expect(scroller.scrollTop).toBe(400);
  });

  it("holds it when an older page comes with the delete", async () => {
    const { scroller, update } = await renderAt(500);

    await update({ messages: [...rows(-2, -1), ...without(1)] });

    expect(scroller.scrollTop).toBe(600);
  });

  it("corrects once when the history intro comes with the delete", async () => {
    const { scroller, update } = await renderAt(500);

    await update({ messages: without(1), hasMore: false });

    expect(scroller.scrollTop).toBe(531);
  });

  it("asks virtua for the row when the delete unmounted it", async () => {
    const { update } = await renderAt(470);
    virtuaCallbacks.isMounted = (index) => index !== 4;

    await update({ messages: without(1) });

    expect(virtuaCallbacks.scrollToIndex).toHaveBeenCalledWith(4, {
      align: "start",
      offset: -30,
    });
  });

  it("stays at the bottom for a reader who was there", async () => {
    const { update } = await renderAt("bottom");

    await update({ messages: [...without(1), ...rows(12, 13)] });

    // virtua's scroll to the end follows rows that are measured later.
    expect(virtuaCallbacks.scrollToIndex).toHaveBeenCalledWith(12, {
      align: "end",
    });
  });

  it("does not move for a delete below the reader", async () => {
    const { scroller, told, update } = await renderAt(500);

    await update({ messages: without(11) });

    expect(scroller.scrollTop).toBe(500);
    expect(told).not.toHaveBeenCalled();
  });

  it("leaves another channel's rows alone", async () => {
    const { scroller, told, update } = await renderAt(500);

    await update({
      messages: rows(...all).map((row) => ({
        ...row,
        id: `other-${row.id}`,
        channel_id: "channel-2",
      })),
    });

    expect(scroller.scrollTop).toBe(500);
    expect(told).not.toHaveBeenCalled();
  });
});

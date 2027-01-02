// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  createRef,
  forwardRef,
  useEffect,
  useImperativeHandle,
  type ComponentProps,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const virtuaCallbacks = vi.hoisted(() => ({
  onScroll: undefined as ((offset: number) => void) | undefined,
  onScrollEnd: undefined as (() => void) | undefined,
  scrollToIndex: vi.fn(),
  isMounted: undefined as ((index: number) => boolean) | undefined,
  /** The first row in view, and what the list last asked of its row sizes. */
  firstInView: 0,
  shift: undefined as boolean | undefined,
  /** Stand in for virtua's own correction, and say while it is being made. */
  corrects: false,
  correcting: false,
  /** A move of the list that reaches no scroll event before the commit ends. */
  drift: undefined as (() => void) | undefined,
  /** The position virtua works from. */
  offset: undefined as number | undefined,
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
      shift?: boolean;
    }
  >(
    (
      { children, data, keepMounted = [], onScroll, onScrollEnd, shift },
      ref,
    ) => {
      const box = useRef<HTMLDivElement>(null);
      const size = useRef(data?.length ?? 0);
      // Under `shift`, virtua takes what went from the start off the position.
      useLayoutEffect(() => {
        virtuaCallbacks.shift = shift;
        const gone = size.current - (data?.length ?? 0);
        size.current = data?.length ?? 0;
        if (gone > 0) virtuaCallbacks.drift?.();
        if (!virtuaCallbacks.corrects || !shift || gone <= 0) return;
        virtuaCallbacks.correcting = true;
        box.current?.parentElement?.scrollBy({ top: -100 * gone });
        virtuaCallbacks.correcting = false;
      });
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
          findItemIndex: () => virtuaCallbacks.firstInView,
          // Every row is 100 high.
          getItemOffset: (index: number) => index * 100,
          get scrollOffset() {
            return virtuaCallbacks.offset ?? 0;
          },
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
        <div
          ref={box}
          data-testid="virtualizer"
          data-keep-mounted={keepMounted.join(",")}
        >
          {content}
        </div>
      );
    },
  ),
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
import { ListHold } from "../list-hold";
import VirtualMessageList, {
  type VirtualMessageListHandle,
} from "../VirtualMessageList";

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
    expect(onScrollRangeChange).toHaveBeenCalledWith(message.id, 0, false);
  });
});

// virtua's scroll end never comes while a wheel keeps turning at the top, so
// the list counts itself at rest after the last real scroll event.
describe("VirtualMessageList at rest", () => {
  afterEach(() => {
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

  // A load that fails changes nothing the list shows, so nothing here may ask
  // again until the reader moves.
  it("asks once while it rests at the top and nothing comes", async () => {
    const { onLoadMore, scroller, view } = await renderList();

    scrollTo(0);
    await wait(150);
    for (const loading of [true, false]) {
      view.rerender(
        <VirtualMessageList {...listProps({ onLoadMore, loading })} />,
      );
    }
    await virtuaScrollEnd();
    await wait(10_000);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(scroller).not.toHaveClass("is-scrolling");

    scrollTo(20);
    await wait(150);
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it("fetches newer history at rest too", async () => {
    const onLoadAfter = vi.fn();
    await renderList({ hasMore: false, isDetached: true, onLoadAfter });

    scrollTo(3600);
    await wait(150);

    expect(onLoadAfter).toHaveBeenCalledTimes(1);
  });

  // A failed load of newer messages is a row over the bottom edge, with a
  // button above it. The list ends later, so the last message clears both.
  it("ends later under a row on its bottom edge, and asks for nothing", async () => {
    const onLoadAfter = vi.fn();
    const detached = { hasMore: false, isDetached: true, onLoadAfter };
    const { scroller, view } = await renderList(detached);
    expect(scroller).toHaveClass("pb-2");

    for (const endSpace of [true, false]) {
      view.rerender(
        <VirtualMessageList {...listProps({ ...detached, endSpace })} />,
      );
      expect(scroller).toHaveClass(endSpace ? "pb-22" : "pb-2");
      expect(scroller).not.toHaveClass(endSpace ? "pb-2" : "pb-22");
      await wait(10_000);
    }
    expect(onLoadAfter).not.toHaveBeenCalled();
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
    // jsdom neither lays the intro out nor scrolls.
    let top = 0;
    Object.defineProperty(scroller, "scrollTop", {
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 131,
    });

    await act(async () => {
      view.rerender(<VirtualMessageList {...listProps({ hasMore: false })} />);
    });

    Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
    expect(top).toBe(131);
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it("drops the wait when the channel changes", async () => {
    const { onLoadMore, view } = await renderList();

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
    // The other channel has a list of its own.
    expect(screen.getByTestId("virtualizer").parentElement).not.toHaveClass(
      "is-scrolling",
    );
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
  // jsdom has no element scrolling; virtua moves the list with these.
  beforeEach(() => {
    Object.assign(HTMLElement.prototype, {
      scrollTo(this: HTMLElement, to: ScrollToOptions) {
        this.scrollTop = to.top ?? this.scrollTop;
      },
      scrollBy(this: HTMLElement, by: ScrollToOptions) {
        this.scrollTop += by.top ?? 0;
      },
    });
  });
  afterEach(() => {
    // A test that fails on a fake clock must not leave it to the next.
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollBy");
    Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
    virtuaCallbacks.isMounted = undefined;
    virtuaCallbacks.firstInView = 0;
    virtuaCallbacks.corrects = false;
    virtuaCallbacks.drift = undefined;
    virtuaCallbacks.offset = undefined;
    virtuaCallbacks.scrollToIndex.mockReset();
    setMessageListScrolling(false);
  });

  const rows = (...numbers: number[]) =>
    numbers.map((n) => ({ ...message, id: `m${n}` }));
  const all = Array.from({ length: 12 }, (_, n) => n);
  const without = (...gone: number[]) =>
    rows(...all.filter((n) => !gone.includes(n)));

  async function renderAt(top: number | "bottom") {
    const list = createRef<VirtualMessageListHandle>();
    const view = render(
      <VirtualMessageList
        ref={list}
        {...listProps({ messages: rows(...all) })}
      />,
    );
    await flushRestore();
    const virtualizer = screen.getByTestId("virtualizer");
    const scroller = virtualizer.parentElement!;
    const mounted = () => [...scroller.querySelectorAll("[data-row-id]")];
    const intro = () => (scroller.firstElementChild === virtualizer ? 0 : 131);
    // What virtua has yet to measure: more below the rows, or above them.
    const late = { below: 0, above: 0 };
    const height = () =>
      intro() + late.above + mounted().length * 100 + late.below;
    let scrollTop = 0;
    const writes = { ours: 0 };
    const gaps = new Map<string, number>();
    Object.defineProperties(scroller, {
      clientHeight: { get: () => 400 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => Math.min(scrollTop, Math.max(0, height() - 400)),
        set: (value: number) => {
          if (!virtuaCallbacks.correcting) writes.ours += 1;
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
        const top = intro() + late.above + index * 100 - scroller.scrollTop;
        return new DOMRect(0, top + gap, 300, 100 - gap);
      },
    );
    const end = () => height() - 400;
    const scrolled = () =>
      act(() => {
        virtuaCallbacks.onScroll?.(scroller.scrollTop);
      });
    /** The reader moves the list: no script asked for it. */
    const readerAt = (to: number) => {
      scroller.scrollTop = to;
      scrolled();
    };
    // A list opens at its end; scrolled-up readers got there from it.
    readerAt(end());
    if (top !== "bottom") readerAt(top);
    /** virtua writes the rows' height once it has measured them. */
    const measured = (change: Partial<typeof late>) =>
      act(async () => {
        Object.assign(late, change);
        virtualizer.style.height = `${height()}px`;
      });
    const told = vi.fn();
    scroller.addEventListener("scroll", told);
    // Async, so virtua has been told by the time it resolves.
    const update = (
      overrides: Partial<ComponentProps<typeof VirtualMessageList>>,
    ) =>
      act(async () => {
        view.rerender(
          <VirtualMessageList ref={list} {...listProps(overrides)} />,
        );
      });
    return {
      scroller,
      told,
      writes,
      update,
      gaps,
      late,
      end,
      list,
      measured,
      readerAt,
      scrolled,
    };
  }

  it("waits for the measured end when following a late append", async () => {
    const { list, update, end, readerAt } = await renderAt("bottom");
    const onAtBottom = vi.fn();
    expect(list.current!.atReadEnd()).toBe(true);
    await update({ messages: rows(...all, 12), onAtBottom });
    // The virtualizer received scrollToIndex but hasn't moved yet.
    expect(list.current!.atReadEnd()).toBe(false);
    expect(onAtBottom).not.toHaveBeenCalled();
    readerAt(end());
    expect(list.current!.atReadEnd()).toBe(true);
    readerAt(end());
    expect(onAtBottom).toHaveBeenCalledExactlyOnceWith(true, "settled");
  });

  it("does not read the old end at the start of a jump", async () => {
    const { list, readerAt } = await renderAt("bottom");
    act(() => list.current!.scrollToMessageId("m3"));
    expect(list.current!.atReadEnd()).toBe(false);
    readerAt(200);
    expect(list.current!.atReadEnd()).toBe(false);
  });

  it("holds the row in view when a message above is deleted", async () => {
    const { scroller, told, update } = await renderAt(500);

    await update({ messages: without(1) });

    expect(scroller.scrollTop).toBe(400);
    expect(told).toHaveBeenCalled();
  });

  // Firefox drops a scroll that has not started when a script writes the
  // position, so a removal above the view must cost virtua's one write only.
  it("writes no position of its own when rows go from above", async () => {
    const { scroller, update, writes } = await renderAt(500);
    virtuaCallbacks.firstInView = 5;
    virtuaCallbacks.corrects = true;
    writes.ours = 0;

    await update({ messages: without(1) });

    expect(scroller.scrollTop).toBe(400);
    expect(writes.ours).toBe(0);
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
    const { scroller, update, end } = await renderAt("bottom");

    await update({ messages: [...without(1), ...rows(12, 13)] });

    expect(scroller.scrollTop).toBe(end());
  });

  it("does not move for a delete below the reader", async () => {
    const { scroller, told, update } = await renderAt(500);

    await update({ messages: without(11) });

    expect(scroller.scrollTop).toBe(500);
    expect(told).not.toHaveBeenCalled();
  });

  it("does not hold a place from one channel in another", async () => {
    const { told, update } = await renderAt(500);

    await update({
      messages: rows(...all).map((row) => ({
        ...row,
        id: `other-${row.id}`,
        channel_id: "channel-2",
      })),
    });

    expect(told).not.toHaveBeenCalled();
  });

  it("opens another channel at its end", async () => {
    const { update } = await renderAt(500);
    virtuaCallbacks.scrollToIndex.mockClear();

    await update({
      messages: rows(...all).map((row) => ({
        ...row,
        id: `other-${row.id}`,
        channel_id: "channel-2",
      })),
    });
    await flushRestore();

    expect(virtuaCallbacks.scrollToIndex).toHaveBeenCalledWith(11, {
      align: "end",
      smooth: false,
    });
  });

  it("follows rows that are measured late", async () => {
    const { scroller, measured, end } = await renderAt("bottom");

    await measured({ below: 26 });

    expect(scroller.scrollTop).toBe(end());
  });

  it("keeps the bottom when a scripted scroll lands short of it", async () => {
    const { scroller, update, scrolled, measured, end } =
      await renderAt("bottom");

    // virtua scrolls with the sizes of the rows that were there before.
    scroller.scrollTo({ top: end() - 178 });
    scrolled();
    await update({ messages: without(9) });
    expect(scroller.scrollTop).toBe(end());

    await update({ messages: [...without(9), ...rows(12)] });
    await measured({ below: 26 });
    expect(scroller.scrollTop).toBe(end());
  });

  it("lets a reader who scrolls up leave the bottom", async () => {
    const { scroller, readerAt, measured } = await renderAt("bottom");

    readerAt(500);
    await measured({ below: 26 });

    expect(scroller.scrollTop).toBe(500);
  });

  it("puts a held row back when rows above are measured late", async () => {
    const { scroller, update, measured } = await renderAt(500);

    await update({ messages: without(1) });
    await measured({ above: 62 });

    expect(scroller.scrollTop).toBe(462);
  });

  it.each<[string, WheelEventInit]>([
    ["sideways", { deltaX: 100 }],
    ["that zooms", { deltaY: -100, ctrlKey: true }],
  ])("still holds a row after a wheel %s", async (_, init) => {
    const { scroller, update, measured } = await renderAt(500);

    await update({ messages: without(1) });
    fireEvent.wheel(scroller, init);
    await measured({ above: 62 });

    expect(scroller.scrollTop).toBe(462);
  });

  it("measures virtua's correction from the position virtua works from", async () => {
    const { scroller } = await renderAt(500);
    fireEvent.touchStart(scroller);
    virtuaCallbacks.offset = 450;

    // 100px of correction, written as a position, as virtua does at either end.
    act(() => void scroller.scrollTo({ top: 550, behavior: "instant" }));

    expect(scroller.scrollTop).toBe(600);
  });

  it("does not move a reader for a held row that left the page and came back", async () => {
    const { scroller, update, measured, readerAt } = await renderAt(500);

    await update({ messages: without(1) });
    fireEvent.wheel(scroller, { deltaY: -100 });
    readerAt(200);
    // Far enough that the row is not rendered; one between changes height.
    virtuaCallbacks.isMounted = (index) => index !== 4;
    await update({ messages: without(1) });
    await measured({ above: 62 });
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    virtuaCallbacks.isMounted = undefined;
    await update({ messages: without(1) });
    fireEvent.wheel(scroller, { deltaY: -100 });
    readerAt(400);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    await measured({ above: 62 });

    expect(scroller.scrollTop).toBe(400);
  });

  // virtua can drop the held row from what it renders a little after the
  // commit, while it measures; only it can bring the row back.
  it("asks virtua once for a held row that drops out after the commit", async () => {
    const { scroller, told, update, measured } = await renderAt(530);
    await update({ messages: without(1) });
    virtuaCallbacks.scrollToIndex.mockClear();
    virtuaCallbacks.scrollToIndex.mockImplementation(() => {
      scroller.scrollTo({ top: 431 });
    });

    virtuaCallbacks.isMounted = (index) => index !== 5;
    await update({ messages: without(1) });
    told.mockClear();
    await measured({ below: 1 });
    await measured({ below: 2 });

    expect(virtuaCallbacks.scrollToIndex.mock.calls).toEqual([
      [5, { align: "start", offset: -70 }],
    ]);
    // virtua is told before the paint, so the rows are there for it.
    expect(told).toHaveBeenCalled();
  });

  it("does not start a jump again that the halt found over", async () => {
    const { list, scroller, update } = await renderAt("bottom");
    act(() => list.current?.scrollToMessageId("m6", "center", "auto"));
    virtuaCallbacks.scrollToIndex.mockClear();
    virtuaCallbacks.drift = () => {
      scroller.scrollTop = 100;
    };

    await update({ messages: without(1) });
    await flushRestore();
    await flushRestore();

    expect(virtuaCallbacks.scrollToIndex).not.toHaveBeenCalled();
  });

  /** A `ListHold` on a list of its own, 4000 high. */
  function holder(top = 500, content: Element | null = null) {
    const at = { top };
    const scroller = document.createElement("div");
    Object.defineProperties(scroller, {
      clientHeight: { get: () => 400 },
      scrollHeight: { get: () => 4000 },
      scrollTop: {
        get: () => at.top,
        set: (value: number) => {
          at.top = value;
        },
      },
    });
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo;
    const atEnd = { current: false };
    const hold = new ListHold(atEnd, { current: false });
    const stopped = vi.fn();
    hold.onJumpStopped = stopped;
    const detach = hold.attach(scroller, content);
    return { at, scroller, scrollTo, atEnd, hold, stopped, detach };
  }

  /** A held row that is not rendered, with virtua's scroll aimed at it. */
  function seeking(content: Element | null = null) {
    vi.useFakeTimers();
    const list = holder(500, content);
    const aim = { top: 900, moved: false };
    const seek = () => () => ({ ...aim });
    const keep = () => list.hold.keep({ id: "m1", y: 0 }, seek);
    keep();
    /** True when a write of virtua's reaches the list. */
    const lands = (top: number) => {
      list.scrollTo.mockClear();
      list.scroller.scrollTo({ top });
      return list.scrollTo.mock.calls.length > 0;
    };
    /** A turn of the wheel that moves the list, and its scroll event. */
    const wheel = () => {
      fireEvent.wheel(list.scroller, { deltaY: -100 });
      list.scroller.scrollTop -= 100;
      list.hold.scrolled();
    };
    return { ...list, aim, keep, lands, wheel };
  }

  it("drops virtua's writes to a sought row once the reader moves", async () => {
    const { aim, lands, wheel, detach } = seeking();
    expect(lands(900)).toBe(true);

    wheel();

    expect(lands(900)).toBe(false);
    expect(lands(899.8)).toBe(false);
    expect(lands(899)).toBe(true);
    // Measured rows moved the row, and virtua's target with it.
    aim.top = 950;
    expect(lands(950)).toBe(false);
    expect(lands(900)).toBe(true);
    // Still theirs once the wheel is at rest.
    await vi.advanceTimersByTimeAsync(200);
    expect(lands(950)).toBe(false);
    detach();
  });

  it("drops them while input moves nothing, and no longer", async () => {
    const { scroller, lands, detach } = seeking();

    fireEvent.wheel(scroller, { deltaY: -100 });
    expect(lands(900)).toBe(false);

    await vi.advanceTimersByTimeAsync(200);
    expect(lands(900)).toBe(true);
    detach();
  });

  it("lets them through after a press that moves nothing", () => {
    const { scroller, lands, detach } = seeking();

    fireEvent.pointerDown(scroller.appendChild(document.createElement("div")));

    expect(lands(900)).toBe(true);
    detach();
  });

  it("drops them once the row number is another row's", () => {
    const { aim, lands, detach } = seeking();

    aim.moved = true;

    expect(lands(900)).toBe(false);
    expect(lands(700)).toBe(true);
    detach();
  });

  it.each([
    ["a jump", (hold: ListHold) => hold.startJump("m1", {}, false)],
    ["any other scroll asked of virtua", (hold: ListHold) => hold.forget()],
  ])("lets %s write the same number", (_, ask) => {
    const { hold, lands, wheel, detach } = seeking();
    wheel();

    ask(hold as ListHold);

    expect(lands(900)).toBe(true);
    detach();
  });

  it("lets a new seek of the same row write", async () => {
    const { keep, lands, wheel, detach } = seeking();
    wheel();
    await vi.advanceTimersByTimeAsync(200);

    keep();

    expect(lands(900)).toBe(true);
    detach();
  });

  it("lets a seek made straight after a wheel write", () => {
    const { keep, lands, wheel, detach } = seeking();
    wheel();

    keep();

    expect(lands(900)).toBe(true);
    detach();
  });

  it("does not judge a new scroll's writes by the last one's target", () => {
    const { hold, scroller, scrollTo, aim, detach } = seeking();
    aim.moved = true;
    scrollTo.mockClear();

    // The next removal keeps a row where the last target was, and this scroll
    // is written before the call that makes it returns.
    hold.keep({ id: "m2", y: 0 }, () => {
      scroller.scrollTo({ top: 900 });
      return () => ({ top: 900, moved: false });
    });

    expect(scrollTo).toHaveBeenCalledWith({ top: 900 });
    detach();
  });

  it("still drops them when the list becomes another", () => {
    const { hold, lands, detach } = seeking();

    hold.reset();

    expect(lands(900)).toBe(false);
    detach();
  });

  it("forgets the target once virtua has stopped measuring", async () => {
    const content = document.createElement("div");
    const { lands, wheel, detach } = seeking(content);
    wheel();

    await vi.advanceTimersByTimeAsync(200);
    content.style.height = "10px";
    await vi.advanceTimersByTimeAsync(200);
    expect(lands(900)).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(lands(900)).toBe(true);
    detach();
  });

  it("does not take a glide's own move for the reader's when it halts it", () => {
    const { at, scroller, hold, stopped, detach } = holder();
    hold.startJump("m1", {}, true);
    scroller.scrollTo({ top: 2000, behavior: "smooth" });
    // The glide has gone on; its scroll event is not here yet.
    at.top = 900;

    hold.halt();

    expect(stopped).not.toHaveBeenCalled();
    expect(hold.jump).not.toBeNull();
    detach();
  });

  // A busy page can run the wait's timer before the glide's scroll events.
  it("leaves a glide alone when its scroll events come late", () => {
    vi.useFakeTimers();
    const { at, scroller, scrollTo, atEnd, hold, detach } = holder();
    hold.startJump("m1", {}, true);
    scroller.scrollTo({ top: 100, behavior: "smooth" });
    hold.aimed();

    vi.advanceTimersByTime(1000);
    for (const top of [300, 100]) {
      at.top = top;
      hold.scrolled();
    }
    vi.advanceTimersByTime(1000);

    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(at.top).toBe(100);
    expect(atEnd.current).toBe(false);
    detach();
  });

  it.each([
    [
      "its rows cached",
      [
        [12, null],
        [12, "m5"],
      ],
    ],
    [
      "its rows briefly gone",
      [
        [0, null],
        [12, "m5"],
      ],
    ],
    [
      "its rows late",
      [
        [0, "m5"],
        [12, "m5"],
      ],
    ],
  ] as const)(
    "goes back to a saved place from another channel, %s",
    async (_, steps) => {
      const { update } = await renderAt("bottom");
      await update({
        messages: rows(20, 21).map((m) => ({ ...m, channel_id: "channel-2" })),
      });
      await flushRestore();
      virtuaCallbacks.scrollToIndex.mockClear();

      for (const [count, initialScrollMessageId] of steps) {
        await update({
          messages: rows(...all.slice(0, count)),
          initialScrollMessageId,
          initialScrollAlign: "start",
        });
      }
      for (let frame = 0; frame < 4; frame++) await flushRestore();

      expect(virtuaCallbacks.scrollToIndex).toHaveBeenLastCalledWith(5, {
        align: "start",
        smooth: false,
      });
    },
  );

  /** A list that has another channel open, and the hold it keeps readers with. */
  async function onAnotherChannel() {
    const attach = vi.spyOn(ListHold.prototype, "attach");
    const { update, list } = await renderAt("bottom");
    const hold = attach.mock.contexts[0] as ListHold<unknown>;
    await update({
      messages: rows(20, 21).map((m) => ({ ...m, channel_id: "channel-2" })),
    });
    const toEnd = vi.spyOn(ListHold.prototype, "toEnd");
    virtuaCallbacks.scrollToIndex.mockClear();
    return { update, hold, toEnd, list };
  }
  const saved = {
    messages: rows(...all),
    initialScrollMessageId: "m5",
    initialScrollAlign: "start",
  } as const;

  // The channel's rows come before its target, which is at first the last
  // channel's, then none.
  it.each([
    [
      "rows at hand",
      [
        {
          messages: rows(...all),
          initialScrollMessageId: "BOTTOM",
          awaitingTarget: true,
        },
        saved,
      ],
    ],
    [
      "rows late",
      [
        {
          messages: [],
          initialScrollMessageId: "BOTTOM",
          awaitingTarget: true,
        },
        { messages: [], awaitingTarget: true },
        { messages: rows(...all), awaitingTarget: true },
        saved,
      ],
    ],
  ] as const)(
    "never has a saved place's list at its end first, %s",
    async (_, steps) => {
      const { update, hold, toEnd } = await onAnotherChannel();
      await flushRestore();
      virtuaCallbacks.scrollToIndex.mockClear();
      toEnd.mockClear();

      for (const step of steps) {
        await update({ ...step, messages: [...step.messages] });
        expect(hold.atEnd.current).toBe(false);
        for (let frame = 0; frame < 4; frame++) await flushRestore();
      }

      expect(toEnd).not.toHaveBeenCalled();
      expect(virtuaCallbacks.scrollToIndex).toHaveBeenCalled();
      for (const call of virtuaCallbacks.scrollToIndex.mock.calls)
        expect(call).toEqual([5, { align: "start", smooth: false }]);
    },
  );

  const calls = () => virtuaCallbacks.scrollToIndex.mock.calls;
  const restored = { ...saved, restoresSavedPlace: true };
  const settle = async () => {
    for (let frame = 0; frame < 4; frame++) await flushRestore();
  };

  it.each([false, true])(
    "reports only the final placement without a scroll event (replacement jump: %s)",
    async (replace) => {
      const { update, list } = await onAnotherChannel();
      await flushRestore();
      const onAtBottom = vi.fn();
      await update({ ...restored, onAtBottom });
      await flushRestore();
      // A scroll while the target is still being placed isn't the arrival.
      act(() => virtuaCallbacks.onScroll?.(0));
      expect(onAtBottom).not.toHaveBeenCalled();
      if (replace) {
        act(() =>
          list.current!.scrollToMessageId("m3", "start", "auto", false),
        );
      }
      const scroller = screen.getByTestId("virtualizer").parentElement!;
      Object.defineProperties(scroller, {
        clientHeight: { get: () => 400 },
        scrollHeight: { get: () => 1100 },
        scrollTop: { value: 400, writable: true },
      });
      await settle();
      expect(onAtBottom).toHaveBeenCalledExactlyOnceWith(false, "opened");
      scroller.scrollTop = 700;
      act(() => virtuaCallbacks.onScroll?.(700));
      expect(onAtBottom).toHaveBeenLastCalledWith(true, "scroll");
    },
  );

  it.each([true, false])(
    "a move to the bottom finishes the opening (jump timer fired: %s)",
    async (timerFired) => {
      const { update, list, hold } = await onAnotherChannel();
      await flushRestore();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const onAtBottom = vi.fn();
      const onInitialScrollSettled = vi.fn();
      await update({ ...restored, onAtBottom, onInitialScrollSettled });
      await flushRestore();
      await flushRestore();
      expect(hold.jump?.aimed).toBe(true);
      // On a busy page the quiet timer can beat the two remaining frames.
      if (timerFired) {
        act(() => {
          vi.advanceTimersByTime(200);
        });
        expect(hold.jump).toBeNull();
      }
      const scroller = screen.getByTestId("virtualizer").parentElement!;
      Object.defineProperties(scroller, {
        clientHeight: { get: () => 400 },
        scrollHeight: { get: () => 1100 },
        scrollTop: { value: 400, writable: true },
      });
      // The first ask lands short. Only the repeat reaches the end.
      virtuaCallbacks.scrollToIndex
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          scroller.scrollTop = 700;
        });
      await act(async () => list.current!.scrollToBottom("auto"));
      expect(onAtBottom).not.toHaveBeenCalled();
      await settle();
      expect(onAtBottom).toHaveBeenCalledExactlyOnceWith(true, "opened");
      expect(onInitialScrollSettled).toHaveBeenCalledTimes(1);
      act(() => virtuaCallbacks.onScroll?.(700));
      scroller.scrollTop = 400;
      act(() => virtuaCallbacks.onScroll?.(400));
      expect(onAtBottom).toHaveBeenLastCalledWith(false, "scroll");
    },
  );

  it("aims a saved place 1 px into its row, on every attempt", async () => {
    const { update } = await onAnotherChannel();
    await flushRestore();
    virtuaCallbacks.scrollToIndex.mockClear();

    await update({ ...restored, messages: [...restored.messages] });
    await settle();

    expect(calls().length).toBeGreaterThan(1);
    for (const call of calls())
      expect(call).toEqual([5, { align: "start", smooth: false, offset: 1 }]);
  });

  it("keeps that pixel when removed rows aim the restore again", async () => {
    const { update } = await onAnotherChannel();
    await flushRestore();
    await update({ ...restored, messages: [...restored.messages] });
    virtuaCallbacks.scrollToIndex.mockClear();

    await update({ ...restored, messages: without(1) });
    await settle();

    expect(calls().length).toBeGreaterThan(1);
    for (const call of calls())
      expect(call).toEqual([4, { align: "start", smooth: false, offset: 1 }]);
  });

  it.each([
    ["a jump's place", { initialScrollAlign: "center" }],
    ["a place at the last row", { initialScrollAlign: "end" }],
  ] as const)("adds no pixel to %s", async (_, target) => {
    const { update } = await onAnotherChannel();
    await flushRestore();
    virtuaCallbacks.scrollToIndex.mockClear();

    await update({ ...restored, ...target, messages: rows(...all) });
    await settle();

    expect(calls().length).toBeGreaterThan(0);
    for (const call of calls()) expect(call[1].offset).toBeUndefined();
  });

  it("adds no pixel to a jump made from a restored list", async () => {
    const { list, update } = await renderAt("bottom");
    await update({
      messages: rows(20, 21).map((m) => ({ ...m, channel_id: "channel-2" })),
    });
    await update({ ...restored, messages: rows(...all) });
    await settle();
    virtuaCallbacks.scrollToIndex.mockClear();

    act(() => list.current?.scrollToMessageId("m6", "center", "auto"));

    expect(calls().length).toBeGreaterThan(0);
    for (const call of calls()) expect(call[1].offset).toBeUndefined();
  });

  it("does not run the last list's opening on the next one", async () => {
    // No frame has passed: the other channel is still settling at its end.
    const { update } = await onAnotherChannel();

    await update({ messages: rows(...all), awaitingTarget: true });
    await update(saved);
    for (let frame = 0; frame < 4; frame++) await flushRestore();

    for (const call of virtuaCallbacks.scrollToIndex.mock.calls)
      expect(call).toEqual([5, { align: "start", smooth: false }]);
  });

  it.each(["BOTTOM", null])(
    "opens at its end once the target says so: %s",
    async (initialScrollMessageId) => {
      const { update, hold } = await onAnotherChannel();
      await flushRestore();
      virtuaCallbacks.scrollToIndex.mockClear();
      const settled = vi.fn();
      const open = {
        messages: rows(...all),
        initialScrollMessageId,
        onInitialScrollSettled: settled,
      };

      await update({ ...open, awaitingTarget: true });
      for (let frame = 0; frame < 4; frame++) await flushRestore();
      expect(virtuaCallbacks.scrollToIndex).not.toHaveBeenCalled();
      expect(settled).not.toHaveBeenCalled();

      await update(open);
      for (let frame = 0; frame < 4; frame++) await flushRestore();
      expect(virtuaCallbacks.scrollToIndex).toHaveBeenLastCalledWith(11, {
        align: "end",
        smooth: false,
      });
      expect(settled).toHaveBeenCalledTimes(1);
      expect(hold.atEnd.current).toBe(true);

      await update({ ...open, messages: rows(...all, 12) });
      expect(virtuaCallbacks.scrollToIndex).toHaveBeenLastCalledWith(12, {
        align: "end",
        smooth: false,
      });
    },
  );

  /** A smooth jump up from the end, asked for and not yet moving. */
  function jumpFromEnd() {
    vi.useFakeTimers();
    const list = holder(3600);
    list.atEnd.current = true;
    list.hold.startJump("m1", {}, true);
    list.scroller.scrollTo({ top: 100, behavior: "smooth" });
    list.hold.aimed();
    return list;
  }

  // A busy page runs the wait before the glide's first frame and first scroll
  // event, with the list still at the end.
  it("does not call a glide over before its first frame", () => {
    const { at, scrollTo, atEnd, hold, detach } = jumpFromEnd();

    vi.advanceTimersByTime(150);
    // virtua measures a row.
    hold.hold();
    expect(at.top).toBe(3600);

    at.top = 2000;
    vi.advanceTimersByTime(50);
    expect(hold.jump).not.toBeNull();
    at.top = 100;
    hold.scrolled();
    vi.advanceTimersByTime(1000);

    expect(hold.jump).toBeNull();
    expect(atEnd.current).toBe(false);
    expect(at.top).toBe(100);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    detach();
  });

  /** Frames drawn by hand, `ms` apart. */
  function drawnFrames(ms: number) {
    const due = new Map<number, FrameRequestCallback>();
    let id = 0;
    let now = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
      due.set(++id, run);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((n) => {
      due.delete(n);
    });
    return (count: number) => {
      for (let i = 0; i < count; i++) {
        vi.advanceTimersByTime(ms);
        now += ms;
        const runs = [...due.values()];
        due.clear();
        for (const run of runs) run(now);
      }
    };
  }

  // A glide starts at no speed and eases in, and the page hears of it later.
  it.each([3, 4])("waits for a glide that first moves in frame %i", (first) => {
    const { at, atEnd, hold, detach } = jumpFromEnd();
    const draw = drawnFrames(16);
    vi.advanceTimersByTime(150);

    draw(first - 1);
    at.top = 3598;
    draw(2);
    hold.hold();

    expect(hold.jump).not.toBeNull();
    expect(atEnd.current).toBe(false);
    expect(at.top).toBe(3598);
    detach();
  });

  it("gives a glide 80 ms on a fast screen", () => {
    const { hold, detach } = jumpFromEnd();
    const draw = drawnFrames(7);
    vi.advanceTimersByTime(150);

    draw(11);
    expect(hold.jump).not.toBeNull();
    draw(2);

    expect(hold.jump).toBeNull();
    detach();
  });

  it("ends a glide that never starts, and follows the end again", () => {
    const { atEnd, hold, detach } = jumpFromEnd();

    vi.advanceTimersByTime(300);

    expect(hold.jump).toBeNull();
    expect(atEnd.current).toBe(true);
    detach();
  });

  it("ends a glide on a hidden page, which draws no frame", () => {
    const { at, hold, detach } = jumpFromEnd();
    const frames = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation(() => 0);

    vi.advanceTimersByTime(150);
    hold.hold();
    vi.advanceTimersByTime(900);
    expect(hold.jump).not.toBeNull();
    expect(at.top).toBe(3600);
    vi.advanceTimersByTime(200);

    expect(hold.jump).toBeNull();
    frames.mockRestore();
    detach();
  });

  it("takes no notice of a key sent to the window itself", async () => {
    const failed = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener("error", failed);
    await renderAt(500);

    fireEvent.keyDown(window, { key: "PageDown" });
    window.removeEventListener("error", failed);

    expect(failed).not.toHaveBeenCalled();
  });

  it("lets go of a held row at a press on a row", async () => {
    const { scroller, update, measured } = await renderAt(500);

    await update({ messages: without(1) });
    fireEvent.pointerDown(screen.getByTestId("row-m6"));
    await measured({ above: 62 });

    expect(scroller.scrollTop).toBe(400);
  });

  it("keeps the first place through a second delete", async () => {
    const { scroller, update, late } = await renderAt(500);

    await update({ messages: without(1) });
    // Not yet put back when the next delete comes.
    late.above = 62;
    await update({ messages: without(1, 2) });

    expect(scroller.scrollTop).toBe(362);
  });

  it("sends a running jump to the target's new row", async () => {
    const { list, update } = await renderAt("bottom");

    act(() => list.current?.scrollToMessageId("m6", "center", "auto"));
    await update({ messages: without(1) });
    await flushRestore();

    expect(virtuaCallbacks.scrollToIndex).toHaveBeenLastCalledWith(5, {
      align: "center",
      smooth: false,
    });
  });

  it("stops a jump whose target is deleted", async () => {
    const { list, update } = await renderAt("bottom");

    act(() => list.current?.scrollToMessageId("m6", "center", "auto"));
    virtuaCallbacks.scrollToIndex.mockClear();
    await update({ messages: without(6) });
    await flushRestore();
    await flushRestore();

    expect(virtuaCallbacks.scrollToIndex).not.toHaveBeenCalled();
  });

  it.each([
    ["an arrow in a menu", "div", "ArrowDown", false],
    ["Space on a button", "button", " ", false],
    ["Space on a button in the list", "button", " ", true],
    ["a page key in a text box", "textarea", "PageUp", false],
  ])("leaves a jump running for %s", async (_, tag, key, inList) => {
    const { list, scroller } = await renderAt("bottom");
    const target = (inList ? scroller : document.body).appendChild(
      document.createElement(tag),
    );

    act(() => list.current?.scrollToMessageId("m6", "center", "auto"));
    virtuaCallbacks.scrollToIndex.mockClear();
    fireEvent.keyDown(target, { key });
    await flushRestore();
    await flushRestore();
    target.remove();

    expect(virtuaCallbacks.scrollToIndex).toHaveBeenCalled();
  });

  it("follows again after a smooth jump that never starts to scroll", async () => {
    const { list, scroller, update, measured, end } = await renderAt("bottom");

    act(() => list.current?.scrollToMessageId("m11", "end", "smooth"));
    for (let frame = 0; frame < 4; frame++) await flushRestore();
    // Past both waits: for the first ask's scroll, and for the second's.
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    await update({ messages: rows(...all, 12) });
    await measured({ below: 26 });

    expect(scroller.scrollTop).toBe(end());
  });

  it.each([
    ["rows go from above the view", () => without(1, 2), true],
    ["rows go from below it", () => without(9), false],
    [
      "a new message comes with the delete",
      () => [...without(1), ...rows(12)],
      false,
    ],
    [
      "an older page comes with the delete",
      () => [...rows(-2, -1), ...without(1)],
      true,
    ],
  ])("keeps the right row sizes when %s", async (_, messages, shift) => {
    const { update } = await renderAt(500);
    virtuaCallbacks.firstInView = 5;

    await update({ messages: messages() });

    expect(virtuaCallbacks.shift).toBe(shift);
  });

  it.each([
    [
      "a wheel",
      (scroller: Element) => fireEvent.wheel(scroller, { deltaY: -100 }),
    ],
    ["a finger", (scroller: Element) => fireEvent.touchStart(scroller)],
    ["the scrollbar", (scroller: Element) => fireEvent.pointerDown(scroller)],
    ["a scroll key", () => fireEvent.keyDown(document.body, { key: "PageUp" })],
    [
      "a scroll key from inside the list",
      (scroller: Element) => fireEvent.keyDown(scroller, { key: "ArrowUp" }),
    ],
  ])("ends a jump for %s", async (_, input) => {
    const { list, scroller } = await renderAt("bottom");

    act(() => list.current?.scrollToMessageId("m6", "center", "auto"));
    virtuaCallbacks.scrollToIndex.mockClear();
    act(() => void input(scroller));
    await flushRestore();
    await flushRestore();

    expect(virtuaCallbacks.scrollToIndex).not.toHaveBeenCalled();
  });
});

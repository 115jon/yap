// @vitest-environment jsdom

// The real virtualizer, with just enough layout for it to scroll and measure.
import {
  act,
  createEvent,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import {
  GatewayOp,
  type ChatGatewayServerMessage,
} from "@/lib/gateway-protocol";
import type {
  RealtimeSocketOptions,
  SocketTicket,
} from "@/lib/realtime-socket";
import { createChatActions } from "@/stores/chat-actions";
import { createChatGateway } from "@/stores/chat-gateway";
import { createRef, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import { useCoversChat } from "../chat-cover";
import { useChatArea } from "../useChatArea";
import * as jumpToast from "../jumpToast";
import { hasUnreadMessages } from "@/lib/notification-settings-client";

import { HoldPlace } from "../hold-place";
import { ListHold } from "../list-hold";
import VirtualMessageList, {
  type VirtualMessageListHandle,
} from "../VirtualMessageList";

/** Set by a test that needs what a row draws, as its reply quote. */
const realItems = vi.hoisted(() => ({ on: false }));

// The list and virtua are real. A row's inside is mostly not what is tested
// here, and drawing it makes these tests many times slower.
/** Media drawn in each stand-in message. */
const inItems = vi.hoisted(() => ({ media: null as React.ReactNode }));
vi.mock("../MessageItem", async (original) => {
  const { default: Real } = await original<typeof import("../MessageItem")>();
  return {
    default: (props: React.ComponentProps<typeof Real>) =>
      realItems.on ? (
        <Real {...props} />
      ) : (
        <div id={`message-${props.message.id}`}>{inItems.media}</div>
      ),
  };
});

/** What virtua was told and said, in order. */
const told = vi.hoisted(() => [] as string[]);
/** When each smooth scroll was asked for. */
const smoothAt = vi.hoisted(() => [] as number[]);
const indexAsk = vi.hoisted(() => vi.fn());
/** Done as a smooth scroll is asked for, ahead of every timer. */
const onAsk = vi.hoisted(() => ({ run: null as (() => void) | null }));
/** Every position virtua's own `scrollTo` was asked for. */
const stoodAt = vi.hoisted(() => [] as number[]);

// virtua's own list, noting when it is given rows with `shift` and when it
// ends a scroll.
vi.mock("virtua", async (original) => {
  const actual = await original<typeof import("virtua")>();
  const { Children, createElement, forwardRef, useCallback, useLayoutEffect } =
    await import("react");
  type Handle = import("virtua").VirtualizerHandle;
  const patched = new WeakSet<Handle>();
  /** How many rows virtua was last given. */
  let rows = 0;
  return {
    ...actual,
    Virtualizer: forwardRef<
      unknown,
      React.ComponentProps<typeof actual.Virtualizer>
    >(function Noted(props, ref) {
      const noting = useCallback(
        (handle: Handle | null) => {
          if (handle && !patched.has(handle)) {
            patched.add(handle);
            const scrollToIndex = handle.scrollToIndex;
            handle.scrollToIndex = (index, options) => {
              indexAsk(index, options?.smooth);
              if (options?.smooth) {
                told.push("smooth");
                smoothAt.push(performance.now());
              }
              scrollToIndex(index, options);
              // Queued behind virtua's own first step for this ask.
              if (options?.smooth) queueMicrotask(() => onAsk.run?.());
            };
            const scrollTo = handle.scrollTo;
            handle.scrollTo = (offset) => {
              stoodAt.push(offset);
              scrollTo(offset);
            };
          }
          if (typeof ref === "function") ref(handle);
          else if (ref) ref.current = handle;
        },
        [ref],
      );
      const count = props.data?.length ?? Children.count(props.children);
      useLayoutEffect(() => {
        if (count === rows) return;
        rows = count;
        if (props.shift) told.push("shift");
      });
      return createElement(actual.Virtualizer, {
        ...props,
        ref: noting as never,
        onScrollEnd: () => {
          told.push("end");
          props.onScrollEnd?.();
        },
      });
    }),
  };
});

/** The rows that have been drawn, by number. */
const drawn = new Set<number>();

const VIEW = 400;
/** Where in the list the reader is taken before rows go. */
const MIDDLE = 15000;

const channel = (prefix: string, length: number): Message[] =>
  Array.from({ length }, (_, i) => ({
    id: `${prefix}${i}`,
    channel_id: `channel-${prefix}`,
    author_id: "user-1",
    content: "hello",
    is_pinned: false,
    created_at: "2026-01-01T00:00:00.000Z",
  }));

const wire = vi.hoisted(() => ({
  receive: (_frame: ChatGatewayServerMessage): void => {
    throw new Error("Chat gateway did not register a message handler");
  },
  get: vi.fn(),
  put: vi.fn(async (_path: string, _body: unknown, _options?: unknown) => ({})),
}));

vi.mock("@/lib/realtime-socket", async (original) => {
  const real = await original<typeof import("@/lib/realtime-socket")>();
  return {
    ...real,
    RealtimeSocket: class extends real.RealtimeSocket<ChatGatewayServerMessage> {
      constructor(
        options: RealtimeSocketOptions<ChatGatewayServerMessage, SocketTicket>,
      ) {
        super(options);
        if (options.label === "ChatGW") wire.receive = options.hooks.message;
      }
    },
  };
});

vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  apiGet: wire.get,
  apiPut: wire.put,
}));
vi.mock("@/lib/reconnect-sound-guard", async (original) => ({
  ...(await original<typeof import("@/lib/reconnect-sound-guard")>()),
  areReconnectSoundsSuppressed: () => true,
}));

const messages = channel("m", 1000);

/** What virtua guesses for a row, read off the list before any is measured. */
let guess = 0;
/** A row's height, by the number in its message id. */
let heightFor: (n: number) => number;

const isList = (element: Element) =>
  element.hasAttribute("data-message-scroller");

function rowHeight(element: Element) {
  const row =
    element.closest("[data-row-id]") ?? element.querySelector("[data-row-id]");
  const id = row?.getAttribute("data-row-id");
  if (!id) return guess;
  const n = Number(id.replace(/\D/g, ""));
  drawn.add(n);
  return heightFor(n);
}

/** How many elements the next frame measures. */
let measuring: () => number = () => Number.POSITIVE_INFINITY;

/** Elements a `ResizeObserver` has yet to report, as a browser would. */
const unmeasured = new Map<FakeResizeObserver, Set<Element>>();
/** Elements are reported as they are watched, with no frame to wait for. */
let eager = false;

class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {
    unmeasured.set(this, new Set());
  }
  private readonly watched = new Set<Element>();
  observe(element: Element) {
    this.watched.add(element);
    unmeasured.get(this)?.add(element);
    if (eager) queueMicrotask(() => act(() => this.deliver()));
  }
  /** As a browser does when an element it watches changes height. */
  measureAgain(row: Element) {
    for (const element of this.watched) {
      if (element.contains(row) && !isList(element)) {
        unmeasured.get(this)?.add(element);
      }
    }
  }
  unobserve(element: Element) {
    this.watched.delete(element);
    unmeasured.get(this)?.delete(element);
  }
  disconnect() {
    unmeasured.get(this)?.clear();
  }
  deliver(limit = Number.POSITIVE_INFINITY) {
    const due = unmeasured.get(this);
    if (!due?.size || !limit) return;
    const now = [...due].slice(0, limit);
    for (const target of now) due.delete(target);
    const entries = now.flatMap((target) => {
      if (!target.isConnected) return [];
      const height = isList(target) ? VIEW : rowHeight(target);
      return { target, contentRect: { width: 600, height } };
    });
    this.callback(entries as ResizeObserverEntry[], this as never);
  }
}

const tops = new WeakMap<Element, number>();
/** Every position `scrollTo` was given, as asked. */
const asked: number[] = [];

/**
 * A smooth scroll as a browser that runs it off the main thread does it, once
 * switched on: it first moves `late` ms after it is written, a write of where
 * the list already reads does not stop it, and `scrollBy` moves where it ends
 * only once it has started.
 * Off, a smooth scroll arrives at once.
 */
let smoothly: { late: number } | null = null;
let glide: { to: number; from: number } | null = null;
/**
 * A `scrollBy` ends a smooth scroll under way, as the browsers do where virtua
 * makes one for rows added above. Off, the scroll goes on to the moved place.
 */
let writesEndGlide = false;
/** The made-up frames move the glide too, where the test frames are late. */
let glideByFrames = false;
/** When the glide last moved. */
let glidedAt = 0;

/** The height virtua gives its rows' container. */
function heightOf(list: Element) {
  const rows = list.querySelector<HTMLElement>('[style*="contain"]');
  const extra = list.classList.contains("pb-22") ? 80 : 0;
  return (
    Math.max(VIEW, Number.parseFloat(rows?.style.height ?? "") || 0) + extra
  );
}

function moveGlide(list: Element) {
  if (!glide || performance.now() < glide.from) return;
  glidedAt = performance.now();
  const left = glide.to - (tops.get(list) ?? 0);
  if (Math.abs(left) <= 200) {
    setTop(list, glide.to);
    glide = null;
  } else setTop(list, (tops.get(list) ?? 0) + Math.sign(left) * 200);
}

function setTop(element: Element, top: number) {
  const end = Math.max(0, heightOf(element) - VIEW);
  tops.set(element, Math.min(Math.max(top, 0), end));
}

/** Where virtua put the box this element is in. */
function rowTop(element: Element) {
  for (let box: Element | null = element; box; box = box.parentElement) {
    const top = (box as HTMLElement).style?.top;
    if (top) return Number.parseFloat(top);
  }
  return 0;
}

function stubLayout() {
  const proto = HTMLElement.prototype;
  const names: string[] = [];
  const define = (name: string, descriptor: PropertyDescriptor) => {
    names.push(name);
    Object.defineProperty(proto, name, { configurable: true, ...descriptor });
  };
  define("scrollTop", {
    get(this: HTMLElement) {
      return tops.get(this) ?? 0;
    },
    set(this: HTMLElement, top: number) {
      if (top !== this.scrollTop) glide = null;
      setTop(this, top);
    },
  });
  define("scrollHeight", {
    get(this: HTMLElement) {
      return isList(this) ? heightOf(this) : 0;
    },
  });
  define("clientHeight", {
    get(this: HTMLElement) {
      return isList(this) ? VIEW : 0;
    },
  });
  define("offsetParent", {
    get(this: HTMLElement) {
      return this.parentElement;
    },
  });
  define("scrollTo", {
    writable: true,
    value(this: HTMLElement, { top, behavior }: ScrollToOptions) {
      if (top === undefined) return;
      asked.push(top);
      if (smoothly && behavior === "smooth") {
        glide = { to: top, from: performance.now() + smoothly.late };
        return;
      }
      if (glide && top === this.scrollTop) return;
      glide = null;
      setTop(this, top);
    },
  });
  define("scrollBy", {
    writable: true,
    value(this: HTMLElement, { top }: ScrollToOptions) {
      if (glide && performance.now() >= glide.from) {
        if (writesEndGlide && top) glide = null;
        else glide.to += top ?? 0;
      }
      setTop(this, this.scrollTop + (top ?? 0));
    },
  });
  define("getBoundingClientRect", {
    writable: true,
    value(this: HTMLElement) {
      const list = this.closest("[data-message-scroller]");
      if (!list) return new DOMRect(0, 0, 600, 0);
      if (list === this) return new DOMRect(0, 0, 600, VIEW);
      const top = rowTop(this) - list.scrollTop;
      return new DOMRect(0, top, 600, rowHeight(this));
    },
  });
  return () => {
    for (const name of names) {
      delete (proto as unknown as Record<string, unknown>)[name];
    }
  };
}

const SLOW = { timeout: 30_000 };

/** A press on the scrollbar, which is to the right of what the scroller holds. */
function pressScrollbar(scroller: Element) {
  const press = createEvent.pointerDown(scroller);
  Object.defineProperty(press, "offsetX", { value: scroller.clientWidth });
  fireEvent(scroller, press);
}

describe("VirtualMessageList bringing a held row back", SLOW, () => {
  let restore: () => void;
  let view: ReturnType<typeof render>;
  let list: HTMLElement;
  let heard = 0;
  let seek: ReturnType<typeof vi.spyOn>;
  /** Keeps scroll events from virtua. */
  const deaf = (event: Event) => event.stopPropagation();

  const handle = createRef<VirtualMessageListHandle>();

  const listOf = (
    rows: Message[],
    more: Partial<React.ComponentProps<typeof VirtualMessageList>> = {},
  ) => (
    <VirtualMessageList
      ref={handle}
      messages={rows}
      canPin={false}
      hasMore
      loading={false}
      onLoadMore={() => {}}
      onReply={() => {}}
      onPin={() => {}}
      onUnpin={() => {}}
      onJump={() => {}}
      {...more}
    />
  );

  /**
   * One frame: the scroll event, then what is new gets measured. On the real
   * clock: virtua keeps the `setTimeout` it was loaded with.
   */
  async function frames(count: number) {
    for (let i = 0; i < count; i++) {
      await act(async () => {
        frame();
        await new Promise((resolve) => setTimeout(resolve, 16));
      });
    }
  }

  /** The list on the page: a jump can have replaced the one a test took. */
  function followList() {
    if (list.isConnected) return;
    const next = view.container.querySelector<HTMLElement>(
      "[data-message-scroller]",
    );
    if (!next) return;
    list = next;
    heard = 0;
  }

  function sendScroll() {
    if (list.scrollTop === heard) return;
    heard = list.scrollTop;
    fireEvent.scroll(list);
  }

  /** What a frame does, with no time passing. */
  function frame() {
    followList();
    moveGlide(list);
    sendScroll();
    const limit = measuring();
    for (const observer of unmeasured.keys()) observer.deliver(limit);
  }

  /**
   * Frames until nothing has been measured or moved for `quiet` ms. The usual
   * 200 is longer than virtua's 150, after which it has ended a scroll.
   */
  async function settle(quiet = 200) {
    let since = performance.now();
    while (performance.now() - since < quiet) {
      const top = list.scrollTop;
      const due = [...unmeasured.values()].some((rows) => rows.size > 0);
      await frames(1);
      if (due || list.scrollTop !== top) since = performance.now();
    }
  }

  async function move(by: number, input: () => void) {
    await act(async () => {
      input();
      list.scrollTop += by;
    });
  }

  const wheel = (by: number) =>
    move(by, () => fireEvent.wheel(list, { deltaY: by }));

  const yOf = (id: string) =>
    list.querySelector(`[id="message-${id}"]`)?.getBoundingClientRect().top;

  const fromEnd = () => heightOf(list) - VIEW - list.scrollTop;

  /** A reader in the middle loses the rows that keep theirs rendered. */
  async function removeAround(
    gone = (i: number, at: number) =>
      i === at - 100 || (i >= at + 15 && i < at + 115),
    atRemoval = () => {},
  ) {
    view = render(listOf(messages));
    list = view.container.querySelector(
      "[data-message-scroller]",
    ) as HTMLElement;
    guess = heightOf(list) / messages.length;
    await settle();
    // The reader has been to the start, so the rows there are measured.
    await wheel(-list.scrollTop);
    // virtua has no scroll of its own to end here: only the rows are waited for.
    await settle(50);
    await wheel(MIDDLE - list.scrollTop);
    await settle();
    // The reader's row, as the hold picks it: the first that starts in view,
    // or the one that fills it.
    const shown = messages
      .map((message) => message.id)
      .filter((each) => {
        const top = yOf(each) ?? VIEW;
        return top < VIEW && top + heightFor(Number(each.slice(1))) > 0;
      });
    const id =
      shown.find((each) => (yOf(each) as number) >= 0) ?? (shown[0] as string);
    const y = yOf(id) as number;
    const at = Number(id.slice(1));
    // Far enough from both ends for every row to be removed to exist.
    expect(at).toBeGreaterThan(100);
    expect(at + 115).toBeLessThan(messages.length);
    const rows = messages.filter((_, i) => !gone(i, at));
    let left = false;
    const watch = new MutationObserver((records) => {
      left ||= records.some((record) =>
        [...record.removedNodes].some(
          (node) =>
            node instanceof Element &&
            node.querySelector(`[id="message-${id}"]`),
        ),
      );
    });
    watch.observe(list, { childList: true, subtree: true });
    seek.mockClear();
    atRemoval();
    view.rerender(listOf(rows));
    await act(async () => {});
    watch.disconnect();
    return { id, y, rows, leftThePage: left };
  }

  const jumps = { tags: "seek-jump" };
  describe("a delete before a jump's scroll is asked for", jumps, () => {
    const tall = (n: number) => 60 + (n % 5) * 30;
    const without = (rows: Message[], id: string) =>
      rows.filter((m) => m.id !== id);
    /** At the end of a page, the rows there drawn. */
    async function atEnd(length = 151) {
      const rows = channel("j", length);
      guess = 40;
      heightFor = tall;
      drawn.clear();
      view = render(listOf(rows));
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await settle(400);
      return rows;
    }
    const jump = (id = "j104") =>
      act(async () => {
        told.push("asked");
        handle.current?.scrollToMessageId(id);
      });
    /** How far the target's middle ends from the view's. */
    const off = (id = "j104") => {
      const y = yOf(id);
      return y === undefined
        ? "not drawn"
        : Math.round(y + tall(Number(id.slice(1))) / 2 - VIEW / 2);
    };
    /** Frames as short as a browser's, so a jump asks for its scroll in time. */
    const quickFrames = () =>
      vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
        window.setTimeout(() => {
          if (glideByFrames && performance.now() - glidedAt >= 16) {
            moveGlide(list);
          }
          frame(performance.now());
        }, 1),
      );
    /** The jump was asked for after `shift`, no scroll ended between. */
    const inWindow = () => {
      const from = told.indexOf("shift");
      const to = told.indexOf("asked", from);
      return from >= 0 && to > from && !told.slice(from, to).includes("end");
    };
    const smooths = () => told.filter((each) => each === "smooth").length;
    /** Real time, with no frame: no scroll event, so no scroll ends. */
    const pause = (ms: number) =>
      act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    /** Real time, with no frame, until `done`. */
    async function until(done: () => boolean) {
      for (let i = 0; i < 100 && !done(); i++) await pause(10);
      expect(done()).toBe(true);
    }
    /**
     * The 200 ms the list gives virtua to end a scroll before it asks for a
     * jump's anyway, kept back until the test lets them pass. Or another wait
     * of the list's, by its length.
     */
    function holdFallback(wait = 200) {
      const held: (() => void)[] = [];
      const real = window.setTimeout.bind(window);
      vi.stubGlobal("setTimeout", (run: () => void, ms?: number) => {
        if (ms !== wait) return real(run, ms);
        held.push(run);
        return 0;
      });
      /**
       * Gives what virtua was told and said by then. Read later, it can hold
       * more: on a busy machine virtua's own 150 ms are over when `act` is.
       */
      const lapse = async () => {
        let then: string[] = [];
        await act(async () => {
          for (const run of held) run();
          then = [...told];
        });
        return then;
      };
      return { held, lapse };
    }
    /** The hold's second ask for a scroll that has not started, kept back. */
    function holdRetry() {
      type Hold = { jump: { aimed: boolean } | null; askAgain(): boolean };
      const hold = ListHold.prototype as unknown as Hold;
      const askAgain = hold.askAgain;
      let kept: (() => boolean) | undefined;
      const spy = vi.spyOn(hold, "askAgain").mockImplementation(function (
        this: Hold,
      ) {
        if (!this.jump?.aimed) return false;
        kept = () => askAgain.call(this);
        return true;
      });
      return {
        due: () => kept !== undefined,
        release: () =>
          act(async () => {
            spy.mockRestore();
            kept?.();
          }),
      };
    }
    const measure = () => {
      measuring = () => Number.POSITIVE_INFINITY;
    };
    /** Measured now, and what is drawn from here on as it is drawn. */
    const measureAtOnce = () => {
      measure();
      eager = true;
      queueMicrotask(() => {
        for (const observer of unmeasured.keys()) {
          act(() => observer.deliver());
        }
      });
    };
    /** A jump asked for after a delete, waiting for that scroll to end. */
    async function waiting() {
      const rows = await atEnd();
      quickFrames();
      const fallback = holdFallback();
      view.rerender(listOf(without(rows, "j125")));
      told.length = 0;
      await jump();
      await until(() => fallback.held.length === 1);
      expect(smooths()).toBe(0);
      return { rows, ...fallback };
    }

    /** For each write through the hold's `scrollTo` that moved nothing. */
    function stillWrites() {
      type Watched = {
        known: number;
        jump: unknown;
        scripted(from: number, to: ScrollToOptions, relative: boolean): void;
      };
      const hold = ListHold.prototype as unknown as Watched;
      const scripted = hold.scripted;
      const writes: { jumping: boolean; known: boolean }[] = [];
      vi.spyOn(hold, "scripted").mockImplementation(function (
        this: Watched,
        from,
        to,
        relative,
      ) {
        scripted.call(this, from, to, relative);
        if (relative || to.top !== from) return;
        writes.push({
          jumping: Boolean(this.jump),
          known: this.known === from,
        });
      });
      return writes;
    }

    /** Arrives, and after that no frame moves it again. */
    async function arrives(id = "j104") {
      let there = false;
      const seen = () =>
        `asked ${asked.slice(-4).map(Math.round)}, at ${list.scrollTop} of ` +
        `${heightOf(list)}, virtua ${told.slice(-12)}`;
      for (let i = 0; i < 80; i++) {
        await frames(1);
        if (there) expect(off(id), seen()).toBe(0);
        else there = off(id) === 0;
      }
      expect(off(id), seen()).toBe(0);
    }

    /** A jump from the end, under way and well short of its target. */
    async function gliding(more: Parameters<typeof listOf>[1] = {}) {
      const rows = await atEnd();
      if (more.isDetached) {
        view.rerender(listOf(rows, more));
        // A detached context remounts the scroller.
        list = view.container.querySelector(
          "[data-message-scroller]",
        ) as HTMLElement;
        await wheel(heightOf(list));
        await settle();
        // The rows there are measured only now, and a list with newer messages
        // not loaded does not follow an end that moves: scroll on to it.
        await wheel(heightOf(list));
        await settle();
        expect(fromEnd()).toBeLessThan(1);
      }
      smoothly = { late: 0 };
      quickFrames();
      await jump();
      for (let i = 0; i < 40 && fromEnd() < 600; i++) await frames(1);
      expect(glide).not.toBeNull();
      expect(fromEnd()).toBeGreaterThanOrEqual(600);
      return rows;
    }

    it("jump: begun at the end, goes back there when the target goes", async () => {
      const rows = await gliding();
      view.rerender(listOf(without(rows, "j104")));
      await settle(700);
      expect(fromEnd()).toBeLessThan(1);
    });

    async function instantJump() {
      const started = vi.spyOn(ListHold.prototype, "startJump");
      quickFrames();
      measuring = () => 0;
      await act(async () =>
        handle.current?.scrollToMessageId("j104", "center", "auto"),
      );
      await frames(1);
      expect(fromEnd()).toBeGreaterThan(400);
      const hold = started.mock.contexts.at(-1) as unknown as
        | { jump: ListHold<unknown>["jump"]; known: number }
        | undefined;
      return hold;
    }

    // virtua writes an instant scroll again as rows are measured: none of those
    // writes may take the reader back to where the list stood.
    it("jump: an instant one, begun at the end, stays at the end when the target goes", async () => {
      const rows = await atEnd();
      // Even a single frame can outlast the quiet timer under load. Delete
      // during the jump, before the hold can declare it finished.
      const quiet = vi
        .spyOn(ListHold.prototype as unknown as { settle(): void }, "settle")
        .mockImplementation(() => {});
      const hold = await instantJump();
      quiet.mockRestore();
      const stood = list.scrollTop;
      const before = {
        jump: hold?.jump && { ...hold.jump },
        known: hold?.known,
        stood,
      };
      expect(before.jump).toBeTruthy();
      view.rerender(listOf(without(rows, "j104")));
      asked.length = 0;
      measuring = () => Number.POSITIVE_INFINITY;
      await settle(700);
      const position = {
        before,
        jump: hold?.jump,
        known: hold?.known,
        asked,
        scrollTop: list.scrollTop,
        height: heightOf(list),
      };
      expect(fromEnd(), JSON.stringify(position)).toBeLessThan(1);
      expect(asked.filter((to) => Math.abs(to - stood) < 0.5)).toEqual([]);
    });

    it("jump: an instant one that has arrived leaves the reader there when the target goes", async () => {
      const rows = await atEnd();
      const hold = await instantJump();
      await until(() => hold?.jump === null);
      measure();
      await settle();
      const seen = yOf("j105") as number;
      expect(seen).toBeGreaterThanOrEqual(0);
      expect(seen).toBeLessThan(VIEW);
      view.rerender(listOf(without(rows, "j104")));
      await settle(700);
      expect(fromEnd()).toBeGreaterThan(400);
      expect(yOf("j105")).toBeCloseTo(seen, 0);
    });

    it("jump: ended by a wheel, the target going in the same frame brings no one back", async () => {
      const rows = await gliding();
      await wheel(-100);
      view.rerender(listOf(without(rows, "j104")));
      await settle(700);
      expect(fromEnd()).toBeGreaterThan(400);
    });

    it("jump: with newer messages not loaded, stays when the target goes", async () => {
      const rows = await gliding({ isDetached: true });
      view.rerender(listOf(without(rows, "j104"), { isDetached: true }));
      await settle(700);
      expect(fromEnd()).toBeGreaterThan(400);
    });

    it("jump: begun by a reply quote at the end, goes back there when the target goes", async () => {
      realItems.on = true;
      const onJump = (id: string) => handle.current?.scrollToMessageId(id);
      const rows = (await atEnd()).map((row, i, all) =>
        row.id === "j150"
          ? { ...row, reply_to_id: "j104", reply_to: all[104] }
          : row,
      );
      view.rerender(listOf(rows, { onJump }));
      await settle();
      const quote = list.querySelector(
        '[data-row-id="j150"] button[aria-label^="Reply to"]',
      ) as HTMLElement;
      smoothly = { late: 0 };
      quickFrames();
      await act(async () => {
        fireEvent.pointerDown(quote);
        fireEvent.pointerUp(quote);
        fireEvent.click(quote);
      });
      for (let i = 0; i < 40 && fromEnd() < 600; i++) await frames(1);
      expect(glide).not.toBeNull();
      expect(fromEnd()).toBeGreaterThanOrEqual(600);
      view.rerender(listOf(without(rows, "j104"), { onJump }));
      await settle(700);
      expect(fromEnd()).toBeLessThan(1);
    });

    it("jump: arrived and settled, a later delete of its target leaves the reader there", async () => {
      const rows = await atEnd();
      await jump();
      await arrives();
      await settle(700);
      // The first whole row under the target: the one the delete must not move.
      const seen = yOf("j105") as number;
      view.rerender(listOf(without(rows, "j104")));
      await settle(700);
      expect(fromEnd()).toBeGreaterThan(400);
      expect(yOf("j105")).toBeCloseTo(seen, 0);
    });

    // No jump begins, so the reader still counts as at the end.
    it("jump: a message the list does not have leaves the reader at the end", async () => {
      const rows = await atEnd();
      await jump("j999");
      await settle();
      const more = channel("j", rows.length + 1).slice(rows.length);
      view.rerender(listOf([...rows, ...more]));
      await settle();
      expect(fromEnd()).toBeLessThan(1);
    });

    it("jump: begun above the end, stays when the target goes", async () => {
      const rows = await atEnd();
      await wheel(-1500);
      await settle();
      smoothly = { late: 0 };
      quickFrames();
      await jump();
      for (let i = 0; i < 40 && fromEnd() < 2100; i++) await frames(1);
      expect(glide).not.toBeNull();
      view.rerender(listOf(without(rows, "j104")));
      await settle(700);
      expect(fromEnd()).toBeGreaterThan(1400);
    });

    it("jump: control arrives", async () => {
      await atEnd();
      await jump();
      await arrives();
    });

    it("jump: arrives", async () => {
      const rows = await atEnd();
      await jump();
      await frames(1);
      const seen = yOf("j149") as number;
      view.rerender(listOf(without(rows, "j125")));
      await frames(1);
      // The row in view holds until the jump moves.
      expect(yOf("j149")).toBeCloseTo(seen, 0);
      await arrives();
    });

    it("jump: asked right after a delete arrives", async () => {
      const rows = await atEnd();
      const seen = yOf("j149") as number;
      view.rerender(listOf(without(rows, "j125")));
      await jump();
      await frames(1);
      expect(yOf("j149")).toBeCloseTo(seen, 0);
      await arrives();
    });

    it("jump: waits for the delete's scroll to end", async () => {
      const rows = await atEnd();
      quickFrames();
      // Held for good: only the end of the delete's scroll can start the jump.
      holdFallback();
      view.rerender(listOf(without(rows, "j125")));
      told.length = 0;
      await jump();
      await arrives();
      expect(told.indexOf("end")).toBeGreaterThanOrEqual(0);
      expect(told.indexOf("smooth")).toBeGreaterThan(told.indexOf("end"));
      expect(smooths()).toBe(1);
    });

    it("jump: a late-starting scroll arrives", async () => {
      await atEnd();
      smoothly = { late: 250 };
      quickFrames();
      await jump();
      await arrives();
    });

    it("jump: a row measured after the delete's scroll has ended, before the scroll moves, arrives", async () => {
      const rows = await atEnd();
      smoothly = { late: 250 };
      quickFrames();
      view.rerender(listOf(without(rows, "j125")));
      await frames(1);
      told.length = 0;
      await jump();
      for (let i = 0; i < 40; i++) {
        if (told.includes("smooth") && told.includes("end")) break;
        await frames(1);
      }
      // A drawn row above the view grows, as one with a late image does.
      const row = list.querySelector("[data-row-id]") as Element;
      expect(row.getBoundingClientRect().top).toBeLessThan(0);
      const grown = Number(row.getAttribute("data-row-id")?.replace(/\D/g, ""));
      heightFor = (n) => tall(n) + (n === grown ? 316 : 0);
      for (const observer of unmeasured.keys()) observer.measureAgain(row);
      await arrives();
    });

    it("jump: a delete under way, where a write does not stop the scroll, arrives", async () => {
      const rows = await atEnd();
      smoothly = { late: 0 };
      quickFrames();
      await jump();
      for (let i = 0; i < 40 && fromEnd() < 600; i++) await frames(1);
      expect(glide).not.toBeNull();
      view.rerender(listOf(without(rows, "j125")));
      await arrives();
    });

    it("jump: goes 200 ms later where no scroll ends", async () => {
      const rows = await atEnd();
      quickFrames();
      const { held, lapse } = holdFallback();
      view.rerender(listOf(without(rows, "j125")));
      told.length = 0;
      await jump();
      const writes = stillWrites();
      // It waits those 200 ms: nothing is asked for before they have passed.
      await until(() => held.length === 1);
      expect(smooths()).toBe(0);
      // virtua has a scroll it has not ended as they pass.
      fireEvent.scroll(list);
      expect(await lapse()).toEqual(["asked", "smooth"]);
      // Ending `shift` mode is then a write to where the list is: the hold
      // notes the position, and the jump goes on.
      expect(writes).toContainEqual({ jumping: true, known: true });
      await arrives();
    });

    it.each([
      ["a wheel step", 60, () => wheel(-60)],
      [
        "PageUp",
        60,
        () => move(-60, () => fireEvent.keyDown(list, { key: "PageUp" })),
      ],
      ["a finger", 60, () => move(-60, () => fireEvent.touchStart(list))],
      ["the scrollbar", 60, () => move(-60, () => fireEvent.pointerDown(list))],
      [
        "a tap that moves nothing",
        0,
        () =>
          move(0, () => {
            fireEvent.touchStart(list);
            fireEvent.touchEnd(list);
          }),
      ],
    ])("jump: still waiting, ends at %s", async (_, by, input) => {
      const { lapse } = await waiting();
      await input();
      await lapse();
      await settle(700);
      expect(smooths()).toBe(0);
      expect(fromEnd()).toBeCloseTo(by, 0);
    });

    it("reduced motion skips the wait before a press can land on the old row", async () => {
      await atEnd();
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
      }));
      indexAsk.mockClear();
      act(() => handle.current?.scrollToMessageId("j104"));
      // A smooth jump waits four frames. An instant one must ask right
      // away, before the reader can press a row in the old view.
      expect(indexAsk).toHaveBeenCalledWith(104, false);
      await settle(500);
      expect(off()).toBe(0);
    });

    it("reduced motion skips the first glide of a far jump", async () => {
      await atEnd();
      quickFrames();
      smoothly = { late: 0 };
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
      }));
      told.length = 0;
      await jump();
      await settle(600);
      expect(smooths()).toBe(0);
      expect(off()).toBe(0);
    });

    it("jump: the row above the target is deleted during the wait", async () => {
      const { rows, lapse } = await waiting();
      const kept = without(without(rows, "j125"), "j103");
      indexAsk.mockClear();
      view.rerender(listOf(kept));
      act(() => frame());
      await lapse();
      await arrives();
      // A second ask can hide a stale first index by correcting the landing.
      const first = indexAsk.mock.calls.find(([, smooth]) => smooth === true);
      expect(first?.[0]).toBe(kept.findIndex((row) => row.id === "j104"));
    });

    const tint = (id: string) =>
      list
        .querySelector(`[id="message-${id}"]`)
        ?.getAttribute("data-highlight");
    it("jump highlight starts on arrival even when the row was already mounted", async () => {
      await atEnd();
      quickFrames();
      smoothly = { late: 0 };
      expect(tint("j147")).toBeNull();
      await jump("j147");
      await until(() => glide !== null);
      expect.soft(tint("j147")).toBeNull();
      await settle(500);
      expect(off("j147")).toBe(0);
      expect(tint("j147")).toBe("on");
      await until(() => tint("j147") === "off");
      await until(() => tint("j147") === null);
    });

    it("jump highlight is never started for a cancelled jump", async () => {
      await atEnd();
      quickFrames();
      smoothly = { late: 0 };
      await jump("j147");
      await until(() => glide !== null);
      await move(0, () => fireEvent.wheel(list, { deltaY: -60 }));
      await settle(400);
      expect(tint("j147")).toBeNull();
    });

    it("jump highlight abandons a missing row if the reader takes over", async () => {
      await atEnd();
      quickFrames();
      const find = document.getElementById.bind(document);
      let missing = true;
      let tried = false;
      vi.spyOn(document, "getElementById").mockImplementation((id) => {
        if (missing && id === "message-j104") {
          tried = true;
          return null;
        }
        return find(id);
      });
      await jump();
      await settle(500);
      expect(tried).toBe(true);
      await move(0, () => fireEvent.wheel(list, { deltaY: -60 }));
      missing = false;
      await frames(12);
      expect(tint("j104")).toBeNull();
    });
    it("jump highlight finds the missing row while measurements continue", async () => {
      await atEnd();
      quickFrames();
      // Hide the target from both the hold and the tint lookup, leaving
      // virtua's measured slot in the list.
      const message = document.getElementById("message-j147")!;
      const row = message.closest<HTMLElement>("[data-row-id]")!;
      row.dataset.rowId = "hidden147";
      message.id = "pending-j147";
      seek.mockClear();
      await jump("j147");
      for (let i = 0; i < 60 && !seek.mock.calls.length; i++) await frames(1);
      expect(seek).toHaveBeenCalledWith(
        expect.objectContaining({ id: "j147" }),
      );
      const below = list.querySelector('[data-row-id="j148"]')!;
      for (let i = 0; i < 3; i++) {
        heightFor = (n) => tall(n) + (n === 148 ? (i + 1) * 10 : 0);
        for (const observer of unmeasured.keys()) observer.measureAgain(below);
        await frames(5);
      }
      expect(message.dataset.highlight).toBeUndefined();
      row.dataset.rowId = "j147";
      message.id = "message-j147";
      await until(() => tint("j147") === "on");
    });

    it("jump highlight gets its full time again on a second visit", async () => {
      await atEnd();
      quickFrames();
      await jump();
      // The first hold ends 1200 ms after arrival, partway through the next.
      await settle(800);
      expect(tint("j104")).toBe("on");
      await jump();
      await settle(900);
      expect(tint("j104")).toBe("on");
    });
    it("jump highlight respects an explicit opt-out", async () => {
      await atEnd();
      quickFrames();
      await act(async () =>
        handle.current?.scrollToMessageId("j104", "center", "auto", false),
      );
      await settle(500);
      expect(off()).toBe(0);
      expect(tint("j104")).toBeNull();
    });

    it.each([
      ["already centred", "j147"],
      ["clamped at the end", "j150"],
      ["short list", "j1"],
      ["reduced motion", "j147"],
    ])(
      "jump highlight is prompt with a measured target: %s",
      async (where, id) => {
        await atEnd(where === "short list" ? 2 : 151);
        quickFrames();
        if (where === "already centred") {
          await wheel(Number(off(id)));
          await settle();
          expect(off(id)).toBe(0);
        } else if (where === "clamped at the end") {
          expect(fromEnd()).toBe(0);
          expect(Number(off(id))).toBeGreaterThan(0);
        } else if (where === "short list") {
          expect(heightOf(list)).toBe(VIEW);
        } else {
          vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query === "(prefers-reduced-motion: reduce)",
          }));
          expect(Number(off(id))).toBeLessThan(-8);
        }
        expect(tint(id)).toBeNull();
        const row = document.getElementById(`message-${id}`)!;
        const starts: number[] = [];
        const observer = new MutationObserver(() => {
          if (row.dataset.highlight === "on")
            starts.push(performance.now() - start);
        });
        observer.observe(row, { attributeFilter: ["data-highlight"] });
        const start = performance.now();
        await jump(id);
        await settle(750);
        observer.disconnect();
        expect(starts).toHaveLength(1);
        if (where === "reduced motion") expect(off(id)).toBe(0);
        expect(starts[0]).toBeLessThan(100);
      },
    );

    it("jump: still waiting, older rows load, arrives at the same message", async () => {
      const { rows, lapse } = await waiting();
      const older = channel("j", 40).map((m, i) => ({
        ...m,
        id: `j${1000 + i}`,
      }));
      view.rerender(listOf([...older, ...without(rows, "j125")]));
      // virtua has heard of the delete's scroll by then, and not ended it.
      // The fake frame sends no scroll event ahead of its callbacks, as a
      // visible page would.
      act(() => frame());
      await lapse();
      await arrives();
    });

    it("jump: still waiting, gives way to a second one", async () => {
      const { held, lapse } = await waiting();
      await jump("j40");
      await until(() => held.length === 2);
      // As "older rows load": no scroll event ahead of the callbacks.
      act(() => frame());
      // virtua gives a scroll up after 150 ms with nothing measured, and the
      // hold would then ask a second time.
      measureAtOnce();
      await lapse();
      await arrives("j40");
      expect(smooths()).toBe(1);
    });

    it("jump: still waiting, is dropped when the target goes", async () => {
      const { rows, lapse } = await waiting();
      view.rerender(listOf(without(without(rows, "j125"), "j104")));
      await lapse();
      await settle(700);
      expect(smooths()).toBe(0);
      expect(fromEnd()).toBeLessThan(1);
    });

    it("jump: still waiting, is dropped with its channel", async () => {
      const { lapse } = await waiting();
      view.rerender(listOf(channel("n", 151)));
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await lapse();
      await settle(700);
      expect(smooths()).toBe(0);
      expect(fromEnd()).toBeLessThan(1);
    });

    // virtua drops a smooth scroll it has waited 150 ms to measure the rows for.
    it("jump: its rows measured too late for the first ask, arrives", async () => {
      const rows = await atEnd(401);
      quickFrames();
      view.rerender(listOf(without(rows, "j375")));
      await frames(1);
      told.length = 0;
      smoothAt.length = 0;
      let stood = Number.NaN;
      onAsk.run = () => {
        if (smooths() < 2) return;
        onAsk.run = null;
        // Nothing has moved as it is asked for again. virtua gives that ask
        // 150 ms too, so from here the rows are not left for a frame.
        stood = fromEnd();
        measureAtOnce();
      };
      await jump("j200");
      for (let i = 0; i < 40 && !smooths(); i++) await frames(1);
      // No frame, so nothing is measured, until it is asked for again.
      await until(() => smooths() >= 2);
      expect(smooths()).toBe(2);
      expect(smoothAt[1] - smoothAt[0]).toBeGreaterThanOrEqual(250);
      expect(stood).toBeLessThan(1);
      await arrives("j200");
      expect(smooths()).toBe(2);
    });

    /**
     * A jump asked for at the end whose rows are measured only once virtua has
     * dropped it, and the one more ask too.
     */
    async function droppedTwice(remove = false) {
      const rows = await atEnd(401);
      if (remove) {
        view.rerender(listOf(without(rows, "j375")));
        await frames(1);
      }
      quickFrames();
      told.length = 0;
      measuring = () => 0;
      await jump("j200");
      await until(() => smooths() === 2);
      // virtua's 150 ms.
      await pause(200);
      return rows;
    }

    it.each([
      ["with no delete", false],
      ["after a delete", true],
    ])(
      "jump: its rows measured too late for both asks, %s, arrives",
      async (_, remove) => {
        const rows = await droppedTwice(remove);
        measure();
        await arrives("j200");
        expect(smooths()).toBe(2);

        // The reader is not at the end: what is sent now leaves them there.
        const more = channel("j", 402).slice(401);
        const now = remove ? without(rows, "j375") : rows;
        view.rerender(listOf([...now, ...more]));
        await settle(400);
        expect(off("j200")).toBe(0);

        await act(async () => handle.current?.scrollToBottom("smooth"));
        await settle(400);
        expect(fromEnd()).toBeLessThan(1);
      },
    );

    it("jump: its rows measured too late for both asks, ends at the reader's wheel", async () => {
      await atEnd(401);
      quickFrames();
      told.length = 0;
      measuring = () => 0;
      onAsk.run = () => {
        if (smooths() < 2) return;
        onAsk.run = null;
        fireEvent.wheel(list, { deltaY: -100 });
        list.scrollTop -= 100;
      };
      await jump("j200");
      await until(() => smooths() === 2);
      await pause(200);
      measure();
      await settle(700);
      expect(fromEnd()).toBeGreaterThan(50);
      expect(fromEnd()).toBeLessThan(VIEW);
    });

    it("jump: asked a frame after a delete arrives", async () => {
      const rows = await atEnd(401);
      // Nothing on the way to the target has been drawn.
      expect([...drawn].filter((n) => n >= 150 && n <= 300)).toEqual([]);
      quickFrames();
      told.length = 0;
      view.rerender(listOf(without(rows, "j375")));
      // The delete's scroll is heard, and the jump asked with no timer between:
      // virtua cannot have ended that scroll.
      act(() => frame());
      await jump("j200");
      await arrives("j200");
      // Otherwise this proves nothing: the request came after `shift`.
      expect(inWindow()).toBe(true);
    });

    it("jump: asked after older rows load above arrives", async () => {
      const rows = await atEnd();
      const older = channel("k", 50).map((m) => ({
        ...m,
        channel_id: rows[0].channel_id,
      }));
      quickFrames();
      told.length = 0;
      view.rerender(listOf([...older, ...rows]));
      // As "asked a frame after a delete": no timer between.
      act(() => frame());
      await jump();
      await arrives();
      // Otherwise this proves nothing: the request came after `shift`.
      expect(inWindow()).toBe(true);
    });

    // A jump that never starts is still one the reader asked for: they end at
    // its target and stay as steady there, whether or not a row went just before.
    it("jump: never started, arrives with a delete before it as without", async () => {
      const run = async (remove: boolean) => {
        const rows = await atEnd();
        await wheel(-2000);
        await settle(400);
        measuring = () => 0;
        if (remove) {
          view.rerender(listOf(without(rows, "j110")));
        }
        await jump("j40");
        // No row is measured, so virtua drops the scroll, and the one more.
        for (let i = 0; i < 150 && off("j40") !== 0; i++) await frames(1);
        const at = Math.abs(Number(off("j40")));
        // Guessed heights can put a different row at the top before measuring.
        // Follow the jump target itself as the row immediately above it grows.
        const top = "j39";
        const below = "j40";
        /** Where the row below went, each place in turn, from `expected`. */
        const places = async (expected: number) => {
          const seen: number[] = [];
          for (let i = 0; i < 25; i++) {
            await frames(1);
            const by = Math.round((yOf(below) ?? Number.NaN) - expected);
            if (seen.at(-1) !== by) seen.push(by);
          }
          return seen;
        };
        let was = yOf(below) as number;
        measuring = () => Number.POSITIVE_INFINITY;
        const measured = await places(was);
        was = yOf(below) as number;
        const before = heightFor;
        heightFor = (n) =>
          n === Number(top.slice(1)) ? before(n) + 100 : before(n);
        await act(async () => {
          const row = list.querySelector(`[data-row-id="${top}"]`) as Element;
          for (const observer of unmeasured.keys()) observer.measureAgain(row);
        });
        const grown = await places(was);
        was = yOf(below) as number;
        await wheel(-60);
        const scrolled = await places(was + 60);
        view.unmount();
        unmeasured.clear();
        heard = 0;
        return { at, measured, grown, scrolled };
      };
      const ordinary = await run(false);
      const removed = await run(true);
      expect([ordinary.at, removed.at]).toEqual([0, 0]);
      const far = (seen: number[]) => Math.max(...seen.map(Math.abs));
      expect(far(removed.measured)).toBeLessThanOrEqual(far(ordinary.measured));
      expect(far(removed.grown)).toBeLessThanOrEqual(far(ordinary.grown));
      expect(far(removed.scrolled)).toBeLessThanOrEqual(far(ordinary.scrolled));
    });

    it.each([
      ["a wheel step", () => wheel(-60)],
      [
        "PageUp",
        () => move(-60, () => fireEvent.keyDown(list, { key: "PageUp" })),
      ],
    ])("jump: ends at %s", async (_, input) => {
      const rows = await atEnd();
      await jump();
      await frames(1);
      view.rerender(listOf(without(rows, "j125")));
      await input();
      await settle(700);
      expect(fromEnd()).toBeCloseTo(60, 0);
    });

    it("jump: a second one during the first one's glide arrives", async () => {
      await atEnd();
      smoothly = { late: 0 };
      quickFrames();
      await jump("j70");
      for (let i = 0; i < 40 && fromEnd() < 600; i++) await frames(1);
      expect(glide).not.toBeNull();
      await jump("j50");
      await arrives("j50");
    });

    /** The first row that starts in view. */
    const reading = () =>
      [...list.querySelectorAll<HTMLElement>("[data-row-id]")].find(
        (row) => row.getBoundingClientRect().top >= 0,
      )?.dataset.rowId as string;

    /** As `wheel` and a tap, with nothing to wait for. */
    const turn = (by: number) => {
      fireEvent.wheel(list, { deltaY: by });
      list.scrollTop += by;
    };
    const tap = () => {
      fireEvent.touchStart(list);
      fireEvent.touchEnd(list);
    };

    /**
     * A smooth jump virtua has been asked for and cannot start yet. `then` is
     * done as it is asked for, ahead of every timer: virtua gives such a scroll
     * up after 150 ms, and the hold asks for it again after 300.
     */
    async function unstarted(then: () => void, id = "j200") {
      quickFrames();
      measuring = () => 0;
      told.length = 0;
      let done = false;
      onAsk.run = () => {
        onAsk.run = null;
        then();
        done = true;
      };
      await jump(id);
      for (let i = 0; i < 40 && !done; i++) await frames(1);
      expect(done).toBe(true);
      expect(smooths()).toBe(1);
      expect(asked.length).toBe(0);
    }

    it("jump: stopped by the wheel before it starts, the wheel alone moves", async () => {
      await atEnd(401);
      const id = reading();
      const y = yOf(id) as number;
      asked.length = 0;
      await unstarted(() => {
        turn(-60);
        measureAtOnce();
      });
      await settle(700);
      expect(fromEnd()).toBeCloseTo(60, 0);
      expect(yOf(id)).toBeCloseTo(y + 60, 0);
    });

    it("jump: stopped by a tap before it starts, the reader stays", async () => {
      await atEnd(401);
      await wheel(-2000);
      await settle(400);
      const id = reading();
      const y = yOf(id) as number;
      asked.length = 0;
      await unstarted(() => {
        tap();
        measureAtOnce();
      }, "j100");
      await settle(700);
      expect(yOf(id)).toBeCloseTo(y, 0);
    });

    /**
     * A reader in the middle, every row as tall as virtua guesses, so that
     * measuring corrects nothing and scrolls nothing.
     */
    async function amid() {
      const rows = channel("j", 401);
      view = render(listOf(rows));
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      guess = heightOf(list) / rows.length;
      heightFor = () => guess;
      await settle(400);
      await wheel(-2000);
      await settle(400);
    }

    // virtua may be left in the mode of the scroll it did not make, where a row
    // between the reader and that target moves the reader as it grows.
    it.each([
      ["measured just after", measureAtOnce, async () => {}, 1],
      ["measured too late for virtua", () => {}, () => pause(400), 0],
    ])(
      "jump: stopped by a tap, its rows %s, a row that then grows leaves the reader",
      async (_, atOnce, wait, writes) => {
        await amid();
        const written: ScrollToOptions[] = [];
        const write = list.scrollTo.bind(list);
        list.scrollTo = ((to: ScrollToOptions) => {
          written.push(to);
          write(to);
        }) as typeof list.scrollTo;
        asked.length = 0;
        const top = list.scrollTop;
        await unstarted(() => {
          tap();
          atOnce();
        }, "j100");
        await wait();
        measure();
        await settle(700);
        // virtua's write came, or did not, and nothing moved the list.
        expect
          .soft(written.filter((to) => to.behavior === "smooth"))
          .toHaveLength(writes);
        expect.soft(asked).toEqual([]);
        expect.soft(list.scrollTop).toBe(top);
        const id = reading();
        const y = yOf(id) as number;
        // The nearest row wholly above the view.
        const above = [...list.querySelectorAll<HTMLElement>("[data-row-id]")]
          .filter((row) => row.getBoundingClientRect().bottom <= 0)
          .at(-1) as HTMLElement;
        const grown = Number(above.dataset.rowId?.replace(/\D/g, ""));
        const height = heightOf(list);
        heightFor = (n) => guess + (n === grown ? 100 : 0);
        for (const observer of unmeasured.keys()) observer.measureAgain(above);
        await settle();
        expect.soft(heightOf(list)).toBe(height + 100);
        expect(yOf(id)).toBeCloseTo(y, 0);
      },
    );

    it("jump: after one stopped before it starts, jumping to the present arrives", async () => {
      await atEnd(401);
      await wheel(-2000);
      await settle(400);
      asked.length = 0;
      await unstarted(() => turn(-60), "j100");
      smoothly = { late: 0 };
      await act(async () => handle.current?.scrollToBottom("smooth"));
      measure();
      for (let i = 0; i < 20 && !glide; i++) await frames(1);
      // The smooth scroll reached the list, and was not taken for the jump's.
      expect(glide).not.toBeNull();
      for (let i = 0; i < 60 && fromEnd() >= 1; i++) await frames(1);
      expect(fromEnd()).toBeLessThan(1);
    });

    it("jump: after one stopped before it starts, a second ask still arrives", async () => {
      await atEnd(401);
      asked.length = 0;
      await unstarted(() => turn(-60), "j100");
      // The move is heard before the next click.
      await frames(1);
      const retry = holdRetry();
      told.length = 0;
      await jump("j200");
      for (let i = 0; i < 40 && !smooths(); i++) await frames(1);
      // No frame, so nothing is measured. The hold asks again after 300 ms, so
      // by then virtua, which waits 150, has dropped the first ask.
      await until(retry.due);
      measureAtOnce();
      await retry.release();
      await arrives("j200");
      expect(smooths()).toBe(2);
    });

    it.each([3, 5])(
      "jump: an opening one, wheeled in frame %i, moves by the wheel alone",
      async (frame) => {
        const rows = channel("j", 401);
        guess = 40;
        heightFor = tall;
        quickFrames();
        view = render(
          listOf(rows, {
            initialScrollMessageId: "j200",
            initialScrollAlign: "start",
          }),
        );
        list = view.container.querySelector(
          "[data-message-scroller]",
        ) as HTMLElement;
        await frames(frame);
        const id = reading();
        const y = yOf(id) as number;
        await wheel(-100);
        await settle(700);
        expect(yOf(id)).toBeCloseTo(y + 100, 0);
      },
    );

    it("jump: stopped in its glide, jumping to the present arrives", async () => {
      await atEnd(401);
      smoothly = { late: 0 };
      quickFrames();
      await jump("j100");
      for (let i = 0; i < 40 && !glide; i++) await frames(1);
      expect(glide).not.toBeNull();
      // A wheel that has moved nothing yet: the browser lets the glide run on.
      await move(0, () => fireEvent.wheel(list, { deltaY: -60 }));
      expect(glide).toBeNull();
      await act(async () => handle.current?.scrollToBottom("smooth"));
      for (let i = 0; i < 20 && !glide; i++) await frames(1);
      expect(glide).not.toBeNull();
      await settle();
      expect(fromEnd()).toBe(0);
    });

    it("jump: an opening one stopped, virtua is asked for where the list stands", async () => {
      const rows = channel("j", 401);
      guess = 40;
      heightFor = tall;
      quickFrames();
      // The jump ends by itself 150 ms after its last scroll. A slow run gets
      // to the wheel later than that, with no jump left to stop.
      holdFallback(150);
      view = render(
        listOf(rows, {
          initialScrollMessageId: "j200",
          initialScrollAlign: "start",
        }),
      );
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await frames(3);
      // A move virtua has not heard of.
      list.scrollTop -= 100;
      stoodAt.length = 0;
      const top = list.scrollTop;
      await move(0, () => fireEvent.wheel(list, { deltaY: -100 }));
      expect(stoodAt).toEqual([top]);
    });

    it("jump: leaves the reader where they are when the target goes", async () => {
      const rows = await atEnd();
      await jump();
      await frames(1);
      const seen = yOf("j149") as number;
      view.rerender(listOf(without(rows, "j104")));
      await settle(700);
      expect(yOf("j149")).toBeCloseTo(seen, 0);
    });

    describe("a row above the target that grows as a picture loads", () => {
      /** The row before the target, partly in view once the jump is there. */
      function grow() {
        const above = list.querySelector('[data-row-id="j103"]') as Element;
        heightFor = (n) => tall(n) + (n === 103 ? 300 : 0);
        for (const observer of unmeasured.keys()) observer.measureAgain(above);
      }

      it("jump: during the glide, glides on to the target", async () => {
        await gliding();
        for (
          let i = 0;
          i < 80 && !list.querySelector('[data-row-id="j103"]');
          i++
        ) {
          await frames(1);
        }
        expect(glide).not.toBeNull();
        grow();
        await arrives();
        expect(smooths()).toBe(2);
      });

      it("jump: after it has arrived, the target stays put", async () => {
        await gliding();
        for (let i = 0; i < 80 && (glide || off() !== 0); i++) await frames(1);
        // Long enough for the jump to be over, well inside its hold.
        await settle(300);
        expect(off()).toBe(0);
        grow();
        await settle();
        expect(off()).toBe(0);
        expect(smooths()).toBe(1);
      });
    });

    describe("an older page that lands during a jump", () => {
      let warned: ReturnType<typeof vi.spyOn>;
      beforeEach(() => {
        writesEndGlide = true;
        glideByFrames = true;
        warned = vi.spyOn(console, "warn").mockImplementation(() => {});
      });
      // The wait for a jump that never ends is not what lets any of these go.
      afterEach(() => {
        expect(String(warned.mock.calls)).not.toContain("Held rows");
      });

      const older = (rows: Message[]) =>
        channel("k", 50).map((m) => ({
          ...m,
          channel_id: rows[0].channel_id,
        }));
      /** virtua has been given rows above those it had. */
      const isIn = () => told.includes("shift");

      /**
       * `arrives` for a glide: it moves with the frames, which a busy machine
       * makes late, so the wait is for the arrival and not for a number of
       * frames. There the target must then stay, for 20 frames at least.
       */
      async function arrivesHeld(id = "j104") {
        let since = -1;
        for (let i = 0; i < 200; i++) {
          if (since >= 0 && i >= 80 && i - since > 20) break;
          await frames(1);
          if (since >= 0) expect(off(id)).toBe(0);
          else if (off(id) === 0) since = i;
        }
        expect(off(id), `${id} is this far from its place`).toBe(0);
      }

      /** A jump from the end, mid-glide, and then the page. */
      async function landed(more: Parameters<typeof listOf>[1] = {}) {
        const rows = await gliding(more);
        expect(glide).not.toBeNull();
        const all = [...older(rows), ...rows];
        told.length = 0;
        view.rerender(listOf(all, more));
        await act(async () => {});
        return { rows, all };
      }

      /** A message that starts in view, and where. */
      function inView() {
        const id = Array.from(list.querySelectorAll('[id^="message-"]'), (el) =>
          el.id.slice("message-".length),
        ).find((each) => {
          const y = yOf(each) as number;
          return y >= 0 && y < VIEW;
        }) as string;
        return { id, y: yOf(id) as number };
      }

      it("jump: waits until the jump has arrived, and the target stays put", async () => {
        await landed();
        expect(isIn()).toBe(false);
        await arrivesHeld();
        await settle(700);
        expect(isIn()).toBe(true);
        expect(off()).toBe(0);
      });

      it.each([
        ["a wheel step", () => wheel(-60)],
        [
          "PageUp",
          () => move(-60, () => fireEvent.keyDown(list, { key: "PageUp" })),
        ],
        // Against the glide, so that it cannot be taken for it.
        [
          "a move nothing announced",
          () =>
            act(async () => {
              list.scrollTop += 60;
            }),
        ],
      ])("jump: ended by %s, goes in at the next rest", async (_, input) => {
        const reported = vi.fn();
        await landed({ onScrollRangeChange: reported });
        await input();
        await frames(1);
        // Not in the input's own turn.
        expect(isIn()).toBe(false);
        const { id, y } = inView();
        await settle(700);
        expect(isIn()).toBe(true);
        expect(yOf(id)).toBeCloseTo(y, 0);
        // The place to save is always a row the reader was shown.
        expect(reported).toHaveBeenCalled();
        for (const [top] of reported.mock.calls) {
          expect(top).toMatch(/^j/);
        }
      });

      it("jump: ended by the reader's own message, goes in", async () => {
        const { all } = await landed({ currentUserId: "user-1" });
        view.rerender(
          listOf([...all, { ...all[all.length - 1], id: "j900" }], {
            currentUserId: "user-1",
          }),
        );
        // Let the queued scroll to the new end stop the glide before the
        // fixture advances it another frame and reports it as reader input.
        await act(async () => {});
        await settle(700);
        expect(isIn()).toBe(true);
        expect(fromEnd()).toBeLessThan(1);
        expect(handle.current?.isFollowingEnd()).toBe(true);
      });

      it("jump: ended by a way to the newest message, goes in", async () => {
        await landed();
        await act(async () => handle.current?.scrollToBottom("smooth"));
        expect(isIn()).toBe(false);
        await settle(700);
        expect(isIn()).toBe(true);
        expect(fromEnd()).toBeLessThan(1);
      });

      it.each([
        ["from the end", false],
        ["with newer messages not loaded", true],
      ])("jump: whose target goes, %s, goes in", async (_, isDetached) => {
        const { all } = await landed({ isDetached });
        expect(isIn()).toBe(false);
        const held = heightOf(list);
        view.rerender(listOf(without(all, "j104"), { isDetached }));
        await settle(700);
        // Not `isIn`: the removal alone is also rows given with `shift`.
        expect(heightOf(list)).toBeGreaterThan(held + 1000);
      });

      it("jump: whose target goes as the page lands, goes in", async () => {
        const rows = await gliding();
        const before = heightOf(list);
        view.rerender(listOf([...older(rows), ...without(rows, "j104")]));
        await act(async () => {});
        // Held by that very commit, which also ended the jump.
        expect(heightOf(list)).toBeLessThan(before);
        await settle(700);
        expect(heightOf(list)).toBeGreaterThan(before + 1000);
      });

      it("jump: a finger down holds the page until it lifts", async () => {
        await landed();
        await act(async () => {
          fireEvent.touchStart(list);
        });
        await frames(30);
        expect(isIn()).toBe(false);
        await act(async () => {
          fireEvent.touchEnd(list);
        });
        await settle(700);
        expect(isIn()).toBe(true);
      });

      it.each([
        ["its pointerup", new Event("pointerup")],
        ["a move with no button", new MouseEvent("pointermove")],
        ["the window losing focus", new Event("blur")],
      ])(
        "jump: a press on the scrollbar holds the page until %s",
        async (_, lift) => {
          await landed();
          await act(async () => pressScrollbar(list));
          await frames(30);
          expect(isIn()).toBe(false);
          await act(async () => {
            window.dispatchEvent(lift);
          });
          await settle(700);
          expect(isIn()).toBe(true);
        },
      );

      it("jump: a second one keeps the page held until it has arrived too", async () => {
        await landed();
        await jump("j40");
        await frames(2);
        expect(isIn()).toBe(false);
        await arrivesHeld("j40");
        await settle(700);
        expect(isIn()).toBe(true);
        expect(off("j40")).toBe(0);
      });

      it("jump: to a message of the held page, takes the page in and arrives", async () => {
        await landed();
        await jump("k25");
        await frames(1);
        expect(isIn()).toBe(true);
        await arrivesHeld("k25");
      });

      it("jump: takes the held page as the store has it by then", async () => {
        const { all } = await landed();
        view.rerender(
          listOf(
            without(all, "k49").map((m) =>
              m.id === "k48" ? { ...m, content: "edited" } : m,
            ),
          ),
        );
        // Neither the edit nor the removal halts the jump.
        await arrivesHeld();
        await settle(700);
        expect(isIn()).toBe(true);
        await jump("k48");
        await arrivesHeld("k48");
        expect(yOf("j0")).toBeDefined();
        expect(yOf("k49")).toBeUndefined();
      });

      it("jump: the intro waits for the last page", async () => {
        const last = {
          hasMore: false,
          welcomeContent: <div data-testid="intro" />,
        };
        await landed(last);
        expect(view.queryByTestId("intro")).toBeNull();
        await arrivesHeld();
        await settle(700);
        expect(view.queryByTestId("intro")).not.toBeNull();
        expect(off()).toBe(0);
      });

      it("jump: asks for nothing older while the page is held, nor as it goes in", async () => {
        const onLoadMore = vi.fn();
        const rows = await atEnd();
        smoothly = { late: 0 };
        quickFrames();
        // Near enough to the top for a rest there to ask for more.
        await jump("j5");
        for (let i = 0; i < 40 && !glide; i++) await frames(1);
        told.length = 0;
        view.rerender(listOf([...older(rows), ...rows], { onLoadMore }));
        await act(async () => {});
        expect(isIn()).toBe(false);
        await arrivesHeld("j5");
        await settle(700);
        expect(isIn()).toBe(true);
        expect(onLoadMore).not.toHaveBeenCalled();
      });

      it("jump: one to the top of the rows does not hold the page", async () => {
        const rows = await atEnd();
        smoothly = { late: 0 };
        quickFrames();
        await jump("j0");
        for (let i = 0; i < 40 && !glide; i++) await frames(1);
        told.length = 0;
        view.rerender(listOf([...older(rows), ...rows]));
        await act(async () => {});
        expect(isIn()).toBe(true);
      });
    });
  });

  beforeEach(() => {
    // Whatever a failed test left behind.
    measuring = () => Number.POSITIVE_INFINITY;
    eager = false;
    onAsk.run = null;
    told.length = 0;
    smoothly = null;
    glide = null;
    writesEndGlide = false;
    glideByFrames = false;
    realItems.on = false;
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    restore = stubLayout();
    // virtua drops row sizes from the start when rows go from above. Tall rows
    // there make that miss by enough to lose the reader's row; the rows around
    // the reader are as tall as guessed, so measuring them moves nothing.
    heightFor = (n) => (n < 40 ? 10 * guess : guess);
    heard = 0;
    seek = vi.spyOn(
      HoldPlace.prototype as unknown as { seek: (place: unknown) => void },
      "seek",
    );
  });

  afterEach(() => {
    document.removeEventListener("scroll", deaf, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    restore();
    unmeasured.clear();
  });

  describe("paging in the open channel", { tags: "seek-window" }, () => {
    const id = "channel-j";
    const before = useChatStore.getState();
    const ready = () =>
      wire.receive({ op: GatewayOp.Ready, d: { participant_id: "reader" } });
    const rows = channel("j", 151).map((r, i) => ({
      ...r,
      created_at: new Date(Date.UTC(2026, 0, 1, 12, 0, i)).toISOString(),
    }));
    const page = (from = 0, to = 50, more = true) => ({
      messages: rows.slice(from, to),
      hasMoreBefore: from > 0,
      hasMoreAfter: more,
    });
    const paths = () => wire.get.mock.calls.map(([path]) => path.split("?")[1]);
    const messagesNow = () => useChatStore.getState().messages;
    const gone = () => wire.get.mockRejectedValueOnce({ status: 404 });
    let chat: ReturnType<typeof useChatArea>;
    let hideList: () => void;
    // A browser sends a frame's scroll event ahead of its animation callbacks.
    // These run on the real clock here, so a slow run could have them first:
    // the list then asked for a newer page by heights it had only guessed.
    beforeEach(() => {
      const animate = window.requestAnimationFrame.bind(window);
      let due = false;
      vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
        if (!due) {
          due = true;
          animate(() => {
            due = false;
            if (!list || !view?.container.isConnected) return;
            followList();
            if (list.isConnected) sendScroll();
          });
        }
        return animate(run);
      });
    });
    async function openHistory(
      count = 150,
      detached = false,
      atEnd = false,
      start = 0,
      networkReads = false,
    ) {
      const loaded = rows.slice(start, start + count);
      const actions = createChatActions(useChatStore.getState, before.dispatch);
      actions.bootstrapChat = vi.fn(async () => {});
      const read = vi.fn();
      if (!networkReads) actions.markChannelRead = read;
      const gateway = createChatGateway(
        useChatStore.getState,
        before.dispatch,
        actions,
      );
      heightFor = () => 60;
      useChatStore.setState({
        user: { id: "reader", username: "reader" },
        activeChannelId: id,
        channels: [
          {
            id,
            channel_type: "text",
            position: 0,
            name: "Chat",
            created_at: rows[0].created_at,
          },
        ],
        actions,
        gateway,
        messages: loaded,
        messagesByChannelId: { [id]: loaded },
        messagesLoadedByChannelId: { [id]: true },
        messageHasMoreBeforeByChannelId: { [id]: false },
        messageHasMoreAfterByChannelId: { [id]: detached },
        scrollPositions: { [id]: detached ? "j18" : "BOTTOM" },
        jumpAnchors: {},
        readStates: { [id]: loaded.at(-1)!.created_at },
        lastMessageAt: networkReads
          ? { [id]: loaded.at(-1)!.created_at }
          : before.lastMessageAt,
      });
      wire.get.mockReset();
      function Chat({ hidden = false } = {}) {
        const area = useChatArea({ channelId: id });
        useLayoutEffect(() => {
          chat = area;
        });
        if (hidden) return null;
        const { localState } = area;
        return listOf(area.state.messages, {
          ref: area.virtualListRef,
          refreshPlace: localState.refreshPlace,
          endSpace: area.isDetached && !!localState.newerLoad,
          onLoadAfter:
            area.isDetached && area.hasMoreAfterAnchor
              ? area.handleLoadAfter
              : undefined,
          hasMore: area.hasMore,
          loading: area.loading,
          isDetached: area.isDetached,
          initialScrollMessageId: area.anchorScrollId,
          awaitingTarget: localState.openedChannelId !== id,
          initialScrollAlign: localState.initialScrollAlign,
          initialScrollBehavior: area.initialScrollBehavior,
          restoreInProgress: area.restoreInProgress,
          restoresSavedPlace: localState.restoresSavedPlace,
          onAtBottom: area.handleAtBottom,
          onScrollRangeChange: area.handleScrollRangeChange,
          onInitialScrollSettled: () => {
            area.handleInitialScrollSettled();
            area.setLocalState({ restoreInProgress: false });
          },
        });
      }
      act(ready);
      view = render(<Chat />);
      hideList = () => view.rerender(<Chat hidden />);
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await settle(400);
      if (!atEnd) {
        await wheel(-list.scrollTop);
        await settle();
        await wheel(1100);
        await settle();
        // Scrolling to an unmeasured part of the list can change the estimate.
        // Finish positioning the fixture before sending Ready.
        const y = yOf("j18");
        if (y !== undefined && y !== -20) {
          await wheel(y + 20);
          await settle();
        }
        expect(yOf("j18")).toBe(-20);
      }
      expect(wire.get).not.toHaveBeenCalled();
      read.mockClear();
      return read;
    }
    afterEach(() => {
      view?.unmount();
      useChatStore.setState(before, true);
    });
    it.each(["live", "pending"])(
      "pages through a gap after a jump with a %s tail",
      async (kind) => {
        const read = await openHistory(50, false, true);
        wire.get.mockResolvedValueOnce(page(50, 100));
        await act(async () => chat.handleJumpToMessage("j70"));
        await settle(400);
        expect(chat.isDetached).toBe(true);
        read.mockClear();
        if (kind === "live") {
          await act(async () =>
            wire.receive({
              op: GatewayOp.Dispatch,
              d: { event: "MESSAGE_CREATE", data: rows[150] },
            }),
          );
        } else {
          act(() =>
            before.dispatch({
              type: "APPEND_MESSAGE",
              message: { ...rows[150], pending: true, author_id: "reader" },
            }),
          );
        }
        expect(messagesNow().at(-1)?.id).toBe("j150");
        expect(read).not.toHaveBeenCalled();
        const cursor = encodeURIComponent(rows[99].created_at + "|j99");
        wire.get.mockImplementationOnce(async (path: string) =>
          path.includes(cursor) ? page(100, 150, false) : page(151, 151, false),
        );
        await act(async () => chat.handleLoadAfter());
        expect.soft(paths()[1]).toContain(cursor);
        expect(messagesNow().map((row) => row.id)).toEqual(
          rows.slice(50).map((row) => row.id),
        );
        expect(chat.isDetached).toBe(false);
        expect(read).not.toHaveBeenCalled();
      },
    );
    describe("the place after a fetched jump", () => {
      const kept = () => {
        const { scrollPositions, jumpAnchors } = useChatStore.getState();
        return [scrollPositions[id], jumpAnchors[id]];
      };
      const topRow = () =>
        [...list.querySelectorAll("[data-row-id]")]
          .find((row) => row.getBoundingClientRect().bottom > 0)
          ?.getAttribute("data-row-id");
      async function jumpTo(target: string, from: number) {
        wire.get.mockResolvedValueOnce(page(from, from + 50));
        await act(async () => chat.handleJumpToMessage(target));
        await settle(400);
        expect(chat.isDetached).toBe(true);
        expect(kept()).toEqual([target, target]);
      }

      it("is a second target, whatever the reader did after the first", async () => {
        await openHistory(50, false, true);
        await jumpTo("j70", 50);
        await wheel(-300);
        await settle(400);
        const [place, mark] = kept();
        expect(mark).toBeUndefined();
        expect(place).toBe(topRow());
        expect(place).not.toBe("j70");

        // The move from before this jump does not end the new anchor.
        await jumpTo("j120", 100);
        await act(async () => void fireEvent.scroll(list));
        await settle(400);
        expect(kept()).toEqual(["j120", "j120"]);
      });

      it("is the same target again after a reconnect took its rows away", async () => {
        await openHistory(50, false, true);
        await jumpTo("j70", 50);
        const y = yOf("j70");
        // Reads on to the next page, as far as a page around it lacks j70.
        wire.get.mockResolvedValueOnce(page(100, 140));
        for (let i = 0; i < 9; i++) {
          await wheel(300);
          await settle();
        }
        expect(kept()).toEqual([topRow(), undefined]);
        const from = Number(topRow()?.slice(1)) - 25;
        expect(from).toBeGreaterThan(70);
        wire.get.mockResolvedValueOnce(page(from, from + 50));
        await refresh();
        expect(messagesNow()[0].id).toBe("j" + from);

        // For a list left at the end of the page, which asks for the next one.
        wire.get.mockResolvedValue(page(100, 140));
        wire.get.mockResolvedValueOnce(page(50, 100));
        await act(async () => chat.handleJumpToMessage("j70"));
        await settle(400);
        expect(yOf("j70")).toBeCloseTo(y as number, 0);
        await act(async () => void fireEvent.scroll(list));
        await settle(400);
        expect(kept()).toEqual(["j70", "j70"]);
      });

      it.each(["key", "late picture", "arriving message"])(
        "stays the target after a %s that is no move of the reader's",
        async (kind) => {
          await openHistory(50, false, true);
          await jumpTo("j70", 50);
          if (kind === "key") {
            await act(async () => {
              fireEvent.keyDown(list, { key: "Shift" });
              fireEvent.keyDown(list, { key: "PageDown" });
            });
          } else if (kind === "late picture") {
            const row = list.querySelector('[data-row-id="j69"]');
            if (!row) throw Error("Row above the target is missing");
            heightFor = (n) => (n === 69 ? 260 : 60);
            for (const observer of unmeasured.keys())
              observer.measureAgain(row);
          } else {
            await act(async () =>
              wire.receive({
                op: GatewayOp.Dispatch,
                d: { event: "MESSAGE_CREATE", data: rows[150] },
              }),
            );
          }
          await settle(400);
          await act(async () => void fireEvent.scroll(list));
          await settle(400);
          expect(kept()).toEqual(["j70", "j70"]);
        },
      );
    });
    describe("the place at the end of a loaded part", () => {
      const kept = () => {
        const { scrollPositions, scrollOffsets, jumpAnchors } =
          useChatStore.getState();
        return [scrollPositions[id], scrollOffsets[id], jumpAnchors[id]];
      };
      /** The row at the top edge, how far it is cut off, and no mark. */
      const shown = () => {
        const row = [...list.querySelectorAll("[data-row-id]")].find(
          (row) => row.getBoundingClientRect().bottom > 0,
        );
        const top = row?.getAttribute("data-row-id");
        return [top, Math.round(-(yOf(top ?? "") ?? NaN)) || 0, undefined];
      };
      const rest = async () => {
        await act(async () => void fireEvent.scroll(list));
        await settle(400);
      };
      /** One fling from a fetched target to the end of the part around it. */
      async function flung() {
        await openHistory(50, false, true);
        wire.get.mockResolvedValueOnce(page(50, 100));
        await act(async () => chat.handleJumpToMessage("j70"));
        await settle(400);
        let answer!: (next?: ReturnType<typeof page>) => Promise<void>;
        wire.get.mockReturnValueOnce(
          new Promise((resolve, reject) => {
            answer = (next) =>
              act(async () => (next ? resolve(next) : reject({ status: 500 })));
          }),
        );
        await wheel(fromEnd());
        await settle(400);
        expect(fromEnd()).toBeLessThan(1);
        expect(chat.isDetached).toBe(true);
        return answer;
      }

      it.each(["arrives", "fails"])(
        "is where one fling has ended, when the next page %s",
        async (next) => {
          const answer = await flung();
          const place = shown();
          expect(kept()).toEqual(place);

          await answer(next === "arrives" ? page(100, 150) : undefined);
          await settle(400);
          expect(shown()).toEqual(place);
          expect(kept()).toEqual(place);
        },
      );

      it("gives way to the present, pressed while the next page loads", async () => {
        await flung();
        wire.get.mockResolvedValueOnce(page(101, 151, false));
        await act(async () => chat.handleJumpToPresent());
        list = view.container.querySelector<HTMLElement>(
          "[data-message-scroller]",
        )!;
        await settle(400);
        await rest();
        expect(chat.isDetached).toBe(false);
        expect(fromEnd()).toBe(0);
        expect(["BOTTOM", "j150"]).toContain(kept()[0]);
        expect(kept().slice(1)).toEqual([undefined, undefined]);
      });

      it.each(["nothing stored", "Jump to present after a jump"])(
        "is not stored for a reader at the real end: %s",
        async (kind) => {
          await openHistory(50, false, true);
          // As a channel that opened at its end and was not scrolled since.
          act(() => useChatStore.setState({ scrollPositions: {} }));
          if (kind !== "nothing stored") {
            wire.get.mockResolvedValueOnce(page(50, 100));
            await act(async () => chat.handleJumpToMessage("j70"));
            await settle(400);
            wire.get.mockResolvedValueOnce(page(101, 151, false));
            await act(async () => chat.handleJumpToPresent());
            list = view.container.querySelector<HTMLElement>(
              "[data-message-scroller]",
            )!;
            await settle(400);
          }
          const place = kept();
          expect(fromEnd()).toBe(0);
          // Too little to leave the end, but a move of the reader's.
          await wheel(-8);
          await settle(400);
          expect(kept()).toEqual(place);

          wire.get.mockRejectedValueOnce({ status: 500 });
          wire.get.mockRejectedValueOnce({ status: 500 });
          act(ready);
          await settle(1900);
          expect(chat.isDetached).toBe(true);
          await rest();
          expect(kept()).toEqual(place);
        },
      );

      it.each(["BOTTOM", "j49"])(
        "stays the real end, stored as %s, when a refresh cuts the list off",
        async (stored) => {
          await openHistory(50, false, true);
          await wheel(-300);
          await settle(400);
          expect(kept()).toEqual(shown());
          await wheel(fromEnd());
          await settle(400);
          expect(kept()[0]).toBe("BOTTOM");
          // As "Jump to present" leaves it.
          act(() =>
            before.dispatch({
              type: "SET_SCROLL_POSITION",
              channelId: id,
              messageId: stored,
            }),
          );
          wire.get.mockRejectedValueOnce({ status: 500 });
          wire.get.mockRejectedValueOnce({ status: 500 });
          act(ready);
          await settle(1900);
          expect(chat.isDetached).toBe(true);
          expect(chat.localState.newerLoad).toBe("failed");
          await rest();
          expect(kept()).toEqual([stored, undefined, undefined]);

          await wheel(-300);
          await settle(400);
          expect(kept()).toEqual(shown());
          await wheel(fromEnd());
          await settle(400);
          expect(kept()).toEqual(shown());
        },
      );
    });
    describe("Jump to present across Ready", () => {
      function nextPage() {
        let resolve!: (value: ReturnType<typeof page>) => void;
        let reject!: (reason: unknown) => void;
        wire.get.mockReturnValueOnce(
          new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          }),
        );
        return {
          finish: (end: number) =>
            act(async () => resolve(page(end - 50, end, false))),
          fail: () => act(async () => reject({ status: 500 })),
        };
      }
      function press() {
        const result = nextPage();
        act(() => void chat.handleJumpToPresent());
        return result;
      }
      function reconnect() {
        const result = nextPage();
        act(ready);
        return result;
      }
      const reads = () =>
        wire.put.mock.calls.filter(
          ([path]) => path === "/api/channels/" + id + "/read-state",
        );
      async function settleWindow() {
        // A jump into or out of history remounts the scroller.
        list = view.container.querySelector<HTMLElement>(
          "[data-message-scroller]",
        )!;
        await settle(400);
      }
      async function fromHistory() {
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        const failure = vi
          .spyOn(jumpToast, "sayJumpFailed")
          .mockImplementation(() => {});
        await openHistory(50, false, true, 0, true);
        wire.get.mockResolvedValueOnce(page(50, 100));
        await act(async () => chat.handleJumpToMessage("j70"));
        await settleWindow();
        expect(chat.isDetached).toBe(true);
        expect(useChatStore.getState().messagePageEndByChannelId[id]?.id).toBe(
          "j99",
        );
        act(() =>
          useChatStore.setState({
            lastMessageAt: { [id]: rows[99].created_at },
          }),
        );
        wire.put.mockClear();
        return failure;
      }

      it.each([
        "old first",
        "new first",
        "old fails",
        "two reconnects",
        "second press",
        "live arrival",
      ])("lands on the post-outage page once: %s", async (order) => {
        const failure = await fromHistory();
        const old = press();
        const fresh = reconnect();
        let latest = fresh;
        if (order === "two reconnects") latest = reconnect();
        if (order === "second press") latest = press();
        // The old page ends at j139 and misses the outage. It cannot complete the press.
        if (order === "old first") await old.finish(140);
        if (order === "old fails") await old.fail();
        if (order === "two reconnects") await fresh.finish(145);
        expect(messagesNow()).toEqual(rows.slice(50, 100));
        expect(chat.isDetached).toBe(true);
        expect(reads()).toHaveLength(0);
        if (order === "live arrival") {
          await act(async () =>
            wire.receive({
              op: GatewayOp.Dispatch,
              d: { event: "MESSAGE_CREATE", data: rows[150] },
            }),
          );
          await latest.finish(150);
        } else await latest.finish(151);
        await settleWindow();
        if (order === "second press") await fresh.fail();
        if (order !== "old first" && order !== "old fails")
          await old.finish(140);
        await settle();
        expect(paths()).toEqual(
          latest === fresh
            ? ["around=j70", "limit=50", "limit=50"]
            : ["around=j70", "limit=50", "limit=50", "limit=50"],
        );
        expect(messagesNow()).toEqual(
          rows.slice(order === "live arrival" ? 100 : 101),
        );
        expect(
          useChatStore.getState().messagePageEndByChannelId[id],
        ).toBeUndefined();
        expect(chat.isDetached).toBe(false);
        expect(chat.loading).toBe(false);
        expect(fromEnd()).toBe(0);
        expect(reads()).toHaveLength(1);
        expect(failure).not.toHaveBeenCalled();
        await act(async () => chat.handleLoadAfter());
        expect(paths().some((path) => path.includes("after="))).toBe(false);
      });

      it.each(["press", "reconnect", "SQL timestamp"])(
        "clears the unread dot after the newest message was deleted: %s",
        async (kind) => {
          await fromHistory();
          const newest = rows[150];
          await act(async () => {
            wire.receive({
              op: GatewayOp.Dispatch,
              d: { event: "MESSAGE_CREATE", data: newest },
            });
            wire.receive({
              op: GatewayOp.Dispatch,
              d: {
                event: "MESSAGE_DELETE",
                data: { id: newest.id, channel_id: id },
              },
            });
          });
          expect(useChatStore.getState().lastMessageAt[id]).toBe(
            newest.created_at,
          );
          expect(messagesNow().at(-1)?.id).toBe("j99");
          if (kind === "SQL timestamp") {
            // Chronologically later than j149, though it sorts before its ISO string.
            const sql = newest.created_at.replace("T", " ").slice(0, -1);
            act(() => useChatStore.setState({ lastMessageAt: { [id]: sql } }));
          }
          const request = press();
          if (kind === "reconnect") {
            const replacement = reconnect();
            await request.finish(140);
            await replacement.finish(150);
          } else await request.finish(150);
          await settleWindow();
          const { readStates, lastMessageAt } = useChatStore.getState();
          expect(chat.isDetached).toBe(false);
          expect(reads()).toHaveLength(1);
          // ChannelSidebar's isUnread compares the stored markers directly.
          expect
            .soft(hasUnreadMessages(id, readStates, lastMessageAt))
            .toBe(false);
          expect(readStates[id]).toBe(lastMessageAt[id]);
        },
      );

      it("keeps the reader's place and reports a failed replacement once", async () => {
        const failure = await fromHistory();
        const place = chat.virtualListRef.current!.firstVisible!()!;
        const old = press();
        const fresh = reconnect();
        await fresh.fail();
        await old.finish(140);
        await settle();
        expect(messagesNow()).toEqual(rows.slice(50, 100));
        expect(yOf(place.id)).toBe(place.y);
        expect(chat.isDetached).toBe(true);
        expect(chat.loading).toBe(false);
        expect(reads()).toHaveLength(0);
        expect(failure).toHaveBeenCalledTimes(1);
        expect(failure).toHaveBeenCalledWith(
          "Couldn't load the newest messages.",
        );
      });

      it.each(["channel", "jump", "loaded jump"])(
        "ignores both replies after a newer %s",
        async (kind) => {
          const failure = await fromHistory();
          const old = press();
          const fresh = reconnect();
          if (kind === "channel")
            act(() => useChatStore.setState({ activeChannelId: "other" }));
          else if (kind === "jump") {
            wire.get.mockResolvedValueOnce(page(0, 50));
            await act(async () => chat.handleJumpToMessage("j20"));
          } else await act(async () => chat.handleJumpToMessage("j82"));
          await fresh.finish(151);
          await old.fail();
          await settle(400);
          expect(messagesNow()).toEqual(
            kind === "jump" ? rows.slice(0, 50) : rows.slice(50, 100),
          );
          expect(chat.isDetached).toBe(true);
          if (kind !== "channel") expect(chat.loading).toBe(false);
          expect(reads()).toHaveLength(0);
          expect(failure).not.toHaveBeenCalled();
        },
      );
    });
    async function refresh() {
      await act(async () => {
        ready();
      });
      await settle(400);
    }
    it.each(["ten gone", "older page", "already detached"])(
      "keeps the visible row and its offset: %s",
      async (kind) => {
        const ten = kind === "ten gone";
        const read = await openHistory(
          ten ? 50 : 150,
          kind === "already detached",
        );
        wire.get.mockImplementation(async (path: string) =>
          ten
            ? page(10, 50, false)
            : path.includes("around=")
              ? page()
              : page(100, 150, false),
        );
        await refresh();
        expect.soft(paths()).toEqual(["around=j18"]);
        expect.soft(chat.isDetached).toBe(!ten);
        expect.soft(yOf("j20")).toBe(100);
        expect.soft(yOf("j18")).toBe(-20);
        expect(read).not.toHaveBeenCalled();
      },
    );
    it.each([1, 2, 3])(
      "tries only known neighbours after %i missing anchors",
      async (n) => {
        await openHistory();
        for (let i = 0; i < n; i++) gone();
        const keep = n === 1 ? "j19" : "j17";
        wire.get.mockResolvedValueOnce(
          n === 3
            ? page(100, 150, false)
            : {
                ...page(),
                messages: rows
                  .slice(0, 50)
                  .filter((m) => m.id !== "j18" && (n === 1 || m.id !== "j19")),
              },
        );
        await refresh();
        expect(paths()).toEqual(
          ["around=j18", "around=j19", "around=j17", "limit=50"].slice(
            0,
            n + 1,
          ),
        );
        if (n < 3) expect(yOf(keep)).toBe(-20);
        else expect(messagesNow()[0].id).toBe("j100");
      },
    );
    it("keeps the old window on a server failure", async () => {
      await openHistory();
      const old = messagesNow();
      wire.get.mockRejectedValueOnce({ status: 500 });
      await refresh();
      expect(paths()).toEqual(["around=j18"]);
      expect(messagesNow()).toBe(old);
      expect(yOf("j18")).toBe(-20);
    });
    describe("Ready at the measured end", { tags: "seek-ready" }, () => {
      const cursor = encodeURIComponent(rows[39].created_at + "|j39");
      const live = (index: number) =>
        act(async () => {
          wire.receive({
            op: GatewayOp.Dispatch,
            d: { event: "MESSAGE_CREATE", data: rows[index] },
          });
        });
      async function connected() {
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        const read = await openHistory(40, false, true);
        expect(chat.virtualListRef.current?.atReadEnd()).toBe(true);
        expect(messagesNow().at(-1)?.id).toBe("j39");
        return read;
      }
      describe("refresh end after deletion", () => {
        it.each(["before", "during", "fits", "seek"])(
          "follows the new end when the reader moved up: %s",
          async (when) => {
            vi.spyOn(document, "hasFocus").mockReturnValue(true);
            const fits = when === "fits";
            // The latest page may replace two deleted messages with older
            // history, moving the reader's row outside the rendered range.
            const start = when === "seek" ? 42 : 0;
            const count = when === "before" || when === "during" ? 40 : 10;
            const read = await openHistory(count, false, true, start);
            const end = fits ? 5 : start + count - 2;
            const pending = when === "before" ? undefined : delay();
            await wheel(fits ? -list.scrollTop : -120);
            await settle();
            const listRef = chat.virtualListRef.current!;
            expect(listRef.atReadEnd()).toBe(false);
            const place = listRef.firstVisible!()!;
            const top = list.scrollTop;
            const reply = pending ?? delay();
            act(() =>
              useChatStore.setState({
                readStates: { [id]: rows[1].created_at },
              }),
            );
            expect(read).not.toHaveBeenCalled();
            await act(async () => reply(page(0, end, false)));
            await settle();
            expect(paths()).toEqual([
              pending ? "limit=50" : "around=" + place.id,
            ]);
            expect(messagesNow()).toEqual(rows.slice(0, end));
            if (when === "seek") expect(seek).toHaveBeenCalled();
            else expect(list.scrollTop).toBe(top);
            expect(yOf(place.id)).toBe(place.y);
            expect(fromEnd()).toBe(0);
            expect
              .soft(read.mock.calls)
              .toEqual([[id, rows[end - 1].created_at]]);
            expect.soft(chat.virtualListRef.current!.atReadEnd()).toBe(true);
            await live(start + count);
            await settle();
            expect(fromEnd()).toBe(0);
            expect(read.mock.calls).toEqual([
              [id, rows[end - 1].created_at],
              [id, rows[start + count].created_at],
            ]);
          },
        );

        it("commits a latest reply while the list is unmounted", async () => {
          await connected();
          const reply = delay();
          hideList();
          expect(chat.virtualListRef.current).toBeNull();
          await act(async () => reply(page(0, 50, false)));
          expect(paths()).toEqual(["limit=50"]);
          expect(chat.isDetached).toBe(false);
          expect(messagesNow()).toEqual(rows.slice(0, 50));
        });
      });
      describe("latest reply", () => {
        it.each(["inside", "outside", "nothing missed", "retry", "live"])(
          "keeps the row the reader moved to: %s",
          async (kind) => {
            vi.spyOn(document, "hasFocus").mockReturnValue(true);
            const read = await openHistory(80, false, true);
            const retry = kind === "retry";
            if (retry) wire.get.mockRejectedValueOnce({ status: 500 });
            const reply = delay();
            if (retry) await settle(1700);
            const inside = kind === "inside";
            if (kind === "live") {
              await live(89);
              await settle();
            }
            await wheel(inside ? -575 : -3335);
            await settle();
            const place = chat.virtualListRef.current!.firstVisible!()!;
            const missed = kind !== "nothing missed";
            const end = missed ? 90 : 80;
            const latest = page(end - 50, end, false);
            expect(latest.messages.some((row) => row.id === place.id)).toBe(
              inside,
            );
            const requests = retry ? ["limit=50", "limit=50"] : ["limit=50"];
            expect(paths()).toEqual(requests);
            await act(async () => reply(latest));
            await settle();
            expect(paths()).toEqual(requests);
            expect(yOf(place.id)).toBe(place.y);
            expect(read).not.toHaveBeenCalled();
            expect(chat.isDetached).toBe(!inside);
            expect(chat.localState.newerLoad).toBeNull();
            if (inside) {
              expect(messagesNow()).toEqual(latest.messages);
              return;
            }
            const kept = rows.slice(0, 80);
            if (kind === "live") kept.push(rows[89]);
            expect(messagesNow()).toEqual(kept);
            wire.get.mockResolvedValueOnce(page(80, end, false));
            await wheel(fromEnd());
            await settle(450);
            expect(paths()).toHaveLength(requests.length + 1);
            expect(paths().at(-1)).toContain(
              "after=" + encodeURIComponent(rows[79].created_at + "|j79"),
            );
            expect(messagesNow()).toEqual(rows.slice(0, end));
            expect(chat.isDetached).toBe(false);
            if (missed) {
              expect(read).not.toHaveBeenCalled();
              await wheel(fromEnd());
              await settle();
              expect(read.mock.calls).toEqual([[id, rows[89].created_at]]);
            } else expect(read).not.toHaveBeenCalled();
          },
        );

        it("notices a scroll before its event is delivered", async () => {
          const read = await connected();
          const reply = delay();
          await wheel(-175);
          const place = chat.virtualListRef.current!.firstVisible!()!;
          await act(async () => reply(page(50, 100, false)));
          await settle();
          expect(paths()).toEqual(["limit=50"]);
          expect(yOf(place.id)).toBe(place.y);
          expect(chat.isDetached).toBe(true);
          expect(read).not.toHaveBeenCalled();
        });

        it("follows again after a round trip before the reply", async () => {
          const read = await connected();
          const reply = delay();
          await wheel(-540);
          await settle();
          await wheel(fromEnd());
          await settle();
          expect(read).not.toHaveBeenCalled();
          await act(async () => reply(page(0, 50, false)));
          await settle();
          expect(paths()).toEqual(["limit=50"]);
          expect(fromEnd()).toBe(0);
          expect(read.mock.calls).toEqual([[id, rows[49].created_at]]);
        });

        it.each(["reply", "retry delay"])(
          "follows a live arrival before layout catches up: %s",
          async (when) => {
            const read = await connected();
            const retry = when === "retry delay";
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            try {
              if (retry) wire.get.mockRejectedValueOnce({ status: 500 });
              const reply = delay();
              if (retry) await act(() => vi.advanceTimersByTimeAsync(999));
              // The new row has committed, but the list's scroll is still pending.
              const top = list.scrollTop;
              Object.defineProperty(list, "scrollTop", {
                configurable: true,
                get: () => top,
                set: () => {},
              });
              await live(50);
              expect(fromEnd()).toBeGreaterThan(12);
              expect(read).not.toHaveBeenCalled();
              if (retry) await act(() => vi.advanceTimersByTimeAsync(502));
              await act(async () => reply(page(0, 50, false)));
            } finally {
              Reflect.deleteProperty(list, "scrollTop");
              vi.useRealTimers();
            }
            await settle();
            expect(paths()).toEqual(
              retry ? ["limit=50", "limit=50"] : ["limit=50"],
            );
            expect(fromEnd()).toBe(0);
            expect(chat.isDetached).toBe(false);
            expect(read.mock.calls).toEqual([[id, rows[50].created_at]]);
          },
        );

        it.each(["channel", "jump"])(
          "ignores a reply after a %s change",
          async (kind) => {
            const read = await connected();
            const reply = delay();
            if (kind === "jump") {
              wire.get.mockResolvedValueOnce(page(50, 100));
              await act(async () => chat.handleJumpToMessage("j70"));
              // The jump replaces the scroller. Let paging arm before the
              // first measurement, then deliver scrolls to the new window:
              // the one at the guessed heights, and the one that corrects it.
              await act(async () => {
                await new Promise<void>((resolve) =>
                  requestAnimationFrame(() => resolve()),
                );
              });
              heard = 0;
              act(frame);
              act(frame);
            } else
              act(() => useChatStore.setState({ activeChannelId: "other" }));
            await act(async () => reply(page(0, 50, false)));
            await settle();
            if (kind === "jump")
              expect(yOf("j70")).toBe((VIEW - heightFor(70)) / 2);
            expect(paths()).toEqual(
              kind === "jump" ? ["limit=50", "around=j70"] : ["limit=50"],
            );
            expect(messagesNow()).toEqual(
              kind === "jump" ? rows.slice(50, 100) : rows.slice(0, 40),
            );
            expect(chat.isDetached).toBe(kind === "jump");
            expect(read).not.toHaveBeenCalled();
          },
        );
      });
      it.each(["in flight", "during delay", "scrolled up", "long gap"])(
        "retries once from the reader's current position: %s",
        async (when) => {
          const read = await connected();
          let fail!: (reason: unknown) => void;
          wire.get.mockReturnValueOnce(
            new Promise((_, reject) => {
              fail = reject;
            }),
          );
          // The live row may not be on the retry page yet.
          const start = when === "long gap" ? 100 : 0;
          const last = start + 50;
          wire.get.mockResolvedValueOnce(page(start, last, false));
          act(ready);
          if (when === "in flight") {
            await live(last);
            await settle();
            expect.soft(read).not.toHaveBeenCalled();
          }
          await act(async () => fail({ status: 500 }));
          if (when === "scrolled up") {
            await wheel(-540);
            await settle();
          }
          if (when !== "in flight") await live(last);
          await settle();
          const place = chat.virtualListRef.current?.firstVisible?.();
          expect(paths()).toEqual(["limit=50"]);
          expect(chat.isDetached).toBe(false);
          expect.soft(read).not.toHaveBeenCalled();
          if (when !== "scrolled up") expect(fromEnd()).toBe(0);
          await settle(1800);
          expect(paths()).toEqual([
            "limit=50",
            when === "scrolled up" ? "around=" + place?.id : "limit=50",
          ]);
          expect(messagesNow().map((row) => row.id)).toEqual(
            rows.slice(start, last + 1).map((row) => row.id),
          );
          expect(chat.isDetached).toBe(false);
          expect(chat.hasMore).toBe(start > 0);
          if (when === "scrolled up") {
            expect(place).toBeDefined();
            expect(yOf(place!.id)).toBe(place!.y);
            expect(read).not.toHaveBeenCalled();
          } else {
            expect(fromEnd()).toBe(0);
            expect(read.mock.calls).toEqual([[id, rows[last].created_at]]);
            if (when === "long gap") {
              wire.get.mockResolvedValueOnce(page(50, 100, false));
              await act(async () => chat.handleLoadMore());
              expect(paths().at(-1)).toContain("%7Cj100");
              expect(messagesNow()[0].id).toBe("j50");
            } else {
              await live(51);
              await settle();
              expect(fromEnd()).toBe(0);
              expect(read.mock.calls.at(-1)).toEqual([id, rows[51].created_at]);
            }
          }
        },
      );
      it.each(["unchanged", "live", "blurred", "covered"])(
        "releases a held read once on a quick reload: %s",
        async (kind) => {
          const read = await connected();
          const reply = delay();
          const cover = renderHook((active: boolean) => useCoversChat(active), {
            initialProps: kind === "covered",
          });
          try {
            if (kind === "blurred") {
              vi.mocked(document.hasFocus).mockReturnValue(false);
              fireEvent.blur(window);
            }
            if (kind === "unchanged") {
              act(() =>
                useChatStore.setState({
                  readStates: { [id]: rows[30].created_at },
                }),
              );
            } else await live(40);
            await settle();
            expect.soft(read).not.toHaveBeenCalled();
            const top = list.scrollTop;
            await act(async () => reply(page(0, 40, false)));
            await settle();
            expect(list.scrollTop).toBe(top);
            expect(paths()).toEqual(["limit=50"]);
            if (kind === "blurred" || kind === "covered") {
              expect(read).not.toHaveBeenCalled();
              vi.mocked(document.hasFocus).mockReturnValue(true);
              if (kind === "covered") cover.rerender(false);
              else fireEvent.focus(window);
              await settle();
            }
            expect(read.mock.calls).toEqual([
              [id, rows[kind === "unchanged" ? 39 : 40].created_at],
            ]);
          } finally {
            cover.unmount();
          }
        },
      );
      it.each([403, 404, 500])(
        "releases reads after a quiet latest-page %i",
        async (status) => {
          const read = await connected();
          wire.get.mockRejectedValueOnce({ status });
          wire.get.mockResolvedValueOnce(page(0, 40, false));
          act(ready);
          await settle(1800);
          expect(paths()).toEqual(
            status === 500 ? ["limit=50", "limit=50"] : ["limit=50"],
          );
          expect(chat.isDetached).toBe(false);
          expect(chat.localState.newerLoad).toBeNull();
          await live(40);
          await settle();
          expect(read.mock.calls).toEqual([[id, rows[40].created_at]]);
        },
      );
      it.each(["Ready", "jump", "channel"])(
        "cancels the delayed retry on a newer %s",
        async (kind) => {
          const read = await connected();
          wire.get.mockRejectedValueOnce({ status: 500 });
          act(ready);
          await settle();
          if (kind === "Ready") {
            wire.get.mockResolvedValueOnce(page(0, 40, false));
            act(ready);
          } else if (kind === "jump")
            await act(async () => chat.handleJumpToMessage("j18"));
          else act(() => useChatStore.setState({ activeChannelId: "other" }));
          await settle(1800);
          expect(paths()).toEqual(
            kind === "Ready" ? ["limit=50", "limit=50"] : ["limit=50"],
          );
          expect(read).not.toHaveBeenCalled();
        },
      );
      it("bounds a reload that never answers", async () => {
        const read = await connected();
        wire.get.mockReturnValueOnce(new Promise(() => {}));
        wire.get.mockResolvedValueOnce(page(0, 41, false));
        act(ready);
        const until = performance.now() + 17_000;
        while (paths().length === 1 && performance.now() < until)
          await frames(1);
        await settle();
        expect(paths()).toEqual(["limit=50", "limit=50"]);
        expect(wire.get.mock.calls[0][1].signal.aborted).toBe(true);
        expect(read.mock.calls).toEqual([[id, rows[40].created_at]]);
      });
      it.each(["stalled", "unchanged cursor"])(
        "leaves manual recovery available when forward paging fails: %s",
        async (kind) => {
          const read = await connected();
          wire.get
            .mockRejectedValueOnce({ status: 500 })
            .mockRejectedValueOnce({ status: 500 });
          act(ready);
          await settle(1800);
          expect(chat.localState.newerLoad).toBe("failed");
          if (kind === "stalled")
            wire.get.mockReturnValueOnce(new Promise(() => {}));
          else wire.get.mockResolvedValueOnce(page(39, 40));
          act(() => void chat.handleLoadAfter());
          const until = performance.now() + (kind === "stalled" ? 16_000 : 500);
          while (
            chat.localState.newerLoad === "retrying" &&
            performance.now() < until
          )
            await frames(1);
          await settle();
          expect(paths()).toHaveLength(3);
          expect(chat.localState.newerLoad).toBe("failed");
          expect(chat.isDetached).toBe(true);
          expect(read).not.toHaveBeenCalled();
        },
      );
      it.each(["last", "more", "still at end", "moved"])(
        "offers manual retry from the first cursor after two failures: %s",
        async (kind) => {
          const read = await connected();
          wire.get.mockRejectedValueOnce({ status: 500 });
          wire.get.mockRejectedValueOnce({ status: 500 });
          act(ready);
          await settle();
          await live(kind === "still at end" ? 40 : 50);
          await settle(1900);
          expect(paths()).toEqual(["limit=50", "limit=50"]);
          expect(chat.isDetached).toBe(true);
          expect(chat.localState.newerLoad).toBe("failed");
          expect(read).not.toHaveBeenCalled();
          let finish!: (value: ReturnType<typeof page>) => void;
          wire.get.mockReturnValueOnce(
            new Promise((resolve) => {
              finish = resolve;
            }),
          );
          if (kind === "still at end")
            wire.get.mockResolvedValueOnce(page(41, 42, false));
          act(() => void chat.handleLoadAfter());
          if (kind === "moved") {
            await wheel(-540);
            await settle();
          }
          const place = chat.virtualListRef.current?.firstVisible?.();
          await act(async () =>
            finish(
              kind === "still at end"
                ? page(40, 41)
                : page(40, 51, kind === "more"),
            ),
          );
          await settle(450);
          expect(paths()[2]).toContain("after=" + cursor);
          expect(chat.localState.newerLoad).toBeNull();
          if (kind === "still at end") {
            expect(paths()[3]).toContain("%7Cj40");
            expect(messagesNow().at(-1)?.id).toBe("j41");
            return;
          }
          expect(messagesNow()).toEqual(rows.slice(0, 51));
          if (kind === "moved") {
            expect(place).toBeDefined();
            expect(yOf(place!.id)).toBe(place!.y);
            expect(read).not.toHaveBeenCalled();
          } else if (kind === "more") {
            expect(chat.isDetached).toBe(true);
            expect(read).not.toHaveBeenCalled();
            wire.get.mockResolvedValueOnce(page(101, 151, false));
            await act(async () => chat.handleJumpToPresent());
            await settle();
            expect(messagesNow().at(-1)?.id).toBe("j150");
          } else {
            expect(fromEnd()).toBe(0);
            expect(read.mock.calls).toEqual([[id, rows[50].created_at]]);
          }
          expect(chat.isDetached).toBe(false);
        },
      );
    });
    it("loads only the latest page at the attached end", async () => {
      await openHistory(50, false, true);
      wire.get.mockResolvedValueOnce(page(101, 151, false));
      await refresh();
      expect(paths()).toEqual(["limit=50"]);
      expect(messagesNow().at(-1)?.id).toBe("j150");
      expect(chat.isDetached).toBe(false);
    });
    it("reattaches a detached window with no newer page", async () => {
      await openHistory(50, true);
      wire.get.mockResolvedValueOnce(page(0, 50, false));
      await refresh();
      expect(chat.isDetached).toBe(false);
      expect(yOf("j18")).toBe(-20);
    });
    function delay() {
      let reply!: (value: ReturnType<typeof page>) => void;
      wire.get.mockReturnValueOnce(
        new Promise((resolve) => {
          reply = resolve;
        }),
      );
      act(ready);
      return reply;
    }
    it.each(["500", "older", "empty", "unchanged", "new rows", "blurred"])(
      "rechecks the end during reconnect when the reader gets there before the reply: %s",
      async (kind) => {
        const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
        const read = await openHistory(40);
        act(() =>
          useChatStore.setState({ readStates: { [id]: rows[10].created_at } }),
        );
        let resolve!: (value: ReturnType<typeof page>) => void;
        let reject!: (error: unknown) => void;
        wire.get.mockReturnValueOnce(
          new Promise((ok, fail) => {
            resolve = ok;
            reject = fail;
          }),
        );
        act(ready);
        expect(paths()).toEqual(["around=j18"]);
        if (kind === "blurred") {
          focus.mockReturnValue(false);
          fireEvent.blur(window);
        }
        await wheel(fromEnd());
        await settle(400);
        expect(fromEnd()).toBe(0);
        expect(read).not.toHaveBeenCalled();
        const y = yOf("j39");
        expect(y).toBeDefined();
        if (kind === "older") {
          act(() => chat.setLocalState({ hasMore: true }));
          wire.get.mockResolvedValueOnce(page(0, 0, false));
          await act(async () => chat.handleLoadMore());
          expect(paths().at(-1)).toContain("before=");
        }
        const failed = kind === "500" || kind === "empty";
        const reopened = failed || kind === "older";
        const added = kind === "500" || kind === "older" || kind === "new rows";
        if (reopened)
          wire.get.mockResolvedValueOnce(page(40, added ? 50 : 40, false));
        await act(async () => {
          if (failed) reject({ status: 500 });
          else resolve(page(0, kind === "new rows" ? 50 : 40, false));
        });
        await settle(500);
        if (reopened) {
          expect(paths().filter((path) => path.includes("after="))).toEqual([
            expect.stringContaining("%7Cj39"),
          ]);
        }
        expect(chat.isDetached).toBe(false);
        if (added) {
          expect(messagesNow()).toEqual(rows.slice(0, 50));
          expect(yOf("j39")).toBe(y);
          expect(read).not.toHaveBeenCalled();
          await wheel(fromEnd());
          await settle();
          expect(fromEnd()).toBe(0);
          expect(read.mock.calls).toEqual([[id, rows[49].created_at]]);
          return;
        }
        if (kind === "blurred") {
          expect(read).not.toHaveBeenCalled();
          focus.mockReturnValue(true);
          fireEvent.focus(window);
          await settle();
        }
        expect(read.mock.calls).toEqual([[id, rows[39].created_at]]);
        await act(async () =>
          wire.receive({
            op: GatewayOp.Dispatch,
            d: { event: "MESSAGE_CREATE", data: rows[40] },
          }),
        );
        await settle();
        expect(messagesNow().at(-1)?.id).toBe("j40");
        expect(fromEnd()).toBe(0);
      },
    );
    it("ignores a late reply after the next Ready", async () => {
      await openHistory();
      const first = delay();
      wire.get.mockResolvedValueOnce(page(5, 55));
      await refresh();
      await act(async () => first(page()));
      expect(messagesNow()[0].id).toBe("j5");
      expect(paths()).toEqual(["around=j18", "around=j18"]);
    });
    it("keeps a pending send, a live arrival and an edit during reload", async () => {
      await openHistory();
      const pending = {
        ...rows[150],
        id: "sending",
        pending: true,
        author_id: "reader",
      };
      act(() => before.dispatch({ type: "APPEND_MESSAGE", message: pending }));
      const reply = delay();
      await act(async () => {
        before.dispatch({
          type: "UPDATE_MESSAGE",
          id: "j20",
          content: "changed",
        });
        before.dispatch({ type: "APPEND_MESSAGE", message: rows[150] });
        reply(page());
      });
      expect(chat.isDetached).toBe(true);
      expect(messagesNow().find((m) => m.id === "j20")?.content).toBe(
        "changed",
      );
      expect(messagesNow()).toEqual(
        expect.arrayContaining([pending, rows[150]]),
      );
      // A live tail is not the cursor for the missing history.
      wire.get.mockResolvedValueOnce(page(50, 100));
      await act(async () => chat.handleLoadAfter());
      expect(paths()[1]).toContain(
        encodeURIComponent(rows[49].created_at + "|j49"),
      );
      expect(messagesNow()[99].id).toBe("j99");
      expect(messagesNow().at(-1)?.created_at).toBe(rows[150].created_at);
    });
    it("discards a reply for a different channel", async () => {
      await openHistory();
      const original = messagesNow();
      const reply = delay();
      act(() => useChatStore.setState({ activeChannelId: "other" }));
      await act(async () => reply(page()));
      expect(messagesNow()).toBe(original);
    });
    it.each(["within", "beyond", "500", "older", "jump"])(
      "reaches every missed message by scrolling after %s",
      async (kind) => {
        const read = await openHistory(100);
        let resolve!: (value: ReturnType<typeof page>) => void;
        let reject!: (error: unknown) => void;
        wire.get.mockReturnValueOnce(
          new Promise((ok, fail) => {
            resolve = ok;
            reject = fail;
          }),
        );
        act(ready);
        if (kind === "within") await wheel(180);
        if (kind === "beyond") await wheel(3000);
        if (kind === "jump")
          await act(async () => chat.handleJumpToMessage("j84"));
        if (kind === "older") {
          act(() => chat.setLocalState({ hasMore: true }));
          wire.get.mockResolvedValueOnce(page(0, 0, false));
          await act(async () => chat.handleLoadMore());
          expect(paths().at(-1)).toContain("before=");
        }
        await settle(400);
        await act(async () =>
          wire.receive({
            op: GatewayOp.Dispatch,
            d: { event: "MESSAGE_CREATE", data: rows[150] },
          }),
        );
        await settle();
        const visible = chat.virtualListRef.current?.firstVisible?.();
        if (kind === "within" || kind === "beyond") {
          expect(visible).toBeDefined();
          expect(Number(visible!.id.slice(1)) < 50).toBe(kind === "within");
        }
        await act(async () => {
          if (kind === "500") reject({ status: 500 });
          else resolve(page());
        });
        await settle(400);
        const within = kind === "within";
        expect.soft(chat.isDetached).toBe(true);
        expect.soft(chat.hasMoreAfterAnchor).toBe(true);
        expect
          .soft(useChatStore.getState().messageHasMoreAfterByChannelId[id])
          .toBe(true);
        if (kind === "within" || kind === "beyond") {
          expect.soft(yOf(visible!.id)).toBe(visible!.y);
        }
        expect.soft(messagesNow().at(-2)?.id).toBe(within ? "j49" : "j99");
        expect(paths()).toHaveLength(kind === "older" ? 2 : 1);
        expect(read).not.toHaveBeenCalled();

        // Reach the open end through the list, including the live tail.
        for (const last of within ? [49, 99] : [99]) {
          const cursor = encodeURIComponent(
            rows[last].created_at + "|" + rows[last].id,
          );
          wire.get.mockImplementationOnce(async (path: string) =>
            path.includes(cursor)
              ? page(last + 1, last + 51, last === 49)
              : page(151, 151, false),
          );
          await wheel(fromEnd());
          await settle(500);
          expect.soft(paths().at(-1)).toContain(cursor);
          if (last === 49) expect(read).not.toHaveBeenCalled();
        }
        expect(messagesNow().map((m) => m.id)).toEqual(rows.map((m) => m.id));
        expect(chat.isDetached).toBe(false);
      },
    );
    it("leaves a newer jump's window alone when the refresh returns", async () => {
      await openHistory(50);
      const reply = delay();
      wire.get.mockResolvedValueOnce(page(101, 151, false));
      await act(async () => chat.handleJumpToMessage("j125"));
      await settle(400);
      await act(async () => reply(page()));
      expect(messagesNow()).toEqual(rows.slice(101));
      expect(chat.hasMoreAfterAnchor).toBe(false);
      expect(useChatStore.getState().messageHasMoreAfterByChannelId[id]).toBe(
        false,
      );
    });
    it("preserves the previous open cursor on a failed Ready", async () => {
      await openHistory(50, false, true);
      wire.get.mockResolvedValueOnce(page(50, 100));
      await act(async () => chat.handleJumpToMessage("j70"));
      await settle(400);
      await act(async () =>
        wire.receive({
          op: GatewayOp.Dispatch,
          d: { event: "MESSAGE_CREATE", data: rows[150] },
        }),
      );
      wire.get.mockRejectedValueOnce({ status: 500 });
      await refresh();
      wire.get.mockResolvedValueOnce(page(100, 150, false));
      await act(async () => chat.handleLoadAfter());
      expect(paths().at(-1)).toContain("%7Cj99");
      expect(messagesNow().map((row) => row.id)).toEqual(
        rows.slice(50).map((row) => row.id),
      );
    });
    it("leaves the reader in control after a restored row", async () => {
      await openHistory();
      wire.get.mockResolvedValueOnce(page());
      await refresh();
      await wheel(180);
      await settle();
      expect(yOf("j23")).toBe(100);
    });
    it("does not count an expanded history page as new while blurred", async () => {
      const read = await openHistory(40, true);
      fireEvent.blur(window);
      wire.get.mockResolvedValueOnce(page());
      await refresh();
      expect(messagesNow()).toHaveLength(50);
      expect(chat.unreadCount).toBe(0);
      expect(read).not.toHaveBeenCalled();
    });

    it("does not try neighbours after a newer Ready wins", async () => {
      await openHistory();
      let reject!: (reason: unknown) => void;
      wire.get.mockReturnValueOnce(
        new Promise((_, fail) => {
          reject = fail;
        }),
      );
      act(ready);
      wire.get.mockResolvedValueOnce(page(5, 55));
      await refresh();
      await act(async () => reject({ status: 404 }));
      expect(paths()).toEqual(["around=j18", "around=j18"]);
      expect(messagesNow()[0].id).toBe("j5");
    });

    it("keeps a blurred reconnect unread and allows a jump to the present", async () => {
      const read = await openHistory();
      fireEvent.blur(window);
      const reply = delay();
      await act(async () =>
        wire.receive({
          op: GatewayOp.Dispatch,
          d: { event: "MESSAGE_CREATE", data: rows[150] },
        }),
      );
      await act(async () => reply(page()));
      await settle();
      expect(chat.isDetached).toBe(true);
      expect(chat.unreadCount).toBe(1);
      expect(useChatStore.getState().lastMessageAt[id]).toBe(
        rows[150].created_at,
      );
      expect(read).not.toHaveBeenCalled();
      wire.get.mockResolvedValueOnce(page(101, 151, false));
      await act(async () => chat.handleJumpToPresent());
      expect(chat.isDetached).toBe(false);
      expect(read).not.toHaveBeenCalled();
      expect(paths()).toEqual(["around=j18", "limit=50"]);
    });
  });
  describe("the end of the list", { tags: "seek-window" }, () => {
    const tall = (n: number) => 60 + (n % 5) * 30;
    const all = channel("j", 151);
    const loaded = all.slice(0, 101);
    const detached = {
      isDetached: true,
      initialScrollMessageId: "j50",
      onLoadAfter: () => {},
    };
    const attached = { initialScrollMessageId: "j50" };

    async function show(rows: Message[], more = {}) {
      guess = 40;
      heightFor = tall;
      view = render(listOf(rows, more));
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await settle(400);
    }
    /** At the end of what is loaded, newer messages still to come. */
    async function atLoadedEnd() {
      await show(loaded, detached);
      for (let i = 0; i < 40 && fromEnd() >= 1; i++) {
        await wheel(400);
        await frames(1);
      }
      await settle();
      expect(fromEnd()).toBeLessThan(1);
    }
    /** The last page is stored, and then, or with it, the list is attached. */
    async function lastPage(together: boolean) {
      if (!together) {
        await act(async () => view.rerender(listOf(all, detached)));
      }
      await act(async () => view.rerender(listOf(all, attached)));
    }
    /** The last row gets 100 px shorter, and the browser clamps the list. */
    async function shrink(id: string) {
      const n = Number(id.slice(1));
      heightFor = (each) => tall(each) - (each === n ? 100 : 0);
      const row = list.querySelector(`[data-row-id="${id}"]`) as Element;
      for (const observer of unmeasured.keys()) observer.measureAgain(row);
      await frames(2);
      await act(async () => {
        const top = list.scrollTop;
        list.scrollTop = top;
      });
      await settle();
      expect(fromEnd()).toBeLessThan(1);
    }

    const inputs = [
      ["a wheel", () => wheel(100), () => {}],
      [
        "a finger",
        () => move(0, () => fireEvent.touchStart(list)),
        () => fireEvent.touchEnd(list),
      ],
    ] as const;

    it.each(
      inputs.flatMap(([name, down, up]) => [
        [name, "after its rows", false, down, up] as const,
        [name, "with its rows", true, down, up] as const,
      ]),
    )(
      "%s at the loaded end: the last page, attached %s, leaves the reader",
      async (_, __, together, down, up) => {
        await atLoadedEnd();
        const y = yOf("j100") as number;
        await down();
        await lastPage(together);
        await act(async () => {
          up();
        });
        await settle(700);
        expect(yOf("j100")).toBeCloseTo(y, 0);
      },
    );

    it("a further page under a turning wheel is not reported as the end", async () => {
      const bottoms: boolean[] = [];
      const props = {
        ...detached,
        onAtBottom: (at: boolean) => bottoms.push(at),
      };
      await show(loaded, props);
      for (let i = 0; i < 40 && fromEnd() >= 1; i++) {
        await wheel(400);
        await frames(1);
      }
      await settle();
      expect(bottoms.at(-1)).toBe(true);
      await wheel(100);
      await act(async () => view.rerender(listOf(all.slice(0, 121), props)));
      await frames(1);
      await wheel(200);
      await frames(2);
      expect(fromEnd()).toBeGreaterThan(VIEW);
      expect(bottoms.at(-1)).toBe(false);
    });

    it("jumping to the present from an older window opens at the end", async () => {
      await show(loaded, detached);
      await act(async () =>
        view.rerender(listOf(all, { initialScrollMessageId: "BOTTOM" })),
      );
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await settle(700);
      expect(fromEnd()).toBeLessThan(1);
    });

    it("after a remount while detached, the last page leaves the reader", async () => {
      await show(loaded, detached);
      await act(async () =>
        view.rerender(
          listOf(loaded, { ...detached, initialScrollMessageId: "j60" }),
        ),
      );
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await settle(400);
      for (let i = 0; i < 40 && fromEnd() >= 1; i++) {
        await wheel(400);
        await frames(1);
      }
      await settle();
      const y = yOf("j100") as number;
      await wheel(100);
      await act(async () =>
        view.rerender(
          listOf(all, { ...detached, initialScrollMessageId: "j60" }),
        ),
      );
      await act(async () =>
        view.rerender(listOf(all, { initialScrollMessageId: "j60" })),
      );
      await settle(700);
      expect(yOf("j100")).toBeCloseTo(y, 0);
    });

    it("a row that shrinks to the end has new messages followed again", async () => {
      await show(all);
      await wheel(-60);
      await settle(400);
      expect(fromEnd()).toBeCloseTo(60, 0);
      await shrink("j149");
      await act(async () =>
        view.rerender(
          listOf([...all, { ...all[0], id: "j151", author_id: "user-2" }]),
        ),
      );
      await settle(400);
      expect(fromEnd()).toBeLessThan(1);
    });

    it.each([
      ["after its rows", false],
      ["with its rows", true],
    ])(
      "clamped to the loaded end, the last page, attached %s, leaves the reader",
      async (_, together) => {
        await atLoadedEnd();
        await wheel(-60);
        await settle(400);
        await shrink("j99");
        const y = yOf("j100") as number;
        await lastPage(together);
        await settle(700);
        expect(yOf("j100")).toBeCloseTo(y, 0);
      },
    );

    /** The row at the top of the view, cut off or not. */
    const topRow = () =>
      [...list.querySelectorAll("[data-row-id]")]
        .find((row) => row.getBoundingClientRect().bottom > 0)
        ?.getAttribute("data-row-id");

    it.each(["no rows", "rows awaiting a target", "first own message"])(
      "a bottom restore cannot settle the next channel (%s)",
      async (opening) => {
        guess = 40;
        heightFor = () => 40;
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        vi.spyOn(document, "hidden", "get").mockReturnValue(false);
        const before = useChatStore.getState();
        const rows = channel("b", 60);
        const id = rows[0].channel_id;
        const own = opening === "first own message";
        const markChannelRead = vi.fn();
        const sendMessage = vi.fn(async () => {
          useChatStore.setState({ messages: [rows[0]] });
        });
        let answer!: () => void;
        const page = {
          messages: own ? [] : rows,
          hasMoreBefore: false,
          hasMoreAfter: false,
        };
        const loadMessages = () =>
          new Promise<typeof page>((resolve) => {
            answer = () => resolve(page);
          });
        useChatStore.setState({
          user: { id: rows[0].author_id, username: "reader" },
          activeChannelId: id,
          messages: opening === "rows awaiting a target" ? rows : [],
          messagesLoadedByChannelId: {},
          scrollPositions: own ? {} : { [id]: "b12" },
          actions: {
            ...before.actions,
            markChannelRead,
            sendMessage,
            loadMessages,
          },
        });
        const hook = renderHook(() => useChatArea({ channelId: id }));
        const reports = vi.fn();
        const settled = vi.fn();
        const next = () => {
          const chat = hook.result.current;
          return listOf(chat.state.messages, {
            currentUserId: chat.state.user?.id,
            initialScrollMessageId: chat.anchorScrollId,
            initialScrollAlign: chat.localState.initialScrollAlign,
            awaitingTarget: chat.localState.openedChannelId !== id,
            restoreInProgress: chat.restoreInProgress,
            onAtBottom: (atEnd, source) => {
              reports(atEnd, source);
              chat.handleAtBottom(atEnd, source);
            },
            onInitialScrollSettled: () => {
              settled();
              chat.handleInitialScrollSettled();
              chat.setLocalState({ restoreInProgress: false });
            },
          });
        };
        try {
          view = render(
            listOf(channel("a", 60), {
              initialScrollMessageId: "a12",
              initialScrollAlign: "start",
            }),
          );
          act(() => {
            handle.current!.scrollToBottom("auto");
            view.rerender(next());
          });
          await act(async () => {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            );
          });
          expect.soft(reports).not.toHaveBeenCalled();
          expect.soft(markChannelRead).not.toHaveBeenCalled();
          expect.soft(settled).not.toHaveBeenCalled();
          await act(async () => {
            useChatStore.setState({ messages: page.messages });
            answer();
          });
          view.rerender(next());
          if (own) {
            // An empty channel has no scroller. Its composer still sends.
            expect(
              view.container.querySelector("[data-message-scroller]"),
            ).toBeNull();
            expect(reports).not.toHaveBeenCalled();
            act(() => hook.result.current.handleSend("hello"));
            expect(sendMessage).toHaveBeenCalledTimes(1);
            view.rerender(next());
          }
          list = view.container.querySelector(
            "[data-message-scroller]",
          ) as HTMLElement;
          await settle(400);
          expect(reports).toHaveBeenCalledExactlyOnceWith(own, "opened");
          expect(settled).toHaveBeenCalledTimes(1);
          expect(hook.result.current.restoreInProgress).toBe(false);
          if (own) expect(fromEnd()).toBeLessThan(1);
          else {
            expect(Math.abs(yOf("b12") ?? Infinity)).toBeLessThanOrEqual(1);
            expect(markChannelRead).not.toHaveBeenCalled();
          }
        } finally {
          view?.unmount();
          hook.unmount();
          useChatStore.setState(before, true);
        }
      },
    );

    describe("focused opening with the complete first page", () => {
      // The shared channel fixture normally gives every row the same time.
      const dated = (prefix: string) =>
        channel(prefix, 60).map((row, i) => ({
          ...row,
          created_at: new Date(Date.UTC(2026, 11, 20, 12, 0, i)).toISOString(),
        }));
      const a = dated("a");
      const b = dated("b");
      const first = a[0].channel_id;
      const next = b[0].channel_id;

      const openings = [
        { from: "fresh", target: "first unread" },
        { from: "fresh", target: "saved row" },
        { from: "end", target: "first unread" },
        { from: "above", target: "first unread" },
        { from: "fresh", target: "last screen" },
        { from: "above", target: "last screen" },
        { from: "fresh", target: "BOTTOM" },
        { from: "above", target: "BOTTOM" },
        { from: "fresh", target: "BOTTOM", jump: "b59" },
        { from: "fresh", target: "BOTTOM", jump: "b12" },
      ] as const;

      function opening(scenario: (typeof openings)[number]) {
        const { from, target } = scenario;
        const jump = "jump" in scenario ? scenario.jump : null;
        guess = 40;
        heightFor = () => 40;
        const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
        vi.spyOn(document, "hidden", "get").mockReturnValue(false);
        const before = useChatStore.getState();
        const unread = target === "last screen" ? 57 : 12;
        const saved = target === "saved row" ? "b4" : undefined;
        const bottom = target === "BOTTOM";
        const markChannelRead = vi.fn((channelId: string) => {
          const rows = useChatStore.getState().messagesByChannelId[channelId];
          before.dispatch({
            type: "UPDATE_READ_STATE",
            channelId,
            timestamp: rows[rows.length - 1].created_at,
          });
        });
        const loadMessages = vi.fn(async () => ({
          messages: [],
          hasMoreBefore: false,
          hasMoreAfter: false,
          failed: true,
        }));
        const loadMessagesAround = vi.fn(async () => ({
          hasMoreBefore: false,
          hasMoreAfter: false,
          failed: true,
        }));
        useChatStore.setState({
          activeChannelId: from === "fresh" ? next : first,
          messages: from === "fresh" ? b : a,
          messagesByChannelId: { [first]: a, [next]: b },
          messagesLoadedByChannelId: { [first]: true, [next]: true },
          messageHasMoreBeforeByChannelId: { [first]: false, [next]: false },
          messageHasMoreAfterByChannelId: { [first]: false, [next]: false },
          readStates: {
            [first]: a[59].created_at,
            [next]: b[unread - 1].created_at,
          },
          scrollPositions:
            bottom || saved
              ? { [first]: "BOTTOM", [next]: saved ?? "BOTTOM" }
              : { [first]: "BOTTOM" },
          jumpAnchors: {},
          actions: {
            ...before.actions,
            markChannelRead,
            loadMessages,
            loadMessagesAround,
          },
        });

        // Mount the list and hook together. The hook's passive effects must
        // not be given an extra turn before the child lays out its rows.
        const banners: number[] = [];
        const opened = vi.fn();
        function Chat() {
          const channelId = useChatStore((state) => state.activeChannelId);
          const chat = useChatArea({ channelId });
          const { localState } = chat;
          useLayoutEffect(() => {
            if (channelId === next) banners.push(chat.unreadCount);
          });
          return listOf(chat.state.messages, {
            ref: chat.virtualListRef,
            hasMore: chat.hasMore,
            loading: chat.loading,
            isDetached: chat.isDetached,
            initialScrollMessageId: chat.anchorScrollId,
            awaitingTarget: localState.openedChannelId !== channelId,
            initialScrollAlign: localState.initialScrollAlign,
            initialScrollBehavior: chat.initialScrollBehavior,
            restoreInProgress: chat.restoreInProgress,
            restoresSavedPlace: localState.restoresSavedPlace,
            unreadSeparatorId: chat.unreadSeparatorId,
            onAtBottom: chat.handleAtBottom,
            onScrollRangeChange: chat.handleScrollRangeChange,
            onInitialScrollSettled: () => {
              opened(channelId, chat.anchorScrollId, chat.isDetached);
              chat.handleInitialScrollSettled();
              chat.setLocalState({ restoreInProgress: false });
            },
          });
        }
        async function settleOpening(pauseAfter?: number) {
          list = view.container.querySelector(
            "[data-message-scroller]",
          ) as HTMLElement;
          heard = 0;
          if (pauseAfter !== undefined) {
            await frames(pauseAfter);
            await act(async () => {
              await new Promise((resolve) => setTimeout(resolve, 180));
            });
          }
          await settle(400);
          expect(list.isConnected).toBe(true);
        }

        return {
          Chat,
          before,
          settleOpening,
          opened,
          markChannelRead,
          focus,
          unread,
          saved,
          bottom,
          loadMessages,
          loadMessagesAround,
          banners,
          jump,
        };
      }

      const fresh = () => opening({ from: "fresh", target: "first unread" });
      const position = () => useChatStore.getState().scrollPositions[next];

      it.each([0, 1, 2])(
        "does not save the first unread when measurements pause after %i frames",
        async (count) => {
          const { Chat, before, settleOpening, markChannelRead } = fresh();
          try {
            view = render(<Chat />);
            await settleOpening(count);
            expect(yOf("b12")).toBe(0);
            expect(markChannelRead).not.toHaveBeenCalled();
            expect(position()).toBeUndefined();
          } finally {
            view?.unmount();
            useChatStore.setState(before, true);
          }
        },
      );

      it.each([
        { action: "growth only", readThrough: 25 },
        { action: "growth only", readThrough: 59 },
        { action: "wheel", readThrough: 25 },
        { action: "touch", readThrough: 25 },
        { action: "key", readThrough: 25 },
        { action: "wheel then growth", readThrough: 25 },
        { action: "growth then wheel", readThrough: 25 },
      ])(
        "returns after $action at first unread, read elsewhere through $readThrough",
        async ({ action, readThrough }) => {
          const { Chat, before, settleOpening, opened, markChannelRead } =
            fresh();
          async function grow(id: string) {
            const row = list.querySelector(`[data-row-id="${id}"]`);
            if (!row) throw Error("Row above the reader is missing");
            heightFor = (n) => ("b" + n === id ? 140 : 40);
            for (const observer of unmeasured.keys())
              observer.measureAgain(row);
            await settle(400);
          }
          try {
            view = render(<Chat />);
            await settleOpening();
            expect(yOf("b12")).toBe(0);
            if (action.startsWith("growth")) {
              await grow("b11");
              expect(yOf("b12")).toBe(0);
              expect.soft(position()).toBeUndefined();
            }
            const moved = action !== "growth only";
            const saved = action === "wheel" ? "b12" : "b15";
            if (moved) {
              if (action === "touch") {
                await move(120, () => fireEvent.touchStart(list));
                await frames(1);
                fireEvent.touchEnd(list);
              } else if (action === "key") {
                await move(120, () =>
                  fireEvent.keyDown(list, { key: "PageDown" }),
                );
              } else await wheel(action === "wheel" ? 3 : 120);
              await settle(400);
              expect(position()).toBe(saved);
              if (action === "wheel then growth") {
                await grow("b14");
                expect(position()).toBe(saved);
              }
            }
            expect(markChannelRead).not.toHaveBeenCalled();
            act(() =>
              useChatStore.setState({ activeChannelId: first, messages: a }),
            );
            await settleOpening();
            act(() =>
              before.dispatch({
                type: "UPDATE_READ_STATE",
                channelId: next,
                timestamp: b[readThrough].created_at,
              }),
            );
            opened.mockClear();
            act(() =>
              useChatStore.setState({ activeChannelId: next, messages: b }),
            );
            await settleOpening();
            const target = moved
              ? saved
              : readThrough === 59
                ? "BOTTOM"
                : "b26";
            expect(opened).toHaveBeenLastCalledWith(next, target, false);
            if (target === "BOTTOM") expect(fromEnd()).toBeLessThan(1);
            else
              expect(Math.abs(yOf(target) ?? Infinity)).toBeLessThanOrEqual(1);
          } finally {
            view?.unmount();
            useChatStore.setState(before, true);
          }
        },
      );

      it.each(openings)("opens on $target from $from ($jump)", async (item) => {
        const { from, target } = item;
        const {
          Chat,
          before,
          settleOpening,
          opened,
          markChannelRead,
          focus,
          unread,
          saved,
          bottom,
          loadMessages,
          loadMessagesAround,
          banners,
          jump,
        } = opening(item);
        try {
          view = render(<Chat />);
          await settleOpening();
          if (from !== "fresh") {
            expect(fromEnd()).toBeLessThan(1);
            if (from === "above") {
              await wheel(-2 * VIEW);
              await settle(400);
              expect(fromEnd()).toBeGreaterThan(VIEW);
            }
            markChannelRead.mockClear();
            act(() =>
              useChatStore.setState({ activeChannelId: next, messages: b }),
            );
            await settleOpening();
          }
          expect(loadMessages).not.toHaveBeenCalled();
          expect(loadMessagesAround).not.toHaveBeenCalled();
          const anchor = bottom ? "BOTTOM" : (saved ?? b[unread].id);
          expect(opened).toHaveBeenLastCalledWith(next, anchor, false);
          expect(banners.length).toBeGreaterThan(0);
          expect(useChatStore.getState().scrollPositions[next]).toBe(
            bottom ? "BOTTOM" : saved,
          );
          if (bottom || target === "last screen") {
            expect(fromEnd()).toBeLessThan(1);
            if (bottom) {
              expect(banners.every((count) => count === 0)).toBe(true);
            } else {
              expect(yOf("b57")).toBeGreaterThan(0);
              expect(yOf("b57")).toBeLessThan(VIEW);
            }
          } else {
            expect(fromEnd()).toBeGreaterThan(VIEW);
            expect(Math.abs(yOf(anchor) ?? Infinity)).toBeLessThanOrEqual(1);
            expect.soft(banners.at(-1)).toBe(b.length - unread);
            expect.soft(markChannelRead).not.toHaveBeenCalled();
            expect
              .soft(useChatStore.getState().readStates[next])
              .toBe(b[unread - 1].created_at);
            focus.mockReturnValue(false);
            fireEvent(window, new Event("blur"));
            focus.mockReturnValue(true);
            fireEvent(window, new Event("focus"));
            expect.soft(banners.at(-1)).toBe(b.length - unread);
            expect.soft(markChannelRead).not.toHaveBeenCalled();
            await wheel(heightOf(list));
            await settle(400);
            expect(fromEnd()).toBeLessThan(1);
          }
          expect(banners.at(-1)).toBe(0);
          if (bottom)
            expect(markChannelRead).toHaveBeenCalledExactlyOnceWith(next);
          else
            expect(markChannelRead).toHaveBeenCalledExactlyOnceWith(
              next,
              b[59].created_at,
            );

          if (from !== "fresh" || !bottom) return;
          // A live row needs no second bottom transition. At the read, the
          // actual virtualizer must have brought it into view.
          const errors = vi.spyOn(console, "error");
          const arrival = {
            ...b[59],
            id: "b60",
            author_id: "other",
            created_at: "2026-12-20T12:01:00.000Z",
          };
          markChannelRead.mockClear();
          markChannelRead.mockImplementationOnce(() => {
            expect(fromEnd()).toBeLessThan(1);
            expect(yOf(arrival.id)).toBeGreaterThanOrEqual(0);
            expect(yOf(arrival.id)).toBeLessThan(VIEW);
          });
          if (jump)
            fireEvent(
              window,
              new CustomEvent("jump-to-message", {
                detail: { channelId: next, messageId: jump },
              }),
            );
          act(() =>
            before.dispatch({ type: "APPEND_MESSAGE", message: arrival }),
          );
          expect(markChannelRead).not.toHaveBeenCalled();
          await act(async () => {
            frame();
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            );
          });
          if (jump) {
            expect(markChannelRead).not.toHaveBeenCalled();
            await settle(1100);
            if (jump === "b12") {
              expect(fromEnd()).toBeGreaterThan(VIEW);
              expect(markChannelRead).not.toHaveBeenCalled();
              return;
            }
          } else {
            expect(markChannelRead).toHaveBeenCalledOnce();
            await settle(400);
          }
          expect(markChannelRead).toHaveBeenCalledExactlyOnceWith(
            next,
            arrival.created_at,
          );
          expect(errors.mock.calls.flat().join(" ")).not.toContain("flushSync");
        } finally {
          view?.unmount();
          useChatStore.setState(before, true);
        }
      });
    });

    describe("back at a saved row too near the end of its page", () => {
      const page = channel("s", 30);
      const saved = {
        hasMore: false,
        isDetached: true,
        initialScrollMessageId: "s27",
        initialScrollAlign: "start",
        initialScrollBehavior: "auto",
        restoresSavedPlace: true,
      } as const;

      beforeEach(() => {
        guess = 40;
        heightFor = () => 40;
      });

      async function openSaved(more: Parameters<typeof listOf>[1] = {}) {
        view = render(listOf(page, { ...saved, ...more }));
        list = view.container.querySelector(
          "[data-message-scroller]",
        ) as HTMLElement;
        await settle(400);
      }
      /** Two rows in view above the saved one grow, as late pictures do. */
      async function growAbove() {
        heightFor = (n) => (n === 24 || n === 26 ? 120 : 40);
        for (const id of ["s24", "s26"]) {
          const row = list.querySelector(`[id="message-${id}"]`) as Element;
          for (const observer of unmeasured.keys()) observer.measureAgain(row);
        }
        await settle(400);
      }

      it.each([
        "saved row",
        "jump",
        "scroll after jump",
        "following",
        "empty page",
      ])(
        "checks the reader's position on focus after the last page (%s)",
        async (place) => {
          const before = useChatStore.getState();
          const channelId = page[0].channel_id;
          const latest = place === "empty page" ? page : channel("s", 60);
          const initial = latest.slice(-1);
          const other = channel("a", 1);
          const otherId = other[0].channel_id;
          const jump = place === "jump" || place === "scroll after jump";
          const markChannelRead = vi.fn();
          const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
          useChatStore.setState({
            activeChannelId: otherId,
            messages: other,
            messagesByChannelId: { [otherId]: other, [channelId]: initial },
            messagesLoadedByChannelId: { [otherId]: true, [channelId]: true },
            scrollPositions: jump ? {} : { [channelId]: "s27" },
            jumpAnchors: {},
            actions: {
              ...before.actions,
              markChannelRead,
              loadMessagesAround: async () => {
                useChatStore.setState({ messages: page });
                return { hasMoreBefore: false, hasMoreAfter: true };
              },
              loadMessagesAfter: async () => {
                useChatStore.setState({ messages: latest });
                return { hasMoreAfter: false };
              },
            },
          });
          const hook = renderHook(
            (id: string) => useChatArea({ channelId: id }),
            { initialProps: otherId },
          );
          const savedId = () =>
            useChatStore.getState().scrollPositions[channelId];
          const props = () => ({
            ...saved,
            initialScrollMessageId:
              hook.result.current.localState.anchorScrollId,
            initialScrollAlign:
              hook.result.current.localState.initialScrollAlign,
            restoresSavedPlace:
              hook.result.current.localState.restoresSavedPlace,
            isDetached: hook.result.current.localState.isDetached,
            onAtBottom: hook.result.current.handleAtBottom,
            onScrollRangeChange: hook.result.current.handleScrollRangeChange,
            onInitialScrollSettled:
              hook.result.current.handleInitialScrollSettled,
          });
          try {
            // The same chat view was at the end in the previous channel.
            act(() => hook.result.current.handleAtBottom(true));
            await act(async () => {
              useChatStore.setState({
                activeChannelId: channelId,
                messages: initial,
              });
              hook.rerender(channelId);
            });
            if (jump) {
              await act(async () => {
                await hook.result.current.handleJumpToMessage("s27");
              });
            }
            expect(props().isDetached).toBe(true);
            await openSaved(props());
            expect(fromEnd()).toBeLessThan(1);
            const y = yOf("s27");
            expect(y).toBeGreaterThan(100);
            expect(savedId()).toBe("s27");
            await act(async () => {
              await hook.result.current.handleLoadAfter();
            });
            expect(props().isDetached).toBe(false);
            await act(async () => view.rerender(listOf(latest, props())));
            expect(savedId()).toBe("s27");
            if (place === "scroll after jump") {
              // No quiet frame between the last page and the reader's wheel.
              // Go four rows and one pixel, clear of either row boundary.
              await wheel(4 * 40 + 1);
              await settle(400);
              expect(topRow()).toBe("s24");
              // Rest and the chat's delayed save can run late on a busy tab.
              for (let i = 0; i < 100 && savedId() === "s27"; i++) {
                await frames(1);
              }
              expect(savedId()).toBe("s24");
            } else {
              await settle();
              expect(yOf("s27")).toBe(y);
            }
            if (place === "empty page") expect(fromEnd()).toBeLessThan(1);
            else expect(fromEnd()).toBeGreaterThan(VIEW);
            const reachEnd = async () => {
              await wheel(heightOf(list));
              await settle();
              expect(fromEnd()).toBeLessThan(1);
            };
            if (place === "following") await reachEnd();
            markChannelRead.mockClear();
            focus.mockReturnValue(false);
            fireEvent(window, new Event("blur"));
            const rows = channel("s", latest.length + 1);
            act(() => useChatStore.setState({ messages: rows }));
            await act(async () => view.rerender(listOf(rows, props())));
            await settle();
            expect(hook.result.current.localState.unreadCount).toBe(1);
            expect(markChannelRead).not.toHaveBeenCalled();
            focus.mockReturnValue(true);
            fireEvent(window, new Event("focus"));
            if (place === "saved row" || jump) {
              expect(fromEnd()).toBeGreaterThan(VIEW);
              expect.soft(hook.result.current.localState.unreadCount).toBe(1);
              expect.soft(markChannelRead).not.toHaveBeenCalled();
              expect(savedId()).toBe(
                place === "scroll after jump" ? "s24" : "s27",
              );
              await reachEnd();
            } else expect(fromEnd()).toBeLessThan(1);
            expect(hook.result.current.localState.unreadCount).toBe(0);
            expect(markChannelRead).toHaveBeenCalledExactlyOnceWith(
              channelId,
              rows[rows.length - 1].created_at,
            );
          } finally {
            view?.unmount();
            hook.unmount();
            useChatStore.setState(before, true);
          }
        },
      );

      describe("with a tall message cut off at the top", () => {
        const tall = { ...saved, isDetached: false } as const;
        const cut = { ...tall, initialScrollMessageId: "s10" } as const;
        beforeEach(() => {
          heightFor = (n) => (n === 10 ? 1000 : 40);
        });

        it.each([
          ["as it was left", {}, 300, -300],
          // The line and the header's gap it brings: 1.5 and 1 rem.
          ["under a new line", { unreadSeparatorId: "s10" }, 300, -340],
          [
            "with half of that line left",
            { unreadSeparatorId: "s10" },
            -28,
            -12,
          ],
          ["with that line gone again", {}, -28, -1],
          ["now shorter than that", {}, 5000, -976],
        ])("opens it %s", async (_, more, savedOffset, y) => {
          await openSaved({ ...cut, ...more, savedOffset });
          expect(yOf("s10")).toBeCloseTo(y, 0);
        });

        const unloaded = (img: HTMLImageElement | null) => {
          if (img) Object.defineProperty(img, "complete", { value: false });
        };
        afterEach(() => void (inItems.media = null));
        it.each([
          ["a video without a size yet", <video key="v" muted />, -1200],
          [
            "a picture still loading",
            <img key="p" alt="" ref={unloaded} />,
            -1200,
          ],
          [
            "only an avatar still loading",
            <img
              key="a"
              alt=""
              ref={unloaded}
              style={{ position: "absolute" }}
            />,
            -976,
          ],
        ])("takes it for shorter or not with %s", async (_, media, y) => {
          inItems.media = media;
          await openSaved({ ...cut, savedOffset: 1200 });
          expect(yOf("s10")).toBeCloseTo(y, 0);
        });

        it("reports how much is cut off, and whose move it was", async () => {
          const reported = vi.fn();
          await openSaved({
            ...cut,
            savedOffset: 300,
            onScrollRangeChange: reported,
          });
          await act(async () => void fireEvent.scroll(list));
          await settle(400);
          expect(reported.mock.calls).not.toContainEqual([
            expect.anything(),
            expect.anything(),
            true,
          ]);

          await wheel(50);
          await settle(400);
          expect(reported.mock.lastCall).toEqual(["s10", 350, true]);
        });
      });

      it("keeps the row through late loads", async () => {
        const reported = vi.fn();
        const more = { onScrollRangeChange: reported };
        await openSaved(more);
        // The page ends before the row can reach the top.
        expect(fromEnd()).toBeLessThan(12);
        const y = yOf("s27") as number;
        expect(y).toBeGreaterThan(100);
        const reports = reported.mock.calls.length;

        await growAbove();
        expect(yOf("s27")).toBeCloseTo(y, 0);
        // The browser tells of the correction; another row is on top by now.
        await act(async () => {
          fireEvent.scroll(list);
        });
        await settle(400);
        expect(reported.mock.calls.slice(reports)).toEqual([]);

        const rows = [...page, ...channel("s", 60).slice(30)];
        const attached = { ...saved, ...more, isDetached: false };
        await act(async () => view.rerender(listOf(rows, attached)));
        await settle(400);
        expect(yOf("s27")).toBeCloseTo(y, 0);

        // The saved row goes: what is above stays, the next takes its place.
        const above = yOf("s26") as number;
        const left = rows.filter((m) => m.id !== "s27");
        await act(async () => view.rerender(listOf(left, attached)));
        await settle(400);
        expect(yOf("s26")).toBeCloseTo(above, 0);
        expect(yOf("s28")).toBeCloseTo(y, 0);

        // The saved message is gone, so nothing of it is kept: at the next move
        // the reader's place is the row on top again.
        reported.mockClear();
        const top = topRow() as string;
        const over = Number(top.slice(1)) - 1;
        heightFor = (n) => (n === 24 || n === 26 || n === over ? 120 : 40);
        const row = list.querySelector(`[id="message-s${over}"]`) as Element;
        for (const observer of unmeasured.keys()) observer.measureAgain(row);
        await settle(400);
        expect(topRow()).toBe(top);
        // It is sent at the list's next rest, which a busy machine can put off
        // past the quiet above.
        for (let i = 0; i < 100 && !reported.mock.calls.length; i++) {
          await frames(1);
        }
        expect(reported.mock.lastCall?.[0]).toBe(top);
      });

      it("does not save the row that late loads brought to the top, when a press ends the hold before the rest", async () => {
        const reported = vi.fn();
        await openSaved({ onScrollRangeChange: reported });
        const y = yOf("s27") as number;
        const reports = reported.mock.calls.length;
        expect(list.classList).not.toContain("is-scrolling");

        heightFor = (n) => (n === 24 || n === 26 ? 130 : 40);
        // All in one task: no timer, so no rest, comes between the correction
        // and the press.
        await act(async () => {
          for (const id of ["s24", "s26"]) {
            const row = list.querySelector(`[id="message-${id}"]`) as Element;
            for (const observer of unmeasured.keys())
              observer.measureAgain(row);
          }
          for (const observer of unmeasured.keys()) observer.deliver();
          // The correction, and virtua hearing of it, are microtasks.
          for (let i = 0; i < 10; i++) await Promise.resolve();
          expect(yOf("s27")).toBeCloseTo(y, 0);
          expect(list.classList).toContain("is-scrolling");
          fireEvent.pointerDown(
            list.querySelector('[id="message-s27"]') as Element,
          );
          heard = list.scrollTop;
        });
        await settle(400);

        expect(list.classList).not.toContain("is-scrolling");
        expect(topRow()).toBe("s24");
        expect(
          reported.mock.calls.slice(reports).map(([id]) => id),
        ).not.toContain("s24");
      });

      it("follows again when nothing newer turns up", async () => {
        await openSaved();
        const attached = { ...saved, isDetached: false };

        await act(async () => view.rerender(listOf(page, attached)));
        await settle(400);
        const rows = channel("s", 31);
        await act(async () => view.rerender(listOf(rows, attached)));
        await settle(400);

        expect(fromEnd()).toBeLessThan(12);
        expect(yOf("s30")).not.toBeUndefined();
      });

      it("keeps the row as a page held through its jump goes in", async () => {
        const older = channel("o", 20).map((m) => ({
          ...m,
          channel_id: page[0].channel_id,
        }));
        view = render(listOf(page, saved));
        list = view.container.querySelector(
          "[data-message-scroller]",
        ) as HTMLElement;
        told.length = 0;
        await act(async () =>
          view.rerender(listOf([...older, ...page], saved)),
        );
        // Held: the jump to the saved row still runs.
        expect(told).not.toContain("shift");
        await settle(700);
        expect(told).toContain("shift");
        const y = yOf("s27") as number;
        expect(y).toBeGreaterThan(100);

        await growAbove();
        expect(yOf("s27")).toBeCloseTo(y, 0);
      });
    });

    it("still tells the row on top of a reader held through a delete", async () => {
      const reported = vi.fn();
      const more = { onScrollRangeChange: reported };
      const rows = channel("k", 200);
      guess = 40;
      heightFor = () => 40;
      view = render(listOf(rows, more));
      list = view.container.querySelector(
        "[data-message-scroller]",
      ) as HTMLElement;
      await settle(400);
      // Into the middle, with a row cut off at the top.
      await wheel(4010 - list.scrollTop);
      await settle(400);
      const top = topRow() as string;
      reported.mockClear();

      // A row far above goes: the reader is held where they are.
      const left = rows.filter((m) => m.id !== "k5");
      await act(async () => view.rerender(listOf(left, more)));
      await settle(400);

      expect(topRow()).toBe(top);
      expect(reported.mock.lastCall?.[0]).toBe(top);
    });
  });

  it("keeps the reader on their row", async () => {
    const held = await removeAround();
    // The row had dropped out, so it had to be brought back.
    expect(held.leftThePage).toBe(true);
    await settle();
    expect(yOf(held.id)).toBeCloseTo(held.y, 0);
  });

  it.each([
    ["a wheel up", -100, () => fireEvent.wheel(list, { deltaY: -100 })],
    ["a wheel down", 100, () => fireEvent.wheel(list, { deltaY: 100 })],
    ["a finger", -100, () => fireEvent.touchStart(list)],
    [
      "a scroll key",
      -300,
      () => fireEvent.keyDown(document.body, { key: "PageUp" }),
    ],
    ["the scrollbar", -300, () => fireEvent.pointerDown(list)],
  ])("leaves %s right afterwards alone", async (_, by, input) => {
    const held = await removeAround();
    expect(seek).toHaveBeenCalled();
    await move(by, input);
    seek.mockClear();
    asked.length = 0;
    await settle();
    expect(asked).toEqual([]);
    expect(yOf(held.id)).toBeCloseTo(held.y - by, 0);
    expect(seek).not.toHaveBeenCalled();
  });

  it("keeps a press on a row, with no scroll, where it is", async () => {
    const held = await removeAround();
    await move(0, () =>
      fireEvent.pointerDown(list.querySelector("[data-row-id]") as HTMLElement),
    );
    await settle();
    expect(yOf(held.id)).toBeCloseTo(held.y, 0);
  });

  /** The first row that starts `from` px down the view, or lower. */
  const top = (from = 0) =>
    [...list.querySelectorAll<HTMLElement>("[data-row-id]")].find(
      (row) => row.getBoundingClientRect().top >= from,
    )?.dataset.rowId as string;

  /** Five turns of the wheel, each moving what is read by just that much. */
  async function wheelThrough(by: number) {
    for (let turn = 0; turn < 5; turn++) {
      // A row that is still in view afterwards.
      const id = top(Math.max(0, by));
      const y = yOf(id) as number;
      await wheel(by);
      await frames(3);
      expect(yOf(id)).toBeCloseTo(y - by, 0);
    }
  }

  // The first frame after the removal measures what it shows; virtua's scroll
  // is pending for 150 ms from there.
  it.each([
    ["up", "at once", -300, 1],
    ["down", "at once", 300, 1],
    ["up", "once it has ended", -300, 0],
    ["down", "once it has ended", 300, 0],
  ])(
    "moves by the wheel alone over unmeasured rows, wheeled %s %s",
    async (_, __, by, wait) => {
      heightFor = (n) =>
        n < 40 ? 10 * guess : n % 3 === 0 ? 3 * guess : guess;
      await removeAround();
      await (wait ? frames(wait) : settle());
      await wheelThrough(by);
    },
  );

  it("keeps the row through a second removal straight after the first", async () => {
    const held = await removeAround();
    await frames(1);
    const at = Number(held.id.slice(1));
    view.rerender(listOf(held.rows.filter((row) => row.id !== `m${at - 60}`)));
    await settle();
    expect(yOf(held.id)).toBeCloseTo(held.y, 0);
  });

  it.each([
    ["still rendered", (i: number, at: number) => i === at - 60],
    [
      "no longer rendered",
      // With one above, virtua takes all of these for rows gone from above.
      (i: number, at: number) =>
        i === at - 60 || (i >= at + 130 && i < at + 230),
    ],
  ])(
    "holds the reader's row, %s, through a removal after a wheel",
    async (which, gone) => {
      const held = await removeAround();
      await wheel(-100);
      await frames(2);
      const id = top();
      const y = yOf(id) as number;
      const at = Number(id.slice(1));
      seek.mockClear();
      view.rerender(
        listOf(held.rows.filter((row) => !gone(Number(row.id.slice(1)), at))),
      );
      await settle();
      expect(yOf(id)).toBeCloseTo(y, 0);
      if (which === "no longer rendered") expect(seek).toHaveBeenCalled();
    },
  );

  it.each([
    ["a wheel", -100, () => fireEvent.wheel(list, { deltaY: -100 })],
    [
      "a press on a row, with no scroll",
      0,
      () =>
        fireEvent.pointerDown(
          list.querySelector("[data-row-id]") as HTMLElement,
        ),
    ],
  ])("goes on as before after %s ended a scroll", async (_, by, input) => {
    const held = await removeAround();
    await move(by, input);
    await settle();
    const y = held.y - by;

    // A second delete above.
    const at = Number(held.id.slice(1));
    view.rerender(listOf(held.rows.filter((row) => row.id !== `m${at - 60}`)));
    await settle();
    expect(yOf(held.id)).toBeCloseTo(y, 0);

    // A rendered row above the view turns out taller.
    const above = [...list.querySelectorAll<HTMLElement>("[data-row-id]")]
      .filter((row) => rowTop(row) + guess <= list.scrollTop)
      .at(-1) as HTMLElement;
    const number = Number(above.dataset.rowId?.slice(1));
    const before = heightFor;
    heightFor = (n) => (n === number ? 3 * guess : before(n));
    for (const observer of unmeasured.keys()) observer.measureAgain(above);
    await settle();
    expect(yOf(held.id)).toBeCloseTo(y, 0);
  });

  /** The reader is so near the end that the row cannot go back where it was. */
  async function cutShort() {
    const held = await removeAround((i, at) => i === at - 100 || i >= at + 15);
    // virtua asked for more than there is.
    expect(Math.max(...asked)).toBeGreaterThan(list.scrollTop);
    expect(fromEnd()).toBeLessThan(1);
    return { ...held, from: yOf(held.id) as number };
  }

  it("leaves a wheel alone after a scroll the end cut short", async () => {
    const held = await cutShort();
    await wheel(-100);
    asked.length = 0;
    await settle();
    expect(asked).toEqual([]);
    expect(yOf(held.id)).toBeCloseTo(held.from + 100, 0);
  });

  it("jumps to the latest after a scroll the end cut short", async () => {
    await cutShort();
    await wheel(-200);
    await act(async () => handle.current?.scrollToBottom("auto"));
    await settle();
    expect(fromEnd()).toBeLessThan(1);
  });

  it("renders the row when row sizes are far from the estimate", async () => {
    heightFor = (n) => (n % 9 === 0 ? 900 : 8);
    const held = await removeAround();
    expect(held.leftThePage).toBe(true);
    await settle();
    expect(yOf(held.id)).toBeCloseTo(held.y, 0);
  });

  /** The row has been scrolled to and virtua has not heard of it. */
  async function beforeItIsRendered() {
    const held = await removeAround(undefined, () =>
      document.addEventListener("scroll", deaf, true),
    );
    expect(seek).toHaveBeenCalled();
    expect(yOf(held.id)).toBeUndefined();
    seek.mockClear();
    return {
      ...held,
      hear: () => document.removeEventListener("scroll", deaf, true),
    };
  }

  it("does not go after a held row that is deleted before it is rendered", async () => {
    const held = await beforeItIsRendered();
    view.rerender(listOf(held.rows.filter((row) => row.id !== held.id)));
    asked.length = 0;
    held.hear();
    await settle();
    expect(asked).toEqual([]);
    const rest = list.scrollTop;
    await frames(10);
    expect(list.scrollTop).toBe(rest);
    expect(seek).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: held.id }),
    );
  });

  it("does not carry a held row into another channel before it is rendered", async () => {
    const held = await beforeItIsRendered();
    view.rerender(listOf(channel("n", 300)));
    list = view.container.querySelector(
      "[data-message-scroller]",
    ) as HTMLElement;
    held.hear();
    await settle();
    expect(fromEnd()).toBeLessThan(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it("is not at the end after a scroll the end cut short", async () => {
    heightFor = () => 300;
    const held = await removeAround((i, at) => i === at - 100 || i >= at + 15);
    expect(held.leftThePage).toBe(true);
    // As far as the list went when the row was asked for.
    await settle();
    expect(yOf(held.id)).toBeCloseTo(held.y, 0);
    expect(fromEnd()).toBeGreaterThan(VIEW);
    view.rerender(listOf([...held.rows, { ...messages[0], id: "m1000" }]));
    await settle();
    expect(yOf(held.id)).toBeCloseTo(held.y, 0);
  });
});

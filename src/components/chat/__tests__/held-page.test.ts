// @vitest-environment jsdom

// When held rows go in, on its own: the list tests run these on the real clock.
import type { Message } from "@/lib/types";
import { act, cleanup, render } from "@testing-library/react";
import {
  createElement,
  startTransition,
  Suspense,
  useLayoutEffect,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HeldPage, useHeldPage } from "../held-page";

function held() {
  const touching = { current: false };
  const hold = { jump: { id: "b", options: { align: "start" as const } } };
  const render = vi.fn();
  const released = vi.fn();
  const page = new HeldPage(touching, hold, render);
  page.onRelease = released;
  // The commit of a render that held rows, under a jump.
  page.committed(true);
  return { page, touching, hold, render, released };
}

describe("a held page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("goes in 300 ms after the jump ends where nothing moves", () => {
    const { page, render, released } = held();
    page.jumpEnded();
    vi.advanceTimersByTime(299);
    expect(render).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(released).toHaveBeenCalledTimes(1);
    expect(page.holding).toBe(false);
    expect(page.passing).toBe(true);
  });

  it("goes in at the next rest of a list that moves", () => {
    const { page, render } = held();
    page.jumpEnded();
    page.moved();
    vi.advanceTimersByTime(1000);
    expect(render).not.toHaveBeenCalled();
    page.rest();
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("does not go in at a rest while the jump runs", () => {
    const { page, render } = held();
    page.rest();
    page.lifted();
    vi.advanceTimersByTime(1000);
    expect(render).not.toHaveBeenCalled();
  });

  it.each([
    ["a finger", "touching"],
    ["a button", "press"],
  ])("waits for %s to lift", (_, way) => {
    const { page, touching, render } = held();
    if (way === "press") page.press(true);
    else touching.current = true;
    page.jumpEnded();
    page.rest();
    // No backstop cuts a drag short.
    vi.advanceTimersByTime(60_000);
    expect(render).not.toHaveBeenCalled();
    if (way === "press") page.press(false);
    else {
      touching.current = false;
      page.lifted();
    }
    vi.advanceTimersByTime(300);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("stays out for another jump, until that one ends", () => {
    const { page, render } = held();
    page.jumpEnded();
    page.jumpStarted();
    page.rest();
    vi.advanceTimersByTime(1000);
    expect(render).not.toHaveBeenCalled();
    page.jumpEnded();
    vi.advanceTimersByTime(300);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("goes in under a jump that never ends, after 5 s, and says so", () => {
    const { page, render } = held();
    // Later commits do not put it off.
    vi.advanceTimersByTime(4000);
    page.committed(true);
    vi.advanceTimersByTime(999);
    expect(render).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(console.warn).mock.calls)).toContain("Held rows");
  });

  it("goes in where the commit that held it also ended the jump", () => {
    const { page, hold, render } = held();
    page.committed(false);
    // The end was told while nothing was held yet, and so was not heard.
    (hold as { jump: unknown }).jump = null;
    page.jumpEnded();
    page.committed(true);
    // Later commits do not put it off.
    vi.advanceTimersByTime(200);
    page.committed(true);
    vi.advanceTimersByTime(100);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a commit that holds nothing", "commit"],
    ["the list's end", "stop"],
  ])("leaves no timer after %s", (_, way) => {
    const { page, render } = held();
    page.jumpEnded();
    if (way === "commit") page.committed(false);
    else page.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(render).not.toHaveBeenCalled();
  });
});

describe("a render that is thrown away", () => {
  afterEach(cleanup);

  const rows = (...ids: string[]) => ids.map((id) => ({ id }) as Message);

  it("holds nothing for the render after it", async () => {
    const hold = {
      jump: null as { id: string; options: { align: "start" } } | null,
    };
    const nothing = { current: null };
    const touchingRef = { current: false };
    const never = new Promise<never>(() => {});
    const thrown = vi.fn();
    const shown = vi.fn<(ids: string) => void>();

    function List({
      messages,
      waits = false,
    }: {
      messages: Message[];
      waits?: boolean;
    }) {
      const page = useHeldPage({
        messages,
        replaced: false,
        hold,
        touchingRef,
        scrollerRef: nothing,
        hasRows: false,
        mountKey: 0,
      });
      useLayoutEffect(() => {
        const ids = page.shown.map((m) => m.id);
        page.page.shows(new Map(ids.map((id, i) => [id, i])), null);
        shown(ids.join());
      });
      if (waits) {
        thrown();
        throw never;
      }
      return null;
    }
    const list = (props: Parameters<typeof List>[0]) =>
      createElement(Suspense, { fallback: null }, createElement(List, props));

    const view = render(list({ messages: rows("b", "c") }));
    hold.jump = { id: "c", options: { align: "start" } };
    // A transition that suspends is rendered, and never committed.
    await act(async () => {
      startTransition(() => {
        view.rerender(list({ messages: rows("a", "b", "c"), waits: true }));
      });
    });
    expect(thrown).toHaveBeenCalled();
    expect(shown).toHaveBeenLastCalledWith("b,c");

    hold.jump = null;
    await act(async () => {
      view.rerender(list({ messages: rows("a", "b", "c") }));
    });
    expect(shown).toHaveBeenLastCalledWith("a,b,c");
  });
});

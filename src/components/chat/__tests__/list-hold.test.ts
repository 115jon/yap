// @vitest-environment jsdom

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import type { VirtualizerHandle } from "virtua";

import { HoldPlace } from "../hold-place";
import { type Aimed, ListHold, type Place } from "../list-hold";

/**
 * A list holding one row 100px below its top. Its `scrollTop` is kept as
 * browsers keep it: a write lands on the nearest whole pixel.
 */
function held() {
  let top = 1000;
  let rowTop = 1100;
  /** How far each write of the hold's own moved the list. */
  const writes: number[] = [];
  const scroller = document.createElement("div");
  const row = document.createElement("div");
  row.dataset.rowId = "a";
  scroller.appendChild(row);
  Object.defineProperties(scroller, {
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        const next = Math.round(value);
        if (next !== top) writes.push(next - top);
        top = next;
      },
    },
    scrollHeight: { value: 5000 },
    clientHeight: { value: 400 },
  });
  scroller.scrollBy = ((options: ScrollToOptions) => {
    top = Math.round(top + (options.top ?? 0));
  }) as typeof scroller.scrollBy;
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  row.getBoundingClientRect = () => ({ top: rowTop - top }) as DOMRect;

  const hold = new ListHold({ current: false }, { current: false });
  hold.attach(scroller, null);
  hold.keep({ id: "a", y: 100 }, () => undefined);

  return {
    hold,
    writes,
    y: () => row.getBoundingClientRect().top,
    /** Rows above measure `by` taller, and virtua scrolls `ask` for it. */
    async corrected(by: number, ask: number) {
      rowTop += by;
      scroller.scrollBy({ top: ask });
      await Promise.resolve();
    },
    /** The list moves with no script and no input to tell of it. */
    moved(by: number) {
      top += by;
    },
  };
}

/** A list with a jump running, noting each position `scrollTo` is given. */
function jumping(top: number, height = 5000) {
  let at = top;
  const writes: number[] = [];
  const scroller = document.createElement("div");
  Object.defineProperties(scroller, {
    scrollTop: { get: () => at },
    scrollHeight: { value: height },
    clientHeight: { value: 400 },
  });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    at = options.top ?? at;
    writes.push(at);
  }) as typeof scroller.scrollTo;

  const atEnd = { current: false };
  const hold = new ListHold(atEnd, { current: false });
  hold.attach(scroller, null);
  hold.startJump("a", {}, true);
  return {
    hold,
    writes,
    atEnd,
    scroller,
    /** The list moves with no script and no input to tell of it. */
    moved(by: number) {
      at += by;
    },
  };
}

describe("halting a jump's scroll", () => {
  it.each([
    ["up and back in the middle of the list", 1000, [999, 1000]],
    ["up and back at the end", 4600, [4599, 4600]],
    ["down and back at the top", 0, [1, 0]],
  ])("moves 1 px %s", (_, top, writes) => {
    const list = jumping(top);
    const { jump } = list.hold;

    list.hold.halt();

    expect(list.writes).toEqual(writes);
    // Neither write reads as a move of the reader's: the position is known,
    // the jump goes on, and the reader is no more at the end than before.
    expect(list.hold.look()).toBe(false);
    expect(list.hold.jump).toBe(jump);
    expect(list.atEnd.current).toBe(false);
  });

  it("writes nothing in a list too short to scroll", () => {
    const list = jumping(0, 400);

    list.hold.halt();

    expect(list.writes).toEqual([]);
  });
});

describe("holding the end", () => {
  /** A list at `top`, 4600 being as far as it goes, noting each write. */
  function atEnd(top: number) {
    let at = top;
    const writes: number[] = [];
    const scroller = document.createElement("div");
    Object.defineProperties(scroller, {
      scrollTop: {
        get: () => at,
        set: (value: number) => {
          writes.push(value);
          at = Math.min(value, 4600);
        },
      },
      scrollHeight: { value: 5000 },
      clientHeight: { value: 400 },
    });
    const hold = new ListHold({ current: true }, { current: false });
    hold.attach(scroller, null);
    return { hold, writes };
  }

  it.each([
    ["at its end", 4600],
    ["bouncing past its end", 4630],
  ])("writes nothing to a list %s", (_, top) => {
    const list = atEnd(top);

    list.hold.hold();

    expect(list.writes).toEqual([]);
  });

  it("knows where a removal has left it, with nothing to write", () => {
    let at = 4600;
    let height = 5000;
    const scroller = document.createElement("div");
    Object.defineProperties(scroller, {
      scrollTop: { get: () => at, set: () => {} },
      scrollHeight: { get: () => height },
      clientHeight: { value: 400 },
    });
    const atEnd = { current: true };
    const hold = new ListHold(atEnd, { current: false });
    hold.attach(scroller, null);

    // Rows go, and the browser clamps the list.
    at = 4500;
    height = 4900;
    hold.toEnd();
    // New ones come: the list did not move, so the reader did not.
    height = 5100;

    expect(hold.look()).toBe(false);
    expect(atEnd.current).toBe(true);
  });

  it("takes a list short of its end there", () => {
    const list = atEnd(4500);

    list.hold.hold();

    expect(list.writes).toEqual([5000]);
  });
});

describe("a jump called off before its scroll", () => {
  it("leaves the writes of a row sought since still judged", () => {
    const list = jumping(1000);
    // Rows went: the held one is not drawn, and is asked for.
    list.hold.keep({ id: "b", y: 0 }, () => () => ({ top: 900, moved: false }));
    // The target went too.
    list.hold.stopJump();
    list.hold.callOff(true, 1000);

    list.scroller.dispatchEvent(new Event("wheel"));
    list.scroller.scrollTo({ top: 900, behavior: "instant" });

    expect(list.writes).toEqual([]);
  });
});

describe("a jump's end", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function ending() {
    const list = jumping(1000);
    const ended = vi.fn();
    list.hold.onJumpEnded = ended;
    return { ...list, ended };
  }

  it("is told once when it is stopped, and not for another list", () => {
    const { hold, ended } = ending();
    hold.stopJump();
    hold.stopJump();
    expect(ended).toHaveBeenCalledTimes(1);

    hold.startJump("b", {}, true);
    hold.reset();
    vi.advanceTimersByTime(5000);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("is told when its scroll never starts and is given up", () => {
    const { hold, ended } = ending();
    hold.aimed();
    vi.advanceTimersByTime(2000);
    expect(hold.jump).toBeNull();
    expect(ended).toHaveBeenCalledTimes(1);
  });
});

describe("a jump begun at the end", () => {
  it("is remembered through the jumps that replace it, not past its end", () => {
    const list = jumping(4600);
    list.hold.stopJump();
    list.atEnd.current = true;

    list.hold.startJump("a", {}, true);
    list.hold.startJump("b", {}, true);
    expect(list.hold.jump?.fromEnd).toBe(true);

    // Ended where it stands, far from the end.
    list.moved(-3000);
    list.hold.stopJump();
    list.hold.startJump("c", {}, true);
    expect(list.hold.jump?.fromEnd).toBe(false);
  });

  it("is not taken from the flag alone, as a list opening at a message has it", () => {
    const list = jumping(0);
    list.hold.stopJump();
    list.atEnd.current = true;

    list.hold.startJump("a", {}, true);

    expect(list.hold.jump?.fromEnd).toBe(false);
  });
});

describe("a jump's scroll that never starts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A jump whose last scroll has been asked for, and what asks once more. */
  function asked(smooth = true) {
    const list = jumping(1000);
    const options = {};
    const ask = vi.fn();
    list.hold.onAskAgain = ask;
    list.hold.startJump("a", options, smooth);
    list.hold.aimed();
    return {
      ...list,
      ask,
      /** What a removal does to a running jump. */
      startOver() {
        list.hold.startJump("a", options, smooth);
      },
    };
  }

  it("is asked for once more, and only once", () => {
    const list = asked();

    vi.advanceTimersByTime(299);
    expect(list.ask).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(list.ask).toHaveBeenCalledExactlyOnceWith(list.hold.jump);

    vi.advanceTimersByTime(300);
    expect(list.ask).toHaveBeenCalledTimes(1);
    expect(list.hold.jump).toBeNull();
  });

  it("has no third ask after two removals", () => {
    const list = asked();

    vi.advanceTimersByTime(300);
    list.startOver();
    list.startOver();
    list.hold.aimed();
    vi.advanceTimersByTime(300);

    expect(list.ask).toHaveBeenCalledTimes(1);
    expect(list.hold.jump).toBeNull();
  });

  it("has its one more ask still to come after two removals", () => {
    const list = asked();

    list.startOver();
    list.startOver();
    list.hold.aimed();
    vi.advanceTimersByTime(300);

    expect(list.ask).toHaveBeenCalledTimes(1);
  });

  it("is a new jump's to use again", () => {
    const list = asked();

    vi.advanceTimersByTime(300);
    list.hold.startJump("b", {}, true);
    list.hold.aimed();
    vi.advanceTimersByTime(300);

    expect(list.ask).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "a turn of the wheel",
      (list: ReturnType<typeof asked>) => {
        list.scroller.dispatchEvent(new Event("wheel"));
      },
    ],
    [
      "a move not heard of yet",
      (list: ReturnType<typeof asked>) => {
        list.moved(-100);
      },
    ],
    [
      "its target going",
      (list: ReturnType<typeof asked>) => {
        list.hold.stopJump();
      },
    ],
    [
      "another list",
      (list: ReturnType<typeof asked>) => {
        list.hold.reset();
      },
    ],
  ])("is not asked for after %s", (_, end) => {
    const list = asked();

    end(list);
    vi.advanceTimersByTime(1000);

    expect(list.ask).not.toHaveBeenCalled();
    expect(list.hold.jump).toBeNull();
  });

  it("is not asked for where the jump is instant", () => {
    const list = asked(false);

    vi.advanceTimersByTime(1000);

    expect(list.ask).not.toHaveBeenCalled();
    expect(list.hold.jump).toBeNull();
  });

  it("is not asked for once the scroll has started", () => {
    const list = asked();

    list.scroller.scrollTo({ top: 900, behavior: "smooth" });
    vi.advanceTimersByTime(3000);

    expect(list.ask).not.toHaveBeenCalled();
    expect(list.hold.jump).toBeNull();
  });
});

describe("a held row and fractional scroll positions", () => {
  it("is put back once a correction leaves it over half a pixel off", async () => {
    const list = held();

    await list.corrected(182.75, 182.25);

    expect(list.writes).toEqual([1]);
    expect(list.y()).toBe(99.75);
    list.hold.hold();
    expect(list.writes).toEqual([1]);
  });

  it("is left where it is exactly half a pixel off", async () => {
    const list = held();

    await list.corrected(182.5, 182);

    expect(list.y()).toBe(100.5);
    expect(list.writes).toEqual([]);
  });

  it("is not pulled back after a small move that nobody is known to have made", () => {
    const list = held();

    list.moved(-0.7);
    list.hold.hold();

    expect(list.writes).toEqual([]);
    expect(list.hold.place).not.toBeNull();

    // Past a whole pixel it counts as the reader's own.
    list.moved(-0.5);
    list.hold.hold();

    expect(list.hold.place).toBeNull();
    expect(list.writes).toEqual([]);
  });
});

/**
 * A list 400px high over 5000px of rows. Writes and a shrinking list are
 * clamped as a browser does it, a turn of the wheel can wait for the next
 * frame, and a position written over that turn drops it. `virtua` writes a
 * correction as virtua does: a position at either end, else a distance.
 */
function stage(from: number) {
  let height = 5000;
  const end = () => height - 400;
  const clamp = (top: number) => Math.max(0, Math.min(end(), top));
  let at = from;
  let waiting = 0;
  /** Where virtua believes the list is. */
  let heard = from;

  const scroller = document.createElement("div");
  Object.defineProperties(scroller, {
    scrollTop: {
      get: () => at,
      set: (value: number) => {
        at = clamp(value);
      },
    },
    scrollHeight: { get: () => height },
    clientHeight: { value: 400 },
  });
  scroller.scrollBy = ((options: ScrollToOptions) => {
    at = clamp(at + (options.top ?? 0));
  }) as typeof scroller.scrollBy;
  scroller.scrollTo = ((options: ScrollToOptions) => {
    // A smooth scroll has not moved yet.
    if (options.behavior === "smooth") return;
    at = clamp(options.top ?? at);
    waiting = 0;
  }) as typeof scroller.scrollTo;

  const touching = { current: false };
  const hold = new ListHold({ current: false }, touching);
  hold.offset = () => heard;
  hold.attach(scroller, null);

  const hear = () => {
    heard = at;
    scroller.dispatchEvent(new Event("scroll"));
  };
  return {
    hold,
    touching,
    scroller,
    at: () => at,
    virtua(jump: number) {
      const to = heard + jump;
      if (to <= 0 || to >= end() || heard >= end())
        scroller.scrollTo({ top: to, behavior: "instant" });
      else scroller.scrollBy({ top: jump, behavior: "instant" });
    },
    /** A turn of the wheel: in `scrollTop` already, or still to be drawn. */
    wheel(by: number, drawn = true) {
      scroller.dispatchEvent(new Event("wheel"));
      if (drawn) at = clamp(at + by);
      else waiting = by;
    },
    frame() {
      at = clamp(at + waiting);
      waiting = 0;
      hear();
    },
    /** Rows above measure `by` taller. */
    resize(by: number) {
      height += by;
      at = clamp(at);
    },
  };
}

describe("virtua's correction while the reader acts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // The list ends at 4600px; 316px grows, or 100px goes, above the reader.
  it.each([
    ["at the end, a turn in scrollTop", 4600, -100, true, 316, 4816],
    ["at the end, a turn still to be drawn", 4600, -100, false, 316, 4816],
    ["at the top, a turn in scrollTop", 50, 100, true, -100, 50],
    ["at the top, a turn still to be drawn", 50, 100, false, -100, 100],
  ])("keeps the turn %s", (_, from, turn, drawn, jump, expected) => {
    const list = stage(from);

    list.wheel(turn, drawn);
    list.resize(jump);
    list.virtua(jump);
    list.frame();

    expect(list.at()).toBe(expected);
  });

  it("keeps the move of a finger", () => {
    const list = stage(4600);
    list.touching.current = true;
    list.scroller.scrollTop = 4500;
    list.resize(316);

    list.virtua(316);

    expect(list.at()).toBe(4816);
  });

  it("leaves a position written during a jump", () => {
    const list = stage(1000);
    list.touching.current = true;
    list.hold.startJump("a", {}, false);
    // Heard of only with the next scroll event.
    list.scroller.scrollBy({ top: 100 });

    list.scroller.scrollTo({ top: 1500, behavior: "instant" });

    expect(list.at()).toBe(1500);
  });

  it("leaves the write toward a held row's target", () => {
    const list = stage(1000);
    list.wheel(0);
    list.hold.keep({ id: "gone", y: 0 }, () => () => ({
      top: 1500,
      moved: false,
    }));
    list.scroller.scrollBy({ top: 100 });

    list.scroller.scrollTo({ top: 1500, behavior: "instant" });

    expect(list.at()).toBe(1500);
  });

  it.each([
    [
      "a write of where the list is",
      (list: ReturnType<typeof stage>) => {
        list.scroller.scrollTo({ top: 900, behavior: "instant" });
      },
    ],
    [
      "the nudge of a halt",
      (list: ReturnType<typeof stage>) => {
        list.hold.halt();
      },
    ],
    [
      "a smooth scroll",
      (list: ReturnType<typeof stage>) => {
        list.scroller.scrollTo({ top: 2000, behavior: "smooth" });
      },
    ],
  ])("does not move the reader for %s", (_, write) => {
    const list = stage(1000);
    list.wheel(-100);

    write(list);

    expect(list.at()).toBe(900);
  });

  it("still refuses what it refused before", () => {
    const list = stage(1000);
    list.hold.callOff(false, 900);
    list.wheel(-150);

    list.scroller.scrollTo({ top: 900, behavior: "instant" });

    expect(list.at()).toBe(850);
  });

  it("leaves a position written under a reader who is not acting", () => {
    const list = stage(4600);
    list.scroller.scrollTop = 4500;
    list.resize(316);

    list.virtua(316);

    expect(list.at()).toBe(4916);
  });

  it("does not move a reader twice where the list shrank past them", () => {
    const list = stage(4550);
    list.wheel(0);
    list.resize(-100);

    list.virtua(-100);

    expect(list.at()).toBe(4450);
  });
});

/**
 * A list 400px high whose rows can go. `smooth` holds the targets of the
 * smooth scrolls that reached it, and rows measure when `measure` is called.
 */
function open(from: number) {
  let height = 5000;
  let at = from;
  const clamp = (top: number) => Math.max(0, Math.min(height - 400, top));
  const smooth: number[] = [];
  const scroller = document.createElement("div");
  const content = document.createElement("div");
  scroller.appendChild(content);
  Object.defineProperties(scroller, {
    scrollTop: {
      get: () => at,
      set: (value: number) => {
        at = clamp(value);
      },
    },
    scrollHeight: { get: () => height },
    clientHeight: { value: 400 },
  });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    if (options.behavior === "smooth") smooth.push(options.top ?? at);
    else at = clamp(options.top ?? at);
  }) as typeof scroller.scrollTo;

  const atEnd = { current: false };
  const hold = new ListHold(atEnd, { current: false });
  const stopped = vi.fn();
  hold.onJumpStopped = stopped;
  hold.attach(scroller, content);

  return {
    hold,
    scroller,
    smooth,
    atEnd,
    stopped,
    at: () => at,
    /** The list moves with no script and no input to tell of it. */
    moved(to: number) {
      at = clamp(to);
    },
    /** Rows go from above or below: the browser clamps the list. */
    shrink(by: number) {
      height -= by;
      at = clamp(at);
    },
    /** virtua writes a measured size. */
    async measure() {
      content.style.height = `${height}px`;
      content.style.width = `${Math.random()}px`;
      await vi.advanceTimersByTimeAsync(0);
    },
    write(top: number, behavior: ScrollBehavior) {
      scroller.scrollTo({ top, behavior });
    },
  };
}

describe("content that shrinks to the end", () => {
  it("does not take a reader from a held row", () => {
    const list = open(4000);
    list.hold.keep({ id: "a", y: 0 }, () => undefined);
    list.shrink(800);

    list.hold.scrolled();

    expect(list.atEnd.current).toBe(false);
  });

  it("does not take a running jump to the end", () => {
    const list = open(4000);
    list.hold.startJump("a", {}, true);
    list.shrink(800);

    list.hold.scrolled();

    expect(list.atEnd.current).toBe(false);
  });

  it("is not what a move down to the end is taken for", () => {
    const list = open(4000);
    list.hold.startJump("a", {}, true);
    list.moved(4600);

    list.hold.look();

    expect(list.stopped).toHaveBeenCalledTimes(1);
    expect(list.atEnd.current).toBe(true);
  });

  it("is not what a move up short of the end is taken for", () => {
    const list = open(4600);
    list.hold.startJump("a", {}, true);
    list.moved(4595);

    list.hold.look();

    expect(list.stopped).toHaveBeenCalledTimes(1);
  });
});

describe("the wait after a jump is called off", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("goes on for as long as rows are measured", async () => {
    const list = open(1000);
    list.hold.callOff(true, 1000);
    await vi.advanceTimersByTimeAsync(200);
    await list.measure();
    await vi.advanceTimersByTimeAsync(200);

    list.write(2000, "smooth");

    expect(list.smooth).toEqual([]);
  });

  it("goes on while the list is resized", async () => {
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const list = open(1000);
    list.hold.callOff(true, 1000);
    await vi.advanceTimersByTimeAsync(200);
    resized();
    await vi.advanceTimersByTimeAsync(200);

    list.write(2000, "smooth");

    expect(list.smooth).toEqual([]);
  });

  it("is over when nothing has been measured", async () => {
    const list = open(1000);
    list.hold.callOff(true, 1000);
    await vi.advanceTimersByTimeAsync(400);

    list.write(2000, "smooth");

    expect(list.smooth).toEqual([2000]);
  });

  it("lets an instant write pass", () => {
    const list = open(1000);
    list.hold.callOff(true, 1000);

    list.write(2000, "instant");

    expect(list.at()).toBe(2000);
  });

  it("is not carried to another list", () => {
    const list = open(1000);
    list.hold.callOff(true, 1000);
    list.hold.reset();

    list.write(2000, "smooth");

    expect(list.smooth).toEqual([2000]);
  });

  it("keeps a late retry from a list the app has since moved", () => {
    const list = open(900);
    list.hold.callOff(false, 900);
    list.hold.moveTo(1200);

    list.write(900, "instant");

    expect(list.at()).toBe(1200);
  });
});

describe("the last newer page", () => {
  it("does not carry on a reader who had left the end", () => {
    const list = open(4600);
    list.hold.setFollow(false);

    list.hold.setFollow(true);

    expect(list.atEnd.current).toBe(false);
  });
});

/**
 * A list 400px high over 5000px of rows with a glide under way, as the browsers
 * were measured: a smooth scroll moves 100px a frame, a position written ends
 * it, and a turn of the wheel still to be drawn outlasts that write. A wheel
 * that counts in lines is Firefox's mouse: the browser ends the glide itself,
 * and a position written then drops the turn.
 */
function gliding(
  from: number,
  to: number,
  { jump = true, grid = 0, under = 2 } = {},
) {
  const snap = (top: number) => (grid ? Math.round(top / grid) * grid : top);
  const clamp = (top: number) => snap(Math.max(0, Math.min(height - 400, top)));
  let height = 5000;
  let at = from;
  let heard = from;
  let target: number | null = null;
  let waiting = 0;
  let lines = false;
  let instant = 0;

  const scroller = document.createElement("div");
  const row = document.createElement("div");
  scroller.appendChild(row);
  Object.defineProperties(scroller, {
    scrollTop: {
      get: () => at,
      set: (value: number) => {
        at = clamp(value);
        target = null;
      },
    },
    scrollHeight: { get: () => height },
    clientHeight: { value: 400 },
    clientWidth: { value: 600 },
  });
  scroller.scrollBy = ((options: ScrollToOptions) => {
    at = clamp(at + (options.top ?? 0));
  }) as typeof scroller.scrollBy;
  scroller.scrollTo = ((options: ScrollToOptions) => {
    if (options.behavior === "smooth") {
      target = options.top ?? null;
      return;
    }
    instant++;
    target = null;
    if (lines) waiting = 0;
    at = clamp(options.top ?? at);
  }) as typeof scroller.scrollTo;

  const atEnd = { current: false };
  const touching = { current: false };
  const hold = new ListHold(atEnd, touching);
  const stopped = vi.fn();
  hold.onJumpStopped = stopped;
  hold.offset = () => heard;
  const detach = hold.attach(scroller, null);

  const frames = (count: number, { heardOf = true } = {}) => {
    for (let i = 0; i < count; i++) {
      const before = at;
      at = clamp(at + waiting);
      waiting = 0;
      if (target !== null) {
        at = snap(at + Math.max(-100, Math.min(100, target - at)));
        if (Math.abs(at - target) < 1) target = null;
      }
      if (at !== before && heardOf) {
        heard = at;
        scroller.dispatchEvent(new Event("scroll"));
        hold.scrolled();
      }
    }
  };

  if (jump) hold.startJump("a", {}, true);
  scroller.scrollTo({ top: to, behavior: "smooth" });
  if (jump) hold.aimed();
  frames(under);

  return {
    hold,
    scroller,
    row,
    atEnd,
    touching,
    stopped,
    frames,
    detach,
    at: () => at,
    /** Positions written so far. */
    instant: () => instant,
    /** A turn of the wheel: in `scrollTop` already, or still to be drawn. */
    wheel(
      deltaY: number,
      { drawn = false, inLines = false, inPages = false } = {},
    ) {
      const event = new WheelEvent("wheel", {
        deltaY,
        deltaMode: inPages ? WheelEvent.DOM_DELTA_PAGE : 0,
      });
      if (inLines) countInLines(event, deltaY);
      if (inLines || inPages) {
        lines = true;
        target = null;
      }
      if (drawn) at = clamp(at + deltaY);
      else waiting = deltaY;
      scroller.dispatchEvent(event);
    },
    /** Rows above measure `by` taller and virtua writes it, as at either end. */
    virtua(by: number) {
      height += by;
      scroller.scrollTo({ top: heard + by, behavior: "instant" });
    },
  };
}

const LINES = { inLines: true };
const PAGES = { inPages: true };

/**
 * Firefox gives a mouse wheel's deltas in lines only to a listener that reads
 * `deltaMode` before any of them: after that the same event says pixels.
 */
function countInLines(event: WheelEvent, deltaY: number) {
  let delta = false;
  const read = (value: number) => () => {
    delta = true;
    return value;
  };
  Object.defineProperties(event, {
    deltaX: { get: read(0) },
    deltaY: { get: read(deltaY) },
    deltaZ: { get: read(0) },
    deltaMode: {
      get: () =>
        delta ? WheelEvent.DOM_DELTA_PIXEL : WheelEvent.DOM_DELTA_LINE,
    },
  });
}

/** A press `offsetX` from the left of the target's content, which jsdom omits. */
function press(target: Element, offsetX: number) {
  const event = new Event("pointerdown", { bubbles: true });
  Object.defineProperty(event, "offsetX", { value: offsetX });
  target.dispatchEvent(event);
}

describe("the reader's input into a glide", () => {
  let list: ReturnType<typeof gliding>;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    list.detach();
    vi.useRealTimers();
  });

  it.each([
    [
      "a wheel",
      () => {
        list.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
      },
    ],
    [
      "a scrolling key",
      () => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }),
        );
      },
    ],
    [
      "a finger",
      () => {
        list.scroller.dispatchEvent(new Event("touchstart"));
      },
    ],
    ["the scrollbar", () => press(list.scroller, 600)],
    ["a scrollbar on the left", () => press(list.scroller, -8)],
  ])("ends the glide at %s", (_, input) => {
    list = gliding(3000, 100);

    input();
    list.frames(5);

    expect(list.at()).toBe(2800);
  });

  it.each([
    ["with the glide", -40, false, 2760],
    ["against the glide", 40, false, 2840],
    ["against the glide, in scrollTop already", 40, true, 2840],
  ])("keeps a turn %s", (_, turn, drawn, expected) => {
    list = gliding(3000, 100);

    list.wheel(turn, { drawn });
    list.frames(5);

    expect(list.at()).toBe(expected);
  });

  it("halts once, however long the wheel turns", () => {
    list = gliding(3000, 100);

    for (let i = 0; i < 3; i++) {
      list.wheel(-40);
      list.frames(1);
    }

    // There and back.
    expect(list.instant()).toBe(2);
    expect(list.at()).toBe(2680);
  });

  it.each<[string, () => void, number]>([
    ["a wheel up", () => list.wheel(-100), 3100],
    ["a wheel down", () => list.wheel(100), 3300],
    ["a wheel up counted in lines", () => list.wheel(-100, LINES), 3100],
    ["a wheel up counted in pages", () => list.wheel(-100, PAGES), 3100],
    [
      "a finger",
      () => list.scroller.dispatchEvent(new Event("touchstart")),
      3200,
    ],
    ["the scrollbar", () => press(list.scroller, 600), 3200],
  ])("ends a glide to the newest message at %s", (_, input, expected) => {
    list = gliding(3000, 4600, { jump: false });
    // The jump to the newest message says so before it gets there.
    list.atEnd.current = true;

    input();
    list.frames(5);
    expect(list.at()).toBe(expected);

    // Nor does the list go there once it is quiet.
    vi.advanceTimersByTime(2000);
    expect(list.at()).toBe(expected);
    expect(list.atEnd.current).toBe(false);
  });

  it("takes nothing of the glide for the reader's as it halts it", () => {
    list = gliding(3000, 100);
    // A frame the list has not heard of yet.
    list.frames(1, { heardOf: false });
    const look = vi.spyOn(list.hold, "look");

    list.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));

    expect(look).toHaveBeenCalled();
    expect(look).not.toHaveReturnedWith(true);
  });

  it("ends an earlier jump's glide under a jump not started", () => {
    list = gliding(3000, 100);
    list.hold.startJump("b", {}, true);

    list.wheel(-100);
    list.frames(5);

    expect(list.at()).toBe(2700);
  });

  it.each([false, true])(
    "writes nothing under a wheel counted in lines (turn drawn: %s)",
    (drawn) => {
      list = gliding(3000, 100);

      list.wheel(-100, { drawn, inLines: true });
      list.frames(5);

      expect(list.instant()).toBe(0);
      expect(list.at()).toBe(2700);
      expect(list.stopped).toHaveBeenCalledTimes(1);
    },
  );

  it("writes nothing where nothing glides", () => {
    list = gliding(3000, 2800);
    // Arrived, and quiet long enough for the glide to be over.
    vi.advanceTimersByTime(2000);

    list.wheel(-100);
    list.frames(2);

    expect(list.instant()).toBe(0);
  });

  it("writes nothing under a wheel counted in pages", () => {
    list = gliding(3000, 100);

    list.wheel(-100, { inPages: true });
    list.frames(5);

    expect(list.instant()).toBe(0);
    expect(list.at()).toBe(2700);
    expect(list.stopped).toHaveBeenCalledTimes(1);
  });

  it.each<[string, WheelEventInit]>([
    ["a turn sideways", { deltaX: 100 }],
    ["a zoom", { deltaY: -100, ctrlKey: true }],
  ])("takes %s for no input", (_, init) => {
    list = gliding(3000, 100);

    list.scroller.dispatchEvent(new WheelEvent("wheel", init));

    // Nothing written, and the jump goes on.
    expect(list.instant()).toBe(0);
    expect(list.stopped).not.toHaveBeenCalled();
    // The glide is still known: a turn later in it halts it.
    list.frames(1);
    list.wheel(-40);
    list.frames(5);
    expect(list.instant()).toBe(2);
    expect(list.at()).toBe(2660);
  });

  it("calls the halted jump off once, away from the end", () => {
    list = gliding(3000, 100);

    list.wheel(-100);
    list.frames(5);

    expect(list.stopped).toHaveBeenCalledTimes(1);
    expect(list.atEnd.current).toBe(false);
  });

  it.each<[string, () => void]>([
    // What is left of a row's own content says nothing of the scrollbar.
    ["a row", () => press(list.row, 700)],
    // A list that is scrolling gives its rows no presses.
    ["a row that takes none", () => press(list.scroller, 599)],
    ["the left edge of one", () => press(list.scroller, 0)],
  ])("leaves the glide at a press on %s", (_, input) => {
    list = gliding(3000, 100);

    input();
    list.frames(5);

    expect(list.at()).toBe(2300);
    expect(list.instant()).toBe(0);
    expect(list.stopped).not.toHaveBeenCalled();
  });

  // An overlay scrollbar lies inside the content, so at rest a press there may
  // be on it: the drag that follows is not to be pulled back.
  it("takes that press for input where nothing glides", () => {
    list = gliding(4600, 4600, { jump: false });
    vi.advanceTimersByTime(2000);
    list.atEnd.current = true;

    press(list.scroller, 300);
    list.scroller.scrollTop = 4592;
    list.hold.scrolled();
    // Rows are measured while the reader is still at it.
    list.hold.hold();

    expect(list.at()).toBe(4592);
  });

  it("keeps the turn through virtua's correction at the end", () => {
    // At the end, the glide up not drawn yet.
    list = gliding(4600, 100, { under: 0 });

    list.wheel(-100, { drawn: true });
    list.virtua(316);
    list.frames(5);

    expect(list.at()).toBe(4816);
  });

  it("does not move the reader by halting on a scaled display", () => {
    // 175%: a position lands on a multiple of 4/7 px, so the 1 px of a halt
    // comes back as more.
    list = gliding(2800, 100, { jump: false, grid: 4 / 7 });
    list.touching.current = true;
    // A frame the list has not heard of yet.
    list.frames(1, { heardOf: false });
    const before = list.at();

    list.scroller.dispatchEvent(new Event("touchstart"));
    list.frames(5);

    expect(Math.abs(list.at() - before)).toBeLessThan(1);
  });
});

/**
 * A list arrived at the end of what is loaded, its saved row 100px down.
 * `newer` false: more messages are not loaded yet.
 */
function arrived({ newer, saved }: { newer: boolean; saved: boolean }) {
  let top = 1000;
  let rowTop = 1100;
  let height = 1400;
  const scroller = document.createElement("div");
  const row = document.createElement("div");
  row.dataset.rowId = "a";
  scroller.appendChild(row);
  Object.defineProperties(scroller, {
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.round(Math.max(0, Math.min(value, height - 400)));
      },
    },
    scrollHeight: { get: () => height },
    clientHeight: { value: 400 },
  });
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  row.getBoundingClientRect = () => ({ top: rowTop - top }) as DOMRect;

  const hold = new ListHold({ current: false }, { current: false });
  hold.follow = !newer;
  hold.attach(scroller, null);
  hold.startJump("a", {}, false, saved);
  hold.aimed();

  return {
    hold,
    scroller,
    row,
    y: () => row.getBoundingClientRect().top,
    top: () => top,
    /** What loads late above the row, and virtua leaving it, it being in view. */
    grow(by: number) {
      rowTop += by;
      height += by;
      hold.hold();
    },
    /** A newer page arrives below, and after it word that it was the last. */
    newerArrive() {
      height += 500;
      hold.hold();
      hold.setFollow(true);
      hold.hold();
    },
    settle: () => vi.advanceTimersByTime(150),
  };
}

describe("a saved place at the end of what is loaded", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is kept when rows above it load late", () => {
    const list = arrived({ newer: true, saved: true });
    list.settle();
    list.hold.hold();

    list.grow(80);

    expect(list.y()).toBe(100);
    expect(list.hold.keepingSaved).toBe(true);
  });

  it("is kept where it stands once settled", () => {
    const list = arrived({ newer: true, saved: true });

    list.grow(80);
    list.settle();
    list.grow(40);

    expect(list.y()).toBe(180);
  });

  it("stays when newer messages arrive below", () => {
    const list = arrived({ newer: true, saved: true });
    list.settle();

    list.newerArrive();

    expect(list.top()).toBe(1000);
    expect(list.y()).toBe(100);
  });

  it("is let go when there turns out to be nothing newer", () => {
    const list = arrived({ newer: true, saved: true });
    list.settle();

    list.hold.setFollow(true);

    expect(list.hold.keepingSaved).toBe(false);
    // What is sent next is followed.
    list.newerArrive();
    expect(list.top()).toBe(1500);
  });

  it("is not kept at the true end, which stays pinned", () => {
    const list = arrived({ newer: false, saved: true });
    list.settle();

    list.newerArrive();

    expect(list.hold.keepingSaved).toBe(false);
    expect(list.top()).toBe(1500);
  });

  it.each([
    ["a wheel step", (s: HTMLElement) => s.dispatchEvent(new Event("wheel"))],
    ["a touch", (s: HTMLElement) => s.dispatchEvent(new Event("touchstart"))],
    [
      "a key",
      () =>
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }),
        ),
    ],
    [
      "a press on a row",
      (s: HTMLElement) =>
        s.firstElementChild?.dispatchEvent(
          new Event("pointerdown", { bubbles: true }),
        ),
    ],
  ])("is let go at %s", (_, act) => {
    const list = arrived({ newer: true, saved: true });
    list.settle();

    // A key sent to nothing in particular is the list's.
    document.body.appendChild(list.scroller);
    act(list.scroller);
    list.settle();
    list.grow(80);
    list.scroller.remove();

    expect(list.hold.keepingSaved).toBe(false);
    expect(list.y()).toBe(180);
  });

  it("is not kept for a jump to a message", () => {
    const list = arrived({ newer: true, saved: false });
    list.settle();

    list.grow(80);

    expect(list.y()).toBe(180);
  });
});

/**
 * A list 400px high, jumped toward its row "a": 100px high, `rowAt` down the
 * rows. virtua is stood in for by `onAskAgain`, a scroll to where the row is
 * then. A smooth one moves nothing until `glide`.
 */
function aiming({
  align = "center" as Aimed["align"],
  smooth = true,
  follow = true,
  rowAt = 2000,
} = {}) {
  let at = 0;
  let view = 400;
  let row = rowAt;
  let height = 5000;
  let tall = 100;
  let to = 0;
  /** Each position the hold itself wrote. */
  const writes: number[] = [];
  const scroller = document.createElement("div");
  const content = scroller.appendChild(document.createElement("div"));
  const target = content.appendChild(document.createElement("div"));
  target.dataset.rowId = "a";
  document.body.appendChild(scroller);
  const within = (top: number) => Math.max(0, Math.min(top, height - view));
  Object.defineProperties(scroller, {
    scrollTop: {
      get: () => at,
      set: (top: number) => {
        writes.push(top);
        at = within(top);
      },
    },
    scrollHeight: { get: () => height },
    clientHeight: { get: () => view },
    clientWidth: { get: () => 300 },
  });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    to = options.top ?? at;
    if (options.behavior !== "smooth") at = within(to);
  }) as typeof scroller.scrollTo;
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  target.getBoundingClientRect = () =>
    ({ top: row - at, height: tall }) as DOMRect;

  const atEnd = { current: false };
  const hold = new ListHold<object>(atEnd, { current: false });
  hold.setFollow(follow);
  hold.aimOf = () => ({ align, offset: 0 });
  const ask = vi.fn(() => {
    const room = { start: 0, center: 0.5, end: 1 }[align] * (view - 100);
    scroller.scrollTo({
      top: within(row - room),
      behavior: smooth ? "smooth" : "instant",
    });
  });
  hold.onAskAgain = ask;
  const detach = hold.attach(scroller, content);
  onTestFinished(() => {
    detach();
    scroller.remove();
  });

  const list = {
    hold,
    atEnd,
    scroller,
    writes,
    ask,
    at: () => at,
    /** How far below the top of the list the row is seen. */
    y: () => row - at,
    jump() {
      hold.startJump("a", {}, smooth);
      ask();
      ask.mockClear();
      hold.aimed();
    },
    /** A smooth scroll has moved all it will. */
    glide(part = 1) {
      at = within(at + (to - at) * part);
      hold.scrolled();
    },
    /** The browser says so, and the next frame comes. */
    ended() {
      scroller.dispatchEvent(new Event("scrollend"));
      vi.advanceTimersByTime(20);
    },
    /** A smooth jump, all the way to where it was first asked for. */
    arrive() {
      list.jump();
      list.glide();
      list.ended();
    },
    /** The row moves `by` down, as a picture above it loads. */
    async grow(by: number) {
      row += by;
      height += by;
      content.style.height = `${height}px`;
      await Promise.resolve();
    },
    /** The target itself grows, as its own picture loads. */
    async swell(by: number) {
      tall += by;
      height += by;
      content.style.height = `${height}px`;
      await Promise.resolve();
    },
    /** The target is rendered, or not. */
    async render(there: boolean) {
      if (there) {
        content.appendChild(target);
        // virtua positions the newly rendered row even if total height is unchanged.
        target.style.top = `${row}px`;
      } else target.remove();
      content.style.height = `${height}px`;
      await Promise.resolve();
    },
    /** Rows arrive below the row. */
    async append(by: number) {
      height += by;
      content.style.height = `${height}px`;
      await Promise.resolve();
    },
    /** The list is made shorter, as under a growing composer. */
    async shorten(by: number) {
      view -= by;
      content.style.height = `${height}px`;
      await Promise.resolve();
    },
  };
  return list;
}

describe("a row that is not rendered", () => {
  it("is asked of the virtualizer by the list's HoldPlace", () => {
    const hold = new ListHold<object>({ current: false }, { current: false });
    const scrollToIndex = vi.fn();
    const virtualizer = { scrollToIndex, getItemOffset: () => 1900 };
    render(
      createElement(HoldPlace<object>, {
        rows: new Map([["a", 3]]),
        list: "l",
        scrollerRef: { current: null },
        virtualizerRef: {
          current: virtualizer as unknown as VirtualizerHandle,
        },
        startMargin: 100,
        hold,
        readyRef: { current: true },
        heldRef: { current: false },
        onReaim: vi.fn(),
      }),
    );
    onTestFinished(cleanup);

    const aim = hold.seekRow("a");

    expect(scrollToIndex).toHaveBeenCalledExactlyOnceWith(3, {
      align: "start",
      offset: -0,
    });
    expect(aim?.()).toEqual({ top: 2000, moved: false });
  });
});

describe("a jump's target and what loads above it", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is put where an instant jump asked for it, once that is at rest", async () => {
    const list = aiming({ smooth: false });
    list.jump();

    await list.grow(300);
    vi.advanceTimersByTime(1000);

    expect(list.y()).toBe(150);
    expect(list.writes).toHaveLength(1);
  });

  it("stays there while a row above it grows", async () => {
    const list = aiming();
    list.arrive();

    await list.grow(300);

    expect(list.y()).toBe(150);
  });

  it("is let go 3 s after it arrived, however often it was put back", async () => {
    const list = aiming();
    list.arrive();

    vi.advanceTimersByTime(2000);
    await list.grow(300);
    expect(list.y()).toBe(150);
    vi.advanceTimersByTime(1100);
    await list.grow(300);

    expect(list.y()).toBe(450);
  });

  it.each([
    ["a wheel", () => new WheelEvent("wheel", { deltaY: 10 })],
    ["a finger", () => new Event("touchstart")],
    ["the scrollbar", () => new Event("pointerdown")],
    [
      "a key",
      () => new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }),
    ],
  ])("is let go at %s", async (_, input) => {
    const list = aiming();
    list.arrive();

    const event = input();
    (event.type === "keydown" ? document.body : list.scroller).dispatchEvent(
      event,
    );
    await list.grow(300);
    vi.advanceTimersByTime(1000);

    expect(list.writes).toEqual([]);
    expect(list.y()).toBe(450);
  });

  it("does not keep the row on top from being reported", () => {
    const list = aiming();

    list.arrive();

    expect(list.hold.place).not.toBeNull();
    expect(list.hold.keepingSaved).toBe(false);
  });

  it.each([
    ["start", 0],
    ["center", 150],
    ["end", 300],
  ] as const)("asked for at %s is held at that edge", async (align, y) => {
    const list = aiming({ align });
    list.arrive();

    await list.grow(300);

    expect(list.y()).toBe(y);
  });

  it("keeps its top where it was put when it grows itself", async () => {
    const list = aiming();
    list.arrive();

    await list.swell(316);

    expect(list.y()).toBe(150);
    expect(list.writes).toEqual([]);
  });

  it("near the end of what is loaded stays when rows below arrive", async () => {
    const list = aiming({ rowAt: 4900, follow: false });
    list.arrive();
    // As far as the list goes: nothing to ask or to write.
    expect(list.ask).not.toHaveBeenCalled();

    await list.append(1000);

    expect(list.y()).toBe(300);
    expect(list.writes).toEqual([]);
  });

  it("is not written, nor asked for again, while the glide runs", async () => {
    const list = aiming();
    list.jump();
    list.glide(0.5);

    await list.grow(300);

    expect(list.writes).toEqual([]);
    expect(list.ask).not.toHaveBeenCalled();
  });

  it("at the end of all messages leaves the reader following them", async () => {
    const list = aiming({ rowAt: 4900 });
    list.arrive();

    await list.append(200);

    expect(list.atEnd.current).toBe(true);
    expect(list.at()).toBe(4800);
  });

  it("at the end of what was loaded is followed past, with nothing more to load", async () => {
    const list = aiming({ rowAt: 4900, follow: false });
    list.arrive();

    list.hold.setFollow(true);
    await list.append(200);

    expect(list.at()).toBe(4800);
  });

  /** A smooth jump begun at the end, neither ask for which moves the list. */
  function dropped(rowAt?: number) {
    const list = aiming({ rowAt });
    list.scroller.scrollTo({ top: 4600, behavior: "instant" });
    list.atEnd.current = true;
    const ask = vi.fn();
    list.hold.onAskAgain = ask;
    list.hold.startJump("a", {}, true);
    list.hold.aimed();
    vi.advanceTimersByTime(300);
    expect(ask).toHaveBeenCalledTimes(1);
    return list;
  }

  it("is put in place where the scroll never started, and held there", async () => {
    const list = dropped();
    expect(list.at()).toBe(4600);
    vi.advanceTimersByTime(300);
    expect(list.y()).toBe(150);
    expect(list.atEnd.current).toBe(false);

    await list.grow(300);
    expect(list.y()).toBe(150);
    await list.append(200);
    expect(list.y()).toBe(150);
  });

  it("is sought where the scroll never started and it is not rendered", async () => {
    const list = dropped();
    await list.render(false);
    const seek = vi.fn(() => undefined);
    list.hold.seekRow = seek;
    vi.advanceTimersByTime(300);
    expect(seek).toHaveBeenCalledExactlyOnceWith("a");

    await list.render(true);
    expect(list.y()).toBe(150);
    await list.grow(300);
    expect(list.y()).toBe(150);
  });

  it("at the end, where the scroll never started, leaves the reader following", async () => {
    const list = dropped(4900);
    vi.advanceTimersByTime(300);
    expect(list.atEnd.current).toBe(true);

    await list.append(200);
    expect(list.at()).toBe(4800);
  });

  it("moved away by what loads after an instant jump to the end, leaves the reader there", async () => {
    const list = aiming({ smooth: false, rowAt: 4900 });
    list.jump();
    expect(list.at()).toBe(4600);
    // A row above gets smaller and one below taller, before the jump is over.
    await list.grow(-300);
    await list.append(300);
    vi.advanceTimersByTime(1000);

    expect(list.hold.jump).toBeNull();
    expect(list.atEnd.current).toBe(true);
    expect(list.at()).toBe(4600);
  });

  it("is not put in place after the reader's input", () => {
    const list = dropped();
    list.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 }));
    vi.advanceTimersByTime(1000);
    expect(list.at()).toBe(4600);
    expect(list.writes).toEqual([]);
  });

  it("a few pixels short of the end, where the scroll never started, leaves the reader following", async () => {
    const list = dropped(4900);
    await list.append(10);
    vi.advanceTimersByTime(300);
    expect(list.atEnd.current).toBe(true);

    await list.append(200);
    expect(list.at()).toBe(4810);
  });

  it("is not put in place where the reader has moved, with no input to tell of it", () => {
    const list = dropped();
    list.scroller.scrollTop = 4500;
    vi.advanceTimersByTime(1000);
    expect(list.at()).toBe(4500);
    expect(list.hold.place).toBeNull();
  });

  it("once in place, lets the next jump's scroll start at once", () => {
    const list = dropped();
    vi.advanceTimersByTime(300);
    list.hold.startJump("a", {}, true);
    list.scroller.scrollTo({ top: 100, behavior: "smooth" });
    expect(list.hold.jump?.glided).toBe(true);
  });

  it("once in place, lets a glide to the newest message start at once", () => {
    const list = dropped();
    vi.advanceTimersByTime(300);
    // As the list does before each scroll to the end.
    list.hold.forget();
    list.scroller.scrollTo({ top: 4600, behavior: "smooth" });
    expect(list.hold.place).toBeNull();
  });

  it("is not glided to by a scroll that starts only once it is in place", () => {
    const list = dropped();
    vi.advanceTimersByTime(300);
    const place = list.hold.place;
    expect(place?.jumped).toBe(true);

    list.scroller.scrollTo({ top: 1850, behavior: "smooth" });
    expect(list.hold.place).toBe(place);

    // Only that one: virtua has given it up by then.
    vi.advanceTimersByTime(300);
    list.scroller.scrollTo({ top: 1850, behavior: "smooth" });
    expect(list.hold.place).toBeNull();
  });

  it("is glided on to, in the first frame after a glide that ends short, once", async () => {
    const list = aiming();
    list.jump();
    await list.grow(300);
    list.glide();

    list.ended();
    expect(list.ask).toHaveBeenCalledTimes(1);

    await list.grow(100);
    list.glide();
    list.ended();

    expect(list.ask).toHaveBeenCalledTimes(1);
    expect(list.hold.jump).toBeNull();
    expect(list.y()).toBe(150);
  });

  it("is not glided on to after the reader's input", async () => {
    const list = aiming();
    list.jump();
    await list.grow(300);
    list.glide();

    list.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    list.ended();
    vi.advanceTimersByTime(1000);

    expect(list.ask).not.toHaveBeenCalled();
  });

  it("gives up a going on that has not started at the reader's input", async () => {
    const list = aiming();
    const stopped = vi.fn();
    list.hold.onJumpStopped = (jump) => stopped(jump.glided);
    list.jump();
    await list.grow(300);
    list.glide();
    // virtua is still measuring: nothing is written yet.
    list.ask.mockImplementation(() => {});
    list.ended();

    list.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));

    // Told as not glided, the list calls virtua's write off.
    expect(stopped).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("is put there at once under reduced motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const list = aiming();
    list.jump();
    await list.grow(300);
    list.glide();

    list.ended();

    expect(list.ask).not.toHaveBeenCalled();
    expect(list.y()).toBe(150);
  });

  it("is not judged at the end of another glide", async () => {
    const list = aiming();
    list.jump();
    await list.grow(300);
    list.glide(0.5);

    list.ended();

    expect(list.ask).not.toHaveBeenCalled();
    expect(list.hold.jump).not.toBeNull();
  });

  it("keeps its top where it was put when the view gets shorter", async () => {
    const list = aiming();
    list.arrive();

    await list.shorten(100);

    expect(list.y()).toBe(150);
  });

  it("is put by the view's height as it is at the arrival", async () => {
    const list = aiming({ smooth: false });
    list.jump();

    await list.shorten(100);
    vi.advanceTimersByTime(1000);

    expect(list.y()).toBe(100);
  });

  it("is taken over by a removal's hold, which has no time limit", async () => {
    const list = aiming();
    list.arrive();

    list.hold.keep(list.hold.place as Place, () => undefined);
    vi.advanceTimersByTime(3100);
    await list.grow(300);

    expect(list.y()).toBe(150);
  });

  it("leaves a saved place saved through a removal", () => {
    const list = aiming({ follow: false });
    list.hold.startJump("a", {}, true, true);
    list.ask();
    list.hold.aimed();
    list.glide();
    list.ended();
    expect(list.hold.keepingSaved).toBe(true);

    list.hold.keep(list.hold.place as Place, () => undefined);

    expect(list.hold.keepingSaved).toBe(true);
  });

  it.each([
    [
      "a press on a row",
      (list: ReturnType<typeof aiming>) =>
        list.scroller.firstElementChild?.dispatchEvent(
          new Event("pointerdown", { bubbles: true }),
        ),
    ],
    [
      "a wheel",
      (list: ReturnType<typeof aiming>) =>
        list.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 })),
    ],
    [
      "its time limit",
      () => {
        vi.advanceTimersByTime(3000);
      },
    ],
  ])(
    "let go by %s at the end of what was loaded leaves the reader following",
    async (_, drop) => {
      const list = aiming({ rowAt: 4900, follow: false });
      list.arrive();

      drop(list);
      vi.advanceTimersByTime(1000);
      list.hold.setFollow(true);
      await list.append(200);

      expect(list.at()).toBe(4800);
    },
  );

  it("let go by a glide to the newest message leaves that counted as the end", () => {
    const list = aiming();
    list.arrive();

    list.atEnd.current = true;
    list.scroller.scrollTo({ top: 4600, behavior: "smooth" });

    expect(list.atEnd.current).toBe(true);
  });

  it("is not at the end once a newer jump begins there", () => {
    const list = aiming({ rowAt: 4900, follow: false });
    list.arrive();

    list.hold.startJump("a", {}, true);

    expect(list.atEnd.current).toBe(false);
  });

  it.each([
    ["over the content", 100, 2150],
    // Where the second glide was to start from: the jump is the reader's now.
    ["beside it", 300, 1850],
  ])(
    "with a going on still to start takes a press %s for what it is",
    async (_, offsetX, at) => {
      const list = aiming();
      list.jump();
      await list.grow(300);
      list.glide();
      list.ask.mockImplementation(() => {});
      list.ended();

      // The rows take no presses while the list scrolls: the scroller does.
      const press = new Event("pointerdown");
      Object.defineProperty(press, "offsetX", { value: offsetX });
      list.scroller.dispatchEvent(press);
      vi.advanceTimersByTime(1000);

      expect(list.at()).toBe(at);
    },
  );

  /**
   * The jump is given up on with its target not rendered. virtua's scroll to it
   * is made at once, or, `measuring` still, only when the test calls `virtua`.
   */
  async function unrendered({ measuring = false } = {}) {
    const list = aiming();
    list.ask.mockImplementation(() => {});
    const virtua = () =>
      list.scroller.scrollTo({ top: 2000, behavior: "instant" });
    const seekRow = vi.fn((_id: string) => {
      if (!measuring) virtua();
      return () => ({ top: 2000, moved: false });
    });
    list.hold.seekRow = seekRow;
    list.hold.startJump("a", {}, true);
    list.hold.aimed();
    await list.render(false);
    // Past both waits, and not so long that virtua's target is forgotten.
    vi.advanceTimersByTime(650);
    expect(seekRow).toHaveBeenCalledExactlyOnceWith("a");
    return { list, virtua };
  }

  it("not rendered at the arrival is scrolled to, then put where asked", async () => {
    const { list, virtua } = await unrendered();

    await list.render(true);

    expect(list.y()).toBe(150);
    // virtua, measuring on, writes its own target again.
    virtua();
    expect(list.at()).toBe(1850);
  });

  it.each([
    [
      "a press on a row",
      (list: ReturnType<typeof aiming>) =>
        list.scroller.firstElementChild?.dispatchEvent(
          new Event("pointerdown", { bubbles: true }),
        ),
    ],
    [
      "a wheel",
      (list: ReturnType<typeof aiming>) =>
        list.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 })),
    ],
  ])(
    "not rendered at the arrival is not scrolled to after %s",
    async (_, input) => {
      const { list, virtua } = await unrendered({ measuring: true });

      input(list);
      virtua();
      await list.render(true);

      expect(list.at()).toBe(0);
    },
  );

  it("of a second jump is not let go by the first one's limit", async () => {
    const list = aiming();
    list.arrive();
    vi.advanceTimersByTime(2000);
    list.arrive();
    vi.advanceTimersByTime(1500);

    await list.grow(300);

    expect(list.y()).toBe(150);
  });
});

describe("a jump whose scroll never starts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** virtua has dropped the ask and the one more, and is not yet given up on. */
  function dropped() {
    const list = aiming();
    list.ask.mockImplementation(() => {});
    list.hold.startJump("a", {}, true);
    list.hold.aimed();
    vi.advanceTimersByTime(450);
    expect(list.ask).toHaveBeenCalledTimes(1);
    expect(list.hold.jump).not.toBeNull();
    return list;
  }

  it("is put at its target once it is given up on", () => {
    const list = dropped();

    vi.advanceTimersByTime(1000);

    expect(list.at()).toBe(1850);
  });

  it.each([
    ["a wheel", () => new WheelEvent("wheel", { deltaY: 10 })],
    ["a finger", () => new Event("touchstart")],
    ["the scrollbar", () => new Event("pointerdown")],
    [
      "a key",
      () => new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }),
    ],
  ])("is called off by %s", async (_, input) => {
    const list = dropped();

    const event = input();
    (event.type === "keydown" ? document.body : list.scroller).dispatchEvent(
      event,
    );
    await list.grow(300);
    vi.advanceTimersByTime(5000);

    expect(list.hold.jump).toBeNull();
    expect(list.writes).toEqual([]);
    expect(list.at()).toBe(0);
  });

  it("gives way to a newer jump, and only that target is gone to", () => {
    const list = dropped();
    const newer = document.createElement("div");
    newer.dataset.rowId = "b";
    newer.getBoundingClientRect = () =>
      ({ top: 3000 - list.at(), height: 100 }) as DOMRect;
    list.scroller.firstElementChild?.appendChild(newer);

    list.hold.startJump("b", {}, true);
    list.hold.aimed();
    vi.advanceTimersByTime(5000);

    expect(list.writes).toEqual([2850]);
  });

  /** On a row, as a click or the opening of a menu begins. */
  const press = (list: ReturnType<typeof aiming>) =>
    list.scroller
      .querySelector('[data-row-id="a"]')
      ?.dispatchEvent(new Event("pointerdown"));

  it("is called off by a press on a row", async () => {
    const list = dropped();

    press(list);
    await list.grow(300);
    vi.advanceTimersByTime(5000);

    expect(list.hold.jump).toBeNull();
    expect(list.writes).toEqual([]);
    expect(list.at()).toBe(0);
  });

  it("is not called off by the press that asked for it", () => {
    const list = aiming();
    list.ask.mockImplementation(() => {});

    press(list);
    list.hold.startJump("a", {}, true);
    list.hold.aimed();
    vi.advanceTimersByTime(1000);

    expect(list.at()).toBe(1850);
  });

  it("does not touch a glide that runs under a press on a row", () => {
    const list = aiming();
    list.jump();
    list.glide(0.5);

    press(list);

    expect(list.hold.jump).not.toBeNull();
    list.glide();
    list.ended();
    expect(list.at()).toBe(1850);
  });

  it("leaves a jump that has glided once to go on, under a press", async () => {
    const list = aiming();
    list.jump();
    await list.grow(300);
    list.glide();
    list.ask.mockImplementation(() => {});
    list.ended();

    press(list);
    vi.advanceTimersByTime(1000);

    expect(list.at()).toBe(2150);
  });

  it("leaves a newer jump alone while the glide before it runs", () => {
    const list = aiming();
    list.jump();
    list.glide(0.5);
    list.ask.mockImplementation(() => {});
    list.hold.startJump("a", {}, true);
    list.hold.aimed();

    press(list);

    expect(list.hold.jump).not.toBeNull();
  });
});

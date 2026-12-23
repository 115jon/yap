// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { ListHold } from "../list-hold";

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
  return { hold, writes, atEnd };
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

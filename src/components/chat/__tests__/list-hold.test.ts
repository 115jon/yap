// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

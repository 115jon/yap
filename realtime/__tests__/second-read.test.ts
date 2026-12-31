import { describe, expect, it, vi } from "vitest";
import {
  DeliveryOrder,
  MAX_HOLD_MS,
  readTwice,
} from "../meeting-room/second-read";

describe("readTwice", () => {
  it("asks once more, only for those without an answer", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(
        new Map([
          ["a", true],
          ["b", false],
        ]),
      )
      .mockResolvedValueOnce(new Map([["c", true]]));
    const answers = await readTwice(["a", "b", "c", "d"], read);
    expect(read.mock.calls).toEqual([[["a", "b", "c", "d"]], [["c", "d"]]]);
    expect([...answers]).toEqual([
      ["a", true],
      ["b", false],
      ["c", true],
    ]);
  });

  it("asks once when every answer is there", async () => {
    const read = vi.fn(async () => new Map([["a", false]]));
    const second = vi.fn();
    await readTwice(["a"], read, second);
    expect(read).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });
});

describe("DeliveryOrder", () => {
  function setUp() {
    const order = new DeliveryOrder();
    const out: string[] = [];
    /** `slow` needs a second read, which ends with `finish`. */
    const event = (name: string, keys: string[], slow = false) => {
      const read = Promise.withResolvers<void>();
      const done = order.run(
        keys,
        async (second) => {
          if (!slow) return name;
          second();
          await read.promise;
          return name;
        },
        (id) => {
          if (id === "throws") throw new Error(id);
          out.push(id);
        },
      );
      return { done, finish: () => read.resolve() };
    };
    return { out, event };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("holds later events of the same keys, also through one that waits", async () => {
    const { out, event } = setUp();
    const first = event("first", ["server"], true);
    const second = event("second", ["server", "channel"]);
    const third = event("third", ["channel"]);
    const other = event("other", ["elsewhere"]);
    await settle();
    expect(out).toEqual(["other"]);
    first.finish();
    await Promise.all([first.done, second.done, third.done, other.done]);
    expect(out).toEqual(["other", "first", "second", "third"]);
  });

  it("keeps the order of two that both read again", async () => {
    const { out, event } = setUp();
    const first = event("first", ["channel"], true);
    const second = event("second", ["channel"], true);
    second.finish();
    await settle();
    expect(out).toEqual([]);
    first.finish();
    await Promise.all([first.done, second.done]);
    expect(out).toEqual(["first", "second"]);
  });

  it("does not wait for ever", async () => {
    vi.useFakeTimers();
    try {
      const { out, event } = setUp();
      event("stuck", ["channel"], true);
      const second = event("second", ["channel"]);
      await vi.advanceTimersByTimeAsync(MAX_HOLD_MS - 1);
      expect(out).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await second.done;
      expect(out).toEqual(["second"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes on after a delivery that throws", async () => {
    const { out, event } = setUp();
    const first = event("throws", ["channel"], true);
    const second = event("second", ["channel"]);
    first.finish();
    await expect(first.done).rejects.toThrow("throws");
    await second.done;
    await event("third", ["channel"]).done;
    expect(out).toEqual(["second", "third"]);
  });
});

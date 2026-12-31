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
    /** The `slow` read, the second or the only one, ends with `finish`. */
    const event = (name: string, keys: string[], slow?: "second" | "only") => {
      const read = Promise.withResolvers<void>();
      const done = order.run(
        keys,
        async (second) => {
          if (!slow) return name;
          if (slow === "second") second();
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
    return { out, event, order };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("holds later events of the same keys, also through one that waits", async () => {
    const { out, event } = setUp();
    const first = event("first", ["server"], "second");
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
    const first = event("first", ["channel"], "second");
    const second = event("second", ["channel"], "second");
    second.finish();
    await settle();
    expect(out).toEqual([]);
    first.finish();
    await Promise.all([first.done, second.done]);
    expect(out).toEqual(["first", "second"]);
  });

  it("holds no earlier event for one that started later", async () => {
    const { out, event } = setUp();
    const first = event("first", ["channel"], "only");
    const second = event("second", ["channel"], "second");
    const third = event("third", ["channel"]);
    first.finish();
    await first.done;
    expect(out).toEqual(["first"]);
    second.finish();
    await Promise.all([second.done, third.done]);
    expect(out).toEqual(["first", "second", "third"]);
  });

  it("forgets a line once everyone is out", async () => {
    const { event, order } = setUp();
    const first = event("first", ["server", "channel"], "second");
    const second = event("second", ["channel"]);
    await settle();
    expect(order["lines"].size).toBe(2);
    first.finish();
    await Promise.all([first.done, second.done]);
    expect(order["lines"].size).toBe(0);
  });

  it("does not wait for ever", async () => {
    vi.useFakeTimers();
    try {
      const { out, event } = setUp();
      event("stuck", ["channel"], "second");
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
    const first = event("throws", ["channel"], "second");
    const second = event("second", ["channel"]);
    first.finish();
    await expect(first.done).rejects.toThrow("throws");
    await second.done;
    await event("third", ["channel"]).done;
    expect(out).toEqual(["second", "third"]);
  });
});

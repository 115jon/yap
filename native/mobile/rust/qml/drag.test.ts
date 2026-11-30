import { describe, expect, it } from "vitest";
import {
  bound,
  liftSpeed,
  LONGEST,
  origin,
  pick,
  resist,
  step,
  unresist,
  velocity,
} from "./drag.mjs";

function settle(at: number, speed: number, hz: number) {
  const side = Math.sign(at);
  const path = [at];
  let state = { at, speed, done: false };
  let elapsed = 0;
  while (!state.done && path.length < 1000) {
    elapsed += 1 / hz;
    state = step(state.at, state.speed, 0, side, elapsed, 1 / hz);
    path.push(state.at);
  }
  return { path, elapsed };
}

describe("velocity", () => {
  const steady = (v: number, gap: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      t: i * gap,
      at: (v * i * gap) / 1000,
    }));

  it("reads a steady finger at any sample rate", () => {
    for (const gap of [4, 8, 16]) {
      expect(velocity(steady(-1500, gap, 12), gap * 11)).toBeCloseTo(-1500, 3);
    }
  });

  it("forgets what came before its window", () => {
    const slow = steady(100, 8, 30);
    const last = slow[slow.length - 1];
    const fast = Array.from({ length: 14 }, (_, i) => ({
      t: last.t + (i + 1) * 8,
      at: last.at + (i + 1) * 16,
    }));
    expect(velocity([...slow, ...fast], last.t + 112)).toBeCloseTo(2000, 3);
  });

  it("is none for a finger that stopped, or too few samples", () => {
    expect(velocity(steady(2000, 8, 10), 72 + 41)).toBe(0);
    expect(velocity([{ t: 5, at: 5 }], 5)).toBe(0);
    expect(velocity([], 5)).toBe(0);
  });

  it("does not divide by samples that share a time", () => {
    const samples = [
      { t: 5, at: 1 },
      { t: 5, at: 9 },
    ];
    expect(velocity(samples, 5)).toBe(0);
  });
});

describe("liftSpeed", () => {
  // A finger at 1500 px/s, sampled on both clocks (as DragSettle does).
  const moving = (touchStart: number) =>
    Array.from({ length: 10 }, (_, i) => ({
      t: touchStart + i * 8,
      w: 90000 + i * 8,
      at: 12 * i,
    }));

  it("trusts Android's reading for a drag that touch events carried", () => {
    expect(liftSpeed(moving(1000), 1000, 1100, 90100, -900)).toBe(-900);
  });

  it("falls back to the touch samples when Android read none", () => {
    expect(liftSpeed(moving(1000), 1000, 1072, 90072, null)).toBeCloseTo(
      1500,
      3,
    );
  });

  it("ignores a stale lift under a mouse or a stylus: no touch time passed", () => {
    // The touch clock never moved during the drag: the reading left from the
    // last touch (-900) is not this drag's, and the samples' touch times
    // would all be equal.
    const samples = moving(1000).map((s) => ({ ...s, t: 1000 }));
    expect(liftSpeed(samples, 1000, 1000, 90072, -900)).toBeCloseTo(1500, 3);
  });

  it("is none for a mouse that stopped before the lift", () => {
    expect(liftSpeed(moving(1000), 1000, 1000, 90072 + 41, -900)).toBe(0);
  });
});

describe("origin", () => {
  it("absorbs the threshold and keeps the rest of the step", () => {
    expect(origin(100, 108, 8)).toBe(108);
    expect(origin(100, 140, 8)).toBe(108);
    expect(origin(100, 60, 8)).toBe(92);
    expect(origin(100, 104, 8)).toBe(104);
  });
});

describe("resistance", () => {
  it("starts at half pace, rises, and never reaches its limit", () => {
    expect(resist(0.01, 40)).toBeCloseTo(0.005, 4);
    let before = 0;
    for (let past = 1; past < 5000; past += 50) {
      const now = resist(past, 40);
      expect(now).toBeGreaterThan(before);
      expect(now).toBeLessThan(40);
      before = now;
    }
  });

  it("undoes itself, so a grab past the end does not jump", () => {
    for (const past of [1, 20, 80, 300]) {
      expect(unresist(resist(past, 40), 40)).toBeCloseTo(past, 6);
    }
  });

  it("gives past the high end only as far as it may", () => {
    expect(bound(150, 0, 100, 0)).toBe(100);
    expect(bound(150, 0, 100, 40)).toBeGreaterThan(100);
    expect(bound(150, 0, 100, 40)).toBeLessThan(140);
  });
});

describe("pick", () => {
  const stops = [0, 400, 700];
  const letGo = (from: number, at: number, speed: number) =>
    pick(stops, from, at, speed, 0.4, 700);

  it("stays near its stop and leaves it past the commit", () => {
    expect(letGo(1, 390, 0)).toBe(1);
    expect(letGo(1, 230, 0)).toBe(0);
    expect(letGo(1, 530, 0)).toBe(2);
    expect(letGo(2, 590, 0)).toBe(2);
    expect(letGo(2, 570, 0)).toBe(1);
  });

  it("goes by where the lift would end", () => {
    expect(letGo(1, 350, -600)).toBe(0);
    expect(letGo(1, 350, 300)).toBe(1);
    expect(letGo(2, 690, -4000)).toBe(0);
  });

  it("sends a fling on its way, however short", () => {
    expect(letGo(1, 399, -700)).toBe(0);
    expect(letGo(2, 699, -700)).toBe(1);
    expect(letGo(1, 401, 700)).toBe(2);
    // Dragged far down, then flung back up.
    expect(letGo(1, 60, 800)).toBe(1);
  });

  it("does not leave its ends", () => {
    expect(letGo(2, 720, 9000)).toBe(2);
    expect(letGo(1, 0, -9000)).toBe(0);
  });
});

describe("step", () => {
  it("is there within 300 ms, without a bounce", () => {
    for (const hz of [60, 90, 120]) {
      for (const distance of [1, 40, 300, 900, -900]) {
        for (const speed of [0, 2000, -2000, 8000, -8000]) {
          const { path, elapsed } = settle(distance, speed, hz);
          expect(elapsed).toBeLessThanOrEqual(LONGEST + 1 / hz);
          expect(path[path.length - 1]).toBe(0);
          for (const x of path) {
            expect(x * Math.sign(distance)).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
  });

  it("leaves nothing to see when the time is up", () => {
    const { path } = settle(900, 0, 120);
    expect(path[path.length - 2]).toBeLessThan(2);
  });

  it("sets off at the speed it was let go with", () => {
    const next = step(300, -2000, 0, 1, 1e-5, 1e-5);
    expect((next.at - 300) / 1e-5 / 1000).toBeCloseTo(-2, 1);
  });

  it("agrees with itself at any frame rate", () => {
    let fine = { at: 500, speed: 900 };
    for (let i = 0; i < 4; ++i) {
      fine = step(fine.at, fine.speed, 0, 1, 0.01, 0.004);
    }
    const coarse = step(500, 900, 0, 1, 0.01, 0.016);
    expect(fine.at).toBeCloseTo(coarse.at, 6);
    expect(fine.speed).toBeCloseTo(coarse.speed, 5);
  });
});

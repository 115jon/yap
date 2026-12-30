// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_FAMILIES, type ThemeFamily } from "@/lib/theme-preferences";
import { createHomePlayer, HOME_MOVES } from "../home-moves";

type Shown = [at: number, picture: number];
let start = 0;
let shown: Shown[] = [];
const show = (picture: number) =>
  shown.push([Math.round(performance.now() - start), picture]);
const pictures = () => shown.map(([, picture]) => picture);
const listeners = {
  add: vi.spyOn(document, "addEventListener"),
  remove: vi.spyOn(document, "removeEventListener"),
};
const open = () =>
  listeners.add.mock.calls.some(([type]) => type === "visibilitychange") &&
  listeners.add.mock.invocationCallOrder.at(-1)! >
    (listeners.remove.mock.invocationCallOrder.at(-1) ?? 0);

/** Nothing left running: no timer, no listener. */
function expectRest() {
  expect(vi.getTimerCount()).toBe(0);
  expect(open()).toBe(false);
}

/** Presses `count` times, `gap` ms apart, and lets everything end. */
function presses(
  count: number,
  gap: number,
  family: ThemeFamily = "default",
  player = createHomePlayer(show),
) {
  for (let i = 0; i < count; i++) {
    player.press(family, true);
    if (i < count - 1) vi.advanceTimersByTime(gap);
  }
  vi.runAllTimers();
  return player;
}

/** The moves seen, in order. */
function moves(family: ThemeFamily = "default") {
  const special = HOME_MOVES[family].special.pictures.join();
  return pictures()
    .join()
    .split(",0")
    .map((move) => move.replace(/^,/, ""))
    .filter(Boolean)
    .map((move) =>
      move === "1,2,1,3"
        ? "yap"
        : move === special
          ? "special"
          : move === "4,5,6"
            ? "bone"
            : move,
    );
}

function reduceMotion() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  start = performance.now();
  shown = [];
  listeners.add.mockClear();
  listeners.remove.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the home button's player", () => {
  it("does nothing until it is pressed", () => {
    createHomePlayer(show);
    vi.advanceTimersByTime(60_000);
    expect(shown).toEqual([]);
    expectRest();
  });

  it("yaps once per press and ends on the still", () => {
    presses(1, 0);
    expect(shown).toEqual([
      [0, 1],
      [70, 2],
      [140, 1],
      [210, 3],
      [410, 0],
    ]);
    expectRest();
  });

  it.each(THEME_FAMILIES)(
    "%s: every picture is in its strip and has a time",
    (family) => {
      const { size, special, specialStill } = HOME_MOVES[family];
      expect(special.ms).toHaveLength(special.pictures.length);
      expect(Math.max(...special.pictures, specialStill)).toBeLessThanOrEqual(
        size,
      );
      expect(new Set([1, 2, 3, 4, 5, 6, ...special.pictures]).size).toBe(size);
    },
  );

  it.each([60, 250, 660, 700])(
    "counts presses %i ms apart as one run",
    (gap) => {
      presses(5, gap);
      expect(moves().filter((move) => move === "special")).toHaveLength(1);
      expect(moves().at(-1)).toBe("special");
      expectRest();
    },
  );

  it("starts a new run after more than 700 ms", () => {
    presses(12, 701);
    expect(new Set(moves())).toEqual(new Set(["yap"]));
    expect(moves()).toHaveLength(12);
  });

  it("leaves 250 ms of the still between two moves, and a press in it only counts", () => {
    const player = createHomePlayer(show);
    player.press("default", true);
    vi.advanceTimersByTime(500);
    player.press("default", true);
    vi.runAllTimers();
    expect(moves()).toEqual(["yap"]);
    player.press("default", true);
    vi.runAllTimers();
    expect(moves()).toEqual(["yap", "yap"]);
  });

  it.each(THEME_FAMILIES)(
    "%s: a 5th and a 10th press during a move wait for its end",
    (family) => {
      presses(10, 60, family);
      expect(moves(family)).toEqual(["yap", "special", "bone"]);
      const special = HOME_MOVES[family].special;
      const from = shown.findIndex(([, p]) => p === 0) + 1;
      expect(shown[from]![0]).toBe(410 + 250);
      const length = special.ms.reduce((a, b) => a + b, 0);
      expect(shown.at(-1)).toEqual([660 + length + 250 + 180, 6]);
      expectRest();
    },
  );

  it("keeps the bone, whatever is pressed after it, until it is told to stop", () => {
    const player = presses(10, 250);
    expect(moves().at(-1)).toBe("bone");
    const before = shown.length;
    presses(12, 250, "default", player);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(shown).toHaveLength(before);
    expectRest();
    player.stop();
    expect(pictures().at(-1)).toBe(0);
    presses(1, 0, "default", player);
    expect(moves().at(-1)).toBe("yap");
  });

  it("drops the bone when it is stopped on its way in", () => {
    const player = createHomePlayer(show);
    for (let i = 0; i < 10; i++) {
      player.press("default", true);
      vi.advanceTimersByTime(i === 9 ? 0 : 200);
    }
    while (pictures().at(-1) !== 4) vi.advanceTimersByTime(10);
    player.stop();
    vi.runAllTimers();
    expect(pictures()).not.toContain(6);
    expect(pictures().at(-1)).toBe(0);
    expectRest();
  });

  it("goes to the still when the page is hidden and resumes nothing", () => {
    const player = createHomePlayer(show);
    for (let i = 0; i < 5; i++) player.press("default", true);
    vi.advanceTimersByTime(100);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pictures().at(-1)).toBe(0);
    expectRest();
    const before = shown.length;
    vi.advanceTimersByTime(10_000);
    expect(shown).toHaveLength(before);
    // The count started again as well.
    presses(1, 0, "default", player);
    expect(moves().at(-1)).toBe("yap");
  });

  it("only counts a press without its pictures, and never makes up for it", () => {
    const player = createHomePlayer(show);
    for (let i = 0; i < 4; i++) player.press("default", false);
    vi.advanceTimersByTime(500);
    expect(shown).toEqual([]);
    expectRest();
    player.press("default", true);
    vi.runAllTimers();
    expect(moves()).toEqual(["special"]);
  });

  it("shows one picture per move under reduced motion", () => {
    reduceMotion();
    presses(1, 0);
    expect(shown).toEqual([
      [0, 3],
      [400, 0],
    ]);
    for (const family of THEME_FAMILIES) {
      shown = [];
      presses(10, 60, family);
      const still = HOME_MOVES[family].specialStill;
      expect(pictures()).toEqual([3, 0, still, 0, 6]);
      expectRest();
    }
  });
});

it("spreads the song's three jaw beats over more than a second", () => {
  const { pictures, ms } = HOME_MOVES.miku.special;
  expect(pictures.slice(0, 5)).toEqual([7, 8, 9, 10, 11]);
  const beats = ms.slice(0, 5).reduce((sum, beat) => sum + beat, 0);
  // 100 ms to spare for a first picture that is painted late.
  expect(beats).toBeGreaterThanOrEqual(1100);
});

describe("when his colours change", () => {
  it("stays still after two changes in a second, until it is over", () => {
    const player = createHomePlayer(show);
    player.wears("dark");
    player.wears("light");
    vi.advanceTimersByTime(300);
    player.wears("dark");
    player.press("default", true);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(699);
    player.press("default", true);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    player.press("default", true);
    expect(shown).not.toEqual([]);
  });

  it("ends a running move on the second change, not on the first", () => {
    const player = createHomePlayer(show);
    player.wears("dark");
    player.press("default", true);
    player.wears("light");
    expect(open()).toBe(true);
    player.wears("light");
    expect(open()).toBe(true);
    player.wears("dark");
    expect(pictures().at(-1)).toBe(0);
    expectRest();
  });

  it("moves as always when the changes are a second apart", () => {
    const player = createHomePlayer(show);
    for (const colours of ["dark", "light", "dark"]) {
      player.wears(colours);
      vi.advanceTimersByTime(1000);
    }
    presses(1, 0, "default", player);
    expect(moves()).toEqual(["yap"]);
  });

  it("keeps his bone", () => {
    const player = presses(10, 60);
    for (const colours of ["dark", "light", "dark"]) player.wears(colours);
    expect(pictures().at(-1)).toBe(6);
  });
});

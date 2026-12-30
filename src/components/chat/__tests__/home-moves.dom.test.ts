// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_FAMILIES, type ThemeFamily } from "@/lib/theme-preferences";
import { createHomePlayer, HOME_MOVES, moveStripSrc } from "../home-moves";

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
  const press = HOME_MOVES[family].press?.pictures.join() ?? "1,2,1,3";
  return pictures()
    .join()
    .split(",0")
    .map((move) => move.replace(/^,/, ""))
    .filter(Boolean)
    .map((move) =>
      move === press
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
      const { size, special, press, hover, ...still } = HOME_MOVES[family];
      expect(special.ms).toHaveLength(special.pictures.length);
      expect(press?.ms.length).toBe(press?.pictures.length);
      const used = new Set([1, 2, 3, 4, 5, 6, ...special.pictures]);
      press?.pictures.forEach((picture) => used.add(picture));
      if (hover) used.add(hover);
      expect([...used].sort((a, b) => a - b)).toEqual(
        Array.from({ length: size }, (_, i) => i + 1),
      );
      expect(used).toContain(still.specialStill);
      if (press) expect(press.pictures).toContain(still.pressStill);
      for (const scheme of ["light", "dark"] as const) {
        const png = readFileSync(`public${moveStripSrc(family, scheme)}`);
        // A PNG has its width and height at bytes 16 and 20.
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
          size * 40,
          40,
        ]);
      }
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
      const { special, press } = HOME_MOVES[family];
      const first = (press?.ms ?? [410]).reduce((a, b) => a + b, 0) + 250;
      const from = shown.findIndex(([, p]) => p === 0) + 1;
      expect(shown[from]![0]).toBe(first);
      const length = special.ms.reduce((a, b) => a + b, 0);
      expect(shown.at(-1)).toEqual([first + length + 250 + 180, 6]);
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
      const { pressStill = 3, specialStill } = HOME_MOVES[family];
      expect(pictures()).toEqual([pressStill, 0, specialStill, 0, 6]);
      expectRest();
    }
  });
});

it.each(["sunhat", "charge", "ribbon", "wizard"] as const)(
  "yaps on the theme card of %s, whatever it does on Home",
  (family) => {
    presses(12, 700, family, createHomePlayer(show, true));
    expect(new Set(moves())).toEqual(new Set(["yap"]));
  },
);

it("sends hearts up on a click; the 5th unties the bow, the 10th is the bone", () => {
  presses(10, 300, "ribbon");
  expect(shown).toEqual([
    [0, 7],
    [70, 8],
    [140, 9],
    [210, 10],
    [340, 11],
    [460, 12],
    [580, 13],
    [700, 0],
    [1200, 14],
    [1310, 15],
    [1610, 16],
    [1910, 15],
    [2210, 17],
    [2340, 18],
    [2450, 19],
    [2670, 0],
    [2920, 4],
    [3010, 5],
    [3100, 6],
  ]);
  expectRest();
});

it("holds the hearts, then the loose bow, under reduced motion", () => {
  reduceMotion();
  presses(10, 60, "ribbon");
  expect(pictures()).toEqual([11, 0, 15, 0, 6]);
});

it("sends stars up on a click; the 5th is the spell, the 10th is the bone", () => {
  // The 4th click, at 900, finds him in the still again.
  presses(10, 300, "wizard");
  expect(shown).toEqual([
    [0, 7],
    [130, 8],
    [230, 9],
    [340, 10],
    [470, 11],
    [580, 0],
    [900, 7],
    [1030, 8],
    [1130, 9],
    [1240, 10],
    [1370, 11],
    [1480, 0],
    [1730, 12],
    [1870, 13],
    [1990, 14],
    [2110, 15],
    [2310, 16],
    [2570, 17],
    [2830, 15],
    [3130, 14],
    [3250, 13],
    [3370, 3],
    [3590, 0],
    [3840, 4],
    [3930, 5],
    [4020, 6],
  ]);
  expectRest();
});

it("holds the nod, then the spell, under reduced motion", () => {
  reduceMotion();
  presses(10, 60, "wizard");
  expect(pictures()).toEqual([7, 0, 15, 0, 6]);
});

describe("the spiky hair", () => {
  // The special starts at 1330: a click of 1080, then 250 of the still.
  const special = [
    [1330, 7],
    [1410, 8],
    [1610, 12],
    [1950, 13],
    [2290, 12],
    [2630, 13],
    [2970, 12],
    [3310, 13],
    [3650, 14],
    [3890, 15],
    [4130, 10],
    [4370, 11],
    [4490, 0],
  ];
  /** Presses 300 ms apart: the 5th at 1200, the 10th at 2700. */
  const press = (count: number) => {
    const player = createHomePlayer(show);
    for (let i = 0; i < count; i++) {
      if (i) vi.advanceTimersByTime(300);
      player.press("charge", true);
    }
    return player;
  };

  it("stands up, turns gold and settles on a click", () => {
    press(1);
    vi.runAllTimers();
    expect(shown).toEqual([
      [0, 7],
      [80, 8],
      [340, 9],
      [600, 8],
      [860, 10],
      [980, 11],
      [1080, 0],
    ]);
    expectRest();
  });

  it("only counts a click during the special", () => {
    // The 6th to the 9th come while it runs.
    press(9);
    vi.runAllTimers();
    expect(shown.slice(7)).toEqual(special);
    expectRest();
  });

  it("plays the special to its end when the 10th click comes during it", () => {
    press(10);
    expect(pictures().at(-1)).toBe(13);
    vi.runAllTimers();
    expect(shown.slice(7)).toEqual([
      ...special,
      [4740, 4],
      [4830, 5],
      [4920, 6],
    ]);
    expectRest();
  });

  it("ends the special at once when Home is left", () => {
    const player = press(10);
    player.stop();
    expect(shown.at(-1)).toEqual([2700, 0]);
    expectRest();
    vi.advanceTimersByTime(10_000);
    expect(shown.at(-1)).toEqual([2700, 0]);
  });
});

describe("a mouse on Home", () => {
  const over = (family: ThemeFamily = "sunhat") => {
    const player = createHomePlayer(show);
    player.hover(family, true);
    return player;
  };

  const hovers = { sunhat: 9, charge: 11, ribbon: 20, wizard: 18 };

  it.each(Object.entries(hovers) as [ThemeFamily, number][])(
    "changes him in %s until it leaves, with no timer",
    (family, picture) => {
      const player = over(family);
      expect(shown).toEqual([[0, picture]]);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(60_000);
      player.leave();
      expect(shown).toEqual([
        [0, picture],
        [60_000, 0],
      ]);
      expectRest();
    },
  );

  it.each(THEME_FAMILIES.filter((family) => !(family in hovers)))(
    "does nothing in %s",
    (family) => {
      over(family).leave();
      expect(shown).toEqual([]);
      expectRest();
    },
  );

  it("waits for a second of the still, also after a move", () => {
    const player = over();
    player.leave();
    vi.advanceTimersByTime(999);
    player.hover("sunhat", true);
    expect(pictures()).toEqual([9, 0]);
    vi.advanceTimersByTime(1);
    player.hover("sunhat", true);
    expect(pictures()).toEqual([9, 0, 9]);
    player.press("sunhat", true);
    vi.runAllTimers();
    // Back in the still, and the mouse never left.
    expect(pictures()).toEqual([9, 0, 9, 7, 8, 0]);
    player.leave();
    vi.advanceTimersByTime(999);
    player.hover("sunhat", true);
    expect(pictures()).toHaveLength(6);
    vi.advanceTimersByTime(1);
    player.hover("sunhat", true);
    expect(pictures().at(-1)).toBe(9);
    player.stop();
  });

  it("neither delays nor swallows a press", () => {
    const player = over();
    player.press("sunhat", true);
    expect(pictures()).toEqual([9, 7]);
    // Leaving does not cut the move short.
    player.leave();
    vi.runAllTimers();
    expect(shown).toEqual([
      [0, 9],
      [0, 7],
      [80, 8],
      [340, 0],
    ]);
    expectRest();
  });

  it("keeps the special's second beat over a second away from a tip", () => {
    const player = over();
    vi.advanceTimersByTime(95);
    player.leave();
    vi.advanceTimersByTime(198);
    for (const gap of [153, 126, 147, 132, 0]) {
      player.press("sunhat", true);
      vi.advanceTimersByTime(gap);
    }
    vi.advanceTimersByTime(600);
    // Tip, click and special: the sixth change of light is the 11.
    expect(shown.slice(0, 7)).toEqual([
      [0, 9],
      [95, 0],
      [293, 7],
      [373, 8],
      [633, 0],
      [883, 10],
      [1100, 11],
    ]);
    player.stop();
  });

  it("does not interrupt a move, the bone or a pause for quick colours", () => {
    const player = createHomePlayer(show);
    player.press("sunhat", true);
    player.hover("sunhat", true);
    expect(pictures()).toEqual([7]);
    vi.advanceTimersByTime(2000);
    presses(10, 250, "sunhat", player);
    vi.advanceTimersByTime(2000);
    player.hover("sunhat", true);
    expect(pictures().at(-1)).toBe(6);
    player.stop();
    vi.advanceTimersByTime(500);
    for (const colours of ["dark", "light", "dark"]) player.wears(colours);
    vi.advanceTimersByTime(600);
    player.hover("sunhat", true);
    expect(pictures().at(-1)).toBe(0);
  });

  it.each([
    [
      "the page is hidden",
      () => document.dispatchEvent(new Event("visibilitychange")),
    ],
    [
      "his colours change",
      (player: ReturnType<typeof over>) => player.wears("light"),
    ],
    ["it is stopped", (player: ReturnType<typeof over>) => player.stop()],
  ])("ends when %s", (_name, end) => {
    const player = createHomePlayer(show);
    player.wears("dark");
    player.hover("sunhat", true);
    end(player);
    expect(pictures()).toEqual([9, 0]);
    expectRest();
  });

  it("does not make up for pictures that were not there", () => {
    createHomePlayer(show).hover("sunhat", false);
    vi.advanceTimersByTime(5000);
    expect(shown).toEqual([]);
    expectRest();
  });

  it("shows the same one picture under reduced motion", () => {
    reduceMotion();
    over().leave();
    expect(pictures()).toEqual([9, 0]);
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

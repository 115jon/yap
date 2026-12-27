// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import {
  avoidInsetsForColumn,
  clampWidth,
  cornerForArrow,
  cornerPosition,
  FLOATING_CORNERS,
  insetClearOfControls,
  nextCorner,
  projectMomentum,
  readFloatingPrefs,
  releaseVelocity,
  rubberBand,
  separatePlayers,
  snapCorner,
  writeFloatingPrefs,
} from "../floating-geometry";

const phone = { width: 390, height: 844 };
const insets = { top: 64, right: 12, bottom: 12, left: 12 };
const pill = { width: 300, height: 56 };

describe("players meeting after clearing the dock", () => {
  const screen = { width: 1366, height: 768 };
  const top = {
    corner: "top-right",
    x: 1010,
    y: 336,
    width: 340,
    height: 196,
  } as const;
  const bottom = {
    corner: "bottom-right",
    x: 1010,
    y: 488,
    width: 340,
    height: 206,
  } as const;

  it("moves only the later player, in either order", () => {
    expect(separatePlayers([top, bottom], screen, [])).toEqual([
      top,
      { ...bottom, x: 662 },
    ]);
    expect(separatePlayers([bottom, top], screen, [])).toEqual([
      bottom,
      { ...top, x: 662 },
    ]);
  });

  for (const earlier of FLOATING_CORNERS) {
    for (const later of FLOATING_CORNERS) {
      it(`keeps the first player in ${earlier} when adding a player in ${later}`, () => {
        const first = {
          ...top,
          corner: earlier,
          x: earlier.endsWith("left") ? 16 : 1010,
        };
        const second = {
          ...bottom,
          corner: later,
          x: later.endsWith("left") ? 16 : 1010,
        };
        const x = first.x !== second.x ? second.x : first.x === 16 ? 364 : 662;
        expect(separatePlayers([first, second], screen, [])).toEqual([
          first,
          { ...second, x },
        ]);
      });
    }
  }

  it("clears a 48px bubble when a 292px panel backs into it above the video dock", () => {
    const bubble = { ...top, x: 1216, y: 88, width: 48, height: 48 };
    const panel = { ...top, x: 924, y: 100, height: 292 };
    const dock = { top: 400, bottom: 473, left: 324, right: 1280 };
    expect(
      separatePlayers([bubble, panel], { width: 1280, height: 720 }, [dock]),
    ).toEqual([bubble, { ...panel, x: 868 }]);
  });

  it("mirrors the move on the left", () => {
    const a = { ...top, corner: "top-left", x: 16 } as const;
    const b = { ...bottom, corner: "bottom-left", x: 16 } as const;
    expect(separatePlayers([b, a], screen, [])).toEqual([b, { ...a, x: 364 }]);
  });

  it("keeps both places if the new one is outside the window", () => {
    const pair = [
      { ...top, x: 38 },
      { ...bottom, x: 38 },
    ];
    expect(separatePlayers(pair, phone, [])).toEqual(pair);
  });

  it("leaves a touching pair alone", () => {
    const pair = [top, { ...bottom, y: top.y + top.height }];
    expect(separatePlayers(pair, screen, [])).toEqual(pair);
  });

  it("moves only the lower of two top players if only it reaches the bottom player", () => {
    const first = { ...top, y: 88 };
    expect(separatePlayers([first, bottom, top], screen, [])).toEqual([
      first,
      bottom,
      { ...top, x: 662 },
    ]);
  });

  it("rejects a move into a bar, chrome, or another player", () => {
    const pair = [top, bottom];
    const bar = { left: 660, right: 690, top: 500, bottom: 530 };
    expect(separatePlayers(pair, screen, [bar])).toEqual(pair);
    const crowded = [...pair, { ...top, corner: "top-left", x: 330 } as const];
    expect(separatePlayers(crowded, screen, [])).toEqual(crowded);
  });
});

describe("cornerPosition", () => {
  it("parks each corner inside the insets", () => {
    expect(cornerPosition("bottom-right", pill, phone, insets)).toEqual({
      x: 390 - 12 - 300,
      y: 844 - 12 - 56,
    });
    expect(cornerPosition("top-left", pill, phone, insets)).toEqual({
      x: 12,
      y: 64,
    });
  });

  it("stacks players sharing a corner away from the edge", () => {
    expect(cornerPosition("bottom-left", pill, phone, insets, 64).y).toBe(
      844 - 12 - 56 - 64,
    );
    expect(cornerPosition("top-right", pill, phone, insets, 64).y).toBe(
      64 + 64,
    );
  });

  it("keeps an oversized player on screen", () => {
    const wide = { width: 500, height: 900 };
    const point = cornerPosition("bottom-right", wide, phone, insets);
    expect(point.x).toBeGreaterThanOrEqual(12);
    expect(point.y).toBeGreaterThanOrEqual(0);
  });
});

describe("avoidInsetsForColumn", () => {
  const composer = { top: 760, bottom: 844, left: 0, right: 390 };
  const header = { top: 0, bottom: 48, left: 0, right: 390 };
  const sidebar = { top: 0, bottom: 844, left: 0, right: 312 };
  const base = { top: 64, bottom: 12 };

  it("lifts the bottom inset above the composer or tab bar", () => {
    expect(
      avoidInsetsForColumn([composer], { left: 78, right: 378 }, phone, base),
    ).toEqual({ top: 64, bottom: 844 - 760 + 8 });
  });

  it("drops the top inset below chrome in the top half", () => {
    const tall = { top: 0, bottom: 120, left: 0, right: 390 };
    expect(
      avoidInsetsForColumn([header, tall], { left: 0, right: 300 }, phone, base)
        .top,
    ).toBe(128);
  });

  it("ignores chrome in another column and full-height panels", () => {
    const dock = { top: 640, bottom: 844, left: 0, right: 312 };
    const desktop = { width: 1280, height: 844 };
    expect(
      avoidInsetsForColumn(
        [dock, sidebar],
        { left: 904, right: 1264 },
        desktop,
        base,
      ),
    ).toEqual(base);
    expect(
      avoidInsetsForColumn([dock], { left: 16, right: 376 }, desktop, base)
        .bottom,
    ).toBe(844 - 640 + 8);
  });
});

describe("snapCorner", () => {
  const size = { width: 100, height: 60 };

  it("snaps to the quadrant the player was dropped in", () => {
    expect(snapCorner({ x: 20, y: 700 }, size, { x: 0, y: 0 }, phone)).toBe(
      "bottom-left",
    );
    expect(snapCorner({ x: 260, y: 80 }, size, { x: 0, y: 0 }, phone)).toBe(
      "top-right",
    );
  });

  it("lets a flick carry it to the far corner", () => {
    // Dropped just left of centre, but flung right and up.
    expect(
      snapCorner({ x: 120, y: 500 }, size, { x: 1.2, y: -1.5 }, phone),
    ).toBe("top-right");
    // Same drop with no momentum stays put.
    expect(snapCorner({ x: 120, y: 500 }, size, { x: 0, y: 0 }, phone)).toBe(
      "bottom-left",
    );
  });

  it("projects momentum like a decelerating scroll", () => {
    expect(projectMomentum(0)).toBe(0);
    expect(projectMomentum(1)).toBeCloseTo(499, 0);
    expect(projectMomentum(-1)).toBeCloseTo(-499, 0);
  });
});

describe("releaseVelocity", () => {
  it("reads px/ms from the last 100ms of samples", () => {
    expect(
      releaseVelocity([
        { t: 0, x: 0, y: 0 },
        { t: 200, x: 10, y: 0 },
        { t: 250, x: 60, y: -50 },
        { t: 300, x: 110, y: -100 },
      ]),
    ).toEqual({ x: 1, y: -1 });
    expect(releaseVelocity([{ t: 0, x: 0, y: 0 }])).toEqual({ x: 0, y: 0 });
  });
});

describe("keyboard and tap moves", () => {
  it("maps arrows to the neighbouring corner", () => {
    expect(cornerForArrow("bottom-right", "ArrowUp")).toBe("top-right");
    expect(cornerForArrow("bottom-right", "ArrowLeft")).toBe("bottom-left");
    expect(cornerForArrow("top-left", "ArrowDown")).toBe("bottom-left");
    expect(cornerForArrow("top-left", "Enter")).toBeNull();
  });

  it("cycles corners clockwise", () => {
    expect(nextCorner("top-left")).toBe("top-right");
    expect(nextCorner("top-right")).toBe("bottom-right");
    expect(nextCorner("bottom-right")).toBe("bottom-left");
    expect(nextCorner("bottom-left")).toBe("top-left");
  });
});

describe("rubberBand and clampWidth", () => {
  it("resists past the edges without stopping dead", () => {
    expect(rubberBand(50, 0, 100)).toBe(50);
    const past = rubberBand(-200, 0, 100);
    expect(past).toBeLessThan(0);
    expect(past).toBeGreaterThan(-200);
  });

  it("clamps widths to the range", () => {
    expect(clampWidth(100, { min: 280, max: 440 })).toBe(280);
    expect(clampWidth(999, { min: 280, max: 440 })).toBe(440);
    expect(clampWidth(333.4, { min: 280, max: 440 })).toBe(333);
  });
});

describe("insetClearOfControls", () => {
  const view = { width: 1280, height: 800 };
  const card = { x: 924, width: 340, height: 202 };
  const bar = (top: number, bottom: number, left = 336, right = 1280) => ({
    top,
    bottom,
    left,
    right,
  });

  it("lifts a bottom player above the dock under it", () => {
    expect(
      insetClearOfControls("bottom-right", 16, card, [bar(728, 800)], view),
    ).toBe(800 - 728 + 8);
  });

  it("drops a top player below a dock near the top", () => {
    expect(
      insetClearOfControls("top-right", 64, card, [bar(120, 192)], view),
    ).toBe(192 + 8);
  });

  it("leaves a player alone beside the dock or clear of it", () => {
    const beside = bar(728, 800, 0, 924);
    const after = bar(728, 800, 1264, 1280);
    expect(
      insetClearOfControls("bottom-right", 16, card, [beside, after], view),
    ).toBe(16);
    // Already past it: a player held up by the composer stays there.
    expect(
      insetClearOfControls("bottom-right", 90, card, [bar(728, 800)], view),
    ).toBe(90);
    // A dock further up the screen is no reason to move a bottom player,
    // even one that ends exactly the gap short of it.
    expect(
      insetClearOfControls("bottom-right", 16, card, [bar(502, 574)], view),
    ).toBe(16);
  });

  it("goes past every bar in the way, nearest the edge first", () => {
    // The strip pushes the player into the dock listed before it.
    const dock = bar(488, 560);
    const strip = bar(728, 800);
    expect(
      insetClearOfControls("bottom-right", 16, card, [dock, strip], view),
    ).toBe(800 - 488 + 8);
  });
  it("does not back over the video dock to clear the sidebar strip", () => {
    const panel = { x: 16, width: 440, height: 196 };
    const dock = bar(400, 473);
    const strip = bar(596, 648, 0, 336);
    expect(
      insetClearOfControls("top-left", 302, panel, [dock, strip], {
        width: 1280,
        height: 720,
      }),
    ).toBe(196);
  });

  it("checks where a panel stacked past the window will actually land", () => {
    const panel = { x: 668, width: 340, height: 244 };
    expect(
      insetClearOfControls("top-right", 550, panel, [bar(256, 328)], {
        width: 1024,
        height: 544,
      }),
    ).toBe(4);
  });

  it("stays on the edge's side of a bar when only that side has room", () => {
    expect(
      insetClearOfControls("top-right", 120, card, [bar(260, 332)], {
        width: 1280,
        height: 420,
      }),
    ).toBe(260 - 8 - 202);
    const short = { width: 1280, height: 380 };
    expect(
      insetClearOfControls("bottom-right", 100, card, [bar(30, 102)], short),
    ).toBe(380 - 102 - 8 - 202);
  });

  it("keeps the starting inset when neither side has room", () => {
    const tiny = { width: 1280, height: 300 };
    expect(
      insetClearOfControls("bottom-right", 16, card, [bar(100, 172)], tiny),
    ).toBe(16);
  });

  it("uses the nearest free place towards the middle, then back towards the edge", () => {
    const first = bar(220, 280);
    const last = bar(570, 690);
    expect(
      insetClearOfControls("top-right", 100, card, [last, first], view),
    ).toBe(288);
    expect(
      insetClearOfControls("top-right", 590, card, [last, first], view),
    ).toBe(360);
  });

  it("gives up the gap to fit exactly between two bars", () => {
    const panel = { ...card, height: 40 };
    expect(
      insetClearOfControls("top-right", 15, panel, [bar(0, 27), bar(67, 100)], {
        ...view,
        height: 100,
      }),
    ).toBe(27);
  });

  it("breaks equal coverage ties by staying closest to the starting inset", () => {
    const panel = { ...card, height: 60 };
    expect(
      insetClearOfControls("top-right", 29, panel, [bar(30, 70)], {
        ...view,
        height: 100,
      }),
    ).toBe(40);
  });
});

describe("prefs persistence", () => {
  it("round-trips and rejects junk", () => {
    const fallback = { corner: "bottom-right" as const, minimized: false };
    writeFloatingPrefs("test", {
      corner: "top-left",
      minimized: true,
      width: 400,
    });
    expect(readFloatingPrefs("test", fallback)).toEqual({
      corner: "top-left",
      minimized: true,
      width: 400,
    });
    window.localStorage.setItem(
      "rm:floating:v1:test",
      JSON.stringify({ corner: "middle", minimized: "yes" }),
    );
    expect(readFloatingPrefs("test", fallback)).toEqual({
      ...fallback,
      width: undefined,
    });
    window.localStorage.setItem("rm:floating:v1:test", "{not json");
    expect(readFloatingPrefs("test", fallback)).toEqual(fallback);
  });
});

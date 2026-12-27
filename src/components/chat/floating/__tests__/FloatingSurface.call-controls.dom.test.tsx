// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { VoiceControls } from "@/components/voice/VoiceControls";

import { FloatingSurface } from "../FloatingSurface";

const media = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useMediaQuery", () => ({
  useIsMobile: () => media.phone,
}));
vi.mock("@/components/CameraSettingsModal", () => ({
  CameraSettingsModal: () => null,
}));

const CARD = { width: 340, height: 202 };
/** The compact face a phone shows instead. */
const PILL = { width: 300, height: 58 };
const BUBBLE = { width: 48, height: 48 };
/** The call view's dock at 1280×800, beside the rail and the sidebar. */
const DOCK = {
  top: 728,
  bottom: 800,
  left: 336,
  right: 1280,
  width: 944,
  height: 72,
} as DOMRect;
const NOWHERE = {
  top: 0,
  bottom: 0,
  left: 0,
  right: 0,
  width: 0,
  height: 0,
} as DOMRect;

let dockRect = DOCK;
let composerRect = NOWHERE;
let playerSize = CARD;
let deferSize = false;

interface Watcher {
  targets: Set<Element>;
  report: (target: Element) => void;
}
const watchers = new Set<Watcher>();

beforeAll(() => {
  // Report the card's size for whatever is observed; only the card reads it.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      targets = new Set<Element>();
      constructor(private callback: ResizeObserverCallback) {
        watchers.add(this);
      }
      observe(target: Element) {
        this.targets.add(target);
        if (!deferSize) this.report(target);
      }
      report(target: Element) {
        const size =
          target.getAttribute("data-testid") === "bubble" ? BUBBLE : playerSize;
        this.callback(
          [
            {
              target,
              contentRect: size,
              borderBoxSize: [
                {
                  inlineSize: size.width,
                  blockSize: size.height,
                },
              ],
            } as unknown as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {
        watchers.delete(this);
      }
    },
  );
});

beforeEach(() => {
  window.localStorage.clear();
  dockRect = DOCK;
  composerRect = NOWHERE;
  playerSize = CARD;
  deferSize = false;
  media.phone = false;
  resizeWindow(1280, 800);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.hasAttribute("data-voice-dock")) return dockRect;
      if (this.hasAttribute("data-floating-avoid")) return composerRect;
      return NOWHERE;
    },
  );
});

afterEach(() => {
  cleanup();
  document.querySelector("[data-floating-avoid]")?.remove();
  vi.restoreAllMocks();
});

function resizeWindow(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", {
    value: width,
    configurable: true,
  });
  Object.defineProperty(window, "innerHeight", {
    value: height,
    configurable: true,
  });
}

function mountCard(id: string) {
  return render(
    <FloatingSurface
      id={id}
      label="Now playing"
      testId={id}
      width={{ min: 280, max: 440, default: 340 }}
      bubble={<span>art</span>}
      compact={<p>Night Drive</p>}
      sheet={<p>Full controls</p>}
    >
      <p>Desktop body</p>
    </FloatingSurface>,
  );
}

function renderCard(id: string) {
  mountCard(id);
  return screen.getByTestId(id);
}

function renderDock() {
  const nothing = () => {};
  return render(
    <TooltipProvider>
      <VoiceControls
        hasMicrophone
        isMicOn
        toggleMic={nothing}
        isDeafened={false}
        toggleDeafen={nothing}
        hasCamera
        isCameraOn={false}
        toggleCamera={nothing}
        isScreenSharing={false}
        toggleScreenShare={nothing}
        setIsScreenModalOpen={nothing}
        focusedItem={null}
        setFocusedId={nothing}
        handleLeave={nothing}
        isFullscreen={false}
        toggleFs={nothing}
        fullscreenSupported
        showMembers={false}
        setShowMembers={nothing}
      />
    </TooltipProvider>,
  );
}

async function topOf(root: HTMLElement, y: number, width = CARD.width) {
  await waitFor(() =>
    expect(root.style.transform).toBe(
      `translate3d(${1280 - 16 - width}px, ${y}px, 0)`,
    ),
  );
}

const PARKED = 800 - 16 - CARD.height;
const ABOVE_DOCK = DOCK.top - 8 - CARD.height;

describe("a floating player and the call dock", () => {
  it("gives way when the call view opens under it, and comes back", async () => {
    const card = renderCard("player");
    await topOf(card, PARKED);

    const dock = renderDock();
    await topOf(card, ABOVE_DOCK);

    dock.unmount();
    await topOf(card, PARKED);
  });

  it("keeps a second player above the first, both clear of the dock", async () => {
    renderDock();
    const first = renderCard("first");
    const second = renderCard("second");
    await topOf(first, ABOVE_DOCK);
    await topOf(second, ABOVE_DOCK - 8 - CARD.height);
  });

  it("lifts a second player past a bar it would be stacked into", async () => {
    // Higher up: the first player fits under it, two stacked do not.
    dockRect = { ...DOCK, top: 500, bottom: 572 } as DOMRect;
    renderDock();
    const first = renderCard("first");
    const second = renderCard("second");
    await topOf(first, PARKED);
    await topOf(second, 500 - 8 - CARD.height);
  });
});

describe("a card and a smaller bubble in the same corner", () => {
  function stackPair(corner: "top-right" | "bottom-right") {
    window.localStorage.setItem(
      "rm:floating:v1:first",
      JSON.stringify({ corner }),
    );
    window.localStorage.setItem(
      "rm:floating:v1:bubble",
      JSON.stringify({ corner, minimized: true }),
    );
    renderDock();
    return { first: renderCard("first"), bubble: renderCard("bubble") };
  }

  it("starts the bubble below a tall card that had to move past the bar", async () => {
    playerSize = { width: 340, height: 250 };
    dockRect = band(300, 372, 1280);
    const { first, bubble } = stackPair("top-right");
    await topOf(first, 380);
    await topOf(bubble, 638, BUBBLE.width);
  });

  it("starts the bubble above a card that had to move up past the bar", async () => {
    dockRect = band(590, 662, 1280);
    const { first, bubble } = stackPair("bottom-right");
    await topOf(first, 380);
    await topOf(bubble, 324, BUBBLE.width);
  });

  it("uses the card's width when only its column crosses the bar", async () => {
    playerSize = { width: 340, height: 250 };
    dockRect = band(300, 372, 950);
    const { first, bubble } = stackPair("top-right");
    await topOf(first, 380);
    await topOf(bubble, 638, BUBBLE.width);

    // A width change alone can take the bar out of both players' columns.
    playerSize = { width: 280, height: 250 };
    act(() => {
      for (const watcher of watchers) {
        if (watcher.targets.has(first)) watcher.report(first);
      }
    });
    await topOf(first, 64, 280);
    await topOf(bubble, 322, BUBBLE.width);
  });
});

/** A full-width strip of the window, `top` to `bottom`. */
const band = (top: number, bottom: number, width = 390) =>
  ({
    top,
    bottom,
    left: 0,
    right: width,
    width,
    height: bottom - top,
  }) as DOMRect;

/**
 * Run animation frames by hand, until none is left. A card that keeps
 * re-placing itself never runs out, so "it has stopped" needs no timed wait.
 */
function holdFrames() {
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    pending.set(++id, callback);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((frame) => {
    pending.delete(frame);
  });
  return async function settle() {
    for (let round = 0; pending.size > 0; round++) {
      if (round === 10) throw new Error("the card never settles");
      const due = [...pending.values()];
      pending.clear();
      await act(async () => due.forEach((callback) => callback(0)));
    }
  };
}

const heightIn = (style: string) =>
  Number(/translate3d\([^,]+, (-?[\d.]+)px/.exec(style)?.[1]);

/** Every change along one axis from now on, in order. */
function recordMoves(card: HTMLElement, coordinate = heightIn) {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(card, {
    attributeFilter: ["style"],
    attributeOldValue: true,
  });
  return () => {
    records.push(...observer.takeRecords());
    const heights = [
      ...records.map((record) => record.oldValue ?? ""),
      card.getAttribute("style") ?? "",
    ].map(coordinate);
    return heights.filter((y, i) => i > 0 && y !== heights[i - 1]);
  };
}

describe("how often a floating player moves", () => {
  it("separates a pair that can only fit on the near side of the dock", async () => {
    const settle = holdFrames();
    resizeWindow(1280, 530);
    dockRect = band(256, 328, 1280);
    renderDock();
    for (const id of ["first", "second"]) {
      window.localStorage.setItem(
        "rm:floating:v1:" + id,
        JSON.stringify({ corner: "top-right" }),
      );
      renderCard(id);
      await settle();
    }
    expect(screen.getByTestId("first").style.transform).toBe(
      "translate3d(924px, 46px, 0)",
    );
    expect(screen.getByTestId("second").style.transform).toBe(
      "translate3d(576px, 46px, 0)",
    );
  });

  it.each(["release", "cancel"])(
    "keeps a newly opened dock clear on drag %s",
    async (action) => {
      const settle = holdFrames();
      const card = renderCard("player");
      await settle();
      const pointer = {
        pointerId: 1,
        button: 0,
        pointerType: "touch",
        clientY: 660,
      };
      fireEvent.pointerDown(card, { ...pointer, clientX: 950 });
      fireEvent.pointerMove(card, { ...pointer, clientX: 970 });
      expect(card.hasAttribute("data-dragging")).toBe(true);
      renderDock();
      await settle();
      if (action === "release") fireEvent.pointerUp(card, pointer);
      else fireEvent.pointerCancel(card, pointer);
      await settle();
      expect(heightIn(card.style.transform)).toBe(ABOVE_DOCK);
    },
  );

  it("writes the clear position on the very first placement", async () => {
    const settle = holdFrames();
    resizeWindow(1366, 720);
    dockRect = band(256, 328, 1366);
    renderDock();
    renderCard("bottom");
    await settle();
    window.localStorage.setItem(
      "rm:floating:v1:top",
      JSON.stringify({ corner: "top-right" }),
    );
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, {
      subtree: true,
      attributeFilter: ["style"],
      attributeOldValue: true,
    });
    // The first ResizeObserver delivery can follow the layout read in rAF.
    deferSize = true;
    const top = renderCard("top");
    await settle();
    act(() => {
      for (const watcher of watchers) {
        if (watcher.targets.has(top)) watcher.report(top);
      }
    });
    await settle();
    records.push(...observer.takeRecords());
    observer.disconnect();
    const styles = records.flatMap((r) =>
      r.target === top && r.oldValue ? [r.oldValue] : [],
    );
    styles.push(top.style.transform);
    const written = styles.flatMap(
      (style) => /translate3d\((-?\d+)px/.exec(style)?.[1] ?? [],
    );
    expect(new Set(written)).toEqual(new Set(["662"]));
  });

  it("keeps the compact players in their original columns even if both fit across", async () => {
    const settle = holdFrames();
    media.phone = true;
    playerSize = PILL;
    resizeWindow(700, 280);
    dockRect = band(88, 160, 700);
    renderDock();
    const bottom = renderCard("bottom");
    await settle();
    window.localStorage.setItem(
      "rm:floating:v1:top",
      JSON.stringify({ corner: "top-right" }),
    );
    const top = renderCard("top");
    await settle();
    expect(bottom.style.transform).toBe("translate3d(388px, 210px, 0)");
    expect(top.style.transform).toBe("translate3d(388px, 168px, 0)");
  });

  it.each(["top", "bottom"])(
    "moves the later %s player once per resize and returns when the first closes",
    async (later) => {
      const settle = holdFrames();
      resizeWindow(1366, 768);
      dockRect = band(256, 328, 1366);
      composerRect = band(702, 768, 1366);
      document.body
        .appendChild(document.createElement("div"))
        .setAttribute("data-floating-avoid", "");
      renderDock();
      const saved = JSON.stringify({ corner: "top-right", width: 340 });
      window.localStorage.setItem("rm:floating:v1:top", saved);
      const earlier = later === "top" ? "bottom" : "top";
      const first = mountCard(earlier);
      await settle();
      const next = renderCard(later);
      await settle();
      const x = (style: string) =>
        Number(/translate3d\((-?\d+)px/.exec(style)?.[1]);
      expect(x(screen.getByTestId(earlier).style.transform)).toBe(1010);
      expect(x(next.style.transform)).toBe(662);
      expect(heightIn(screen.getByTestId("top").style.transform)).toBe(336);
      expect(heightIn(screen.getByTestId("bottom").style.transform)).toBe(492);
      const moves = recordMoves(next, x);
      for (const height of [900, 768]) {
        composerRect = band(height - 66, height, 1366);
        resizeWindow(1366, height);
        act(() => {
          window.dispatchEvent(new Event("resize"));
        });
        await settle();
      }
      expect(moves()).toEqual([1010, 662]);
      first.unmount();
      await settle();
      expect(moves()).toEqual([1010, 662, 1010]);
      expect(window.localStorage.getItem("rm:floating:v1:top")).toBe(saved);
      expect(window.localStorage.getItem("rm:floating:v1:bottom")).toBeNull();
    },
  );
  it("moves once when a bar comes under it, and once back when it goes", async () => {
    const settle = holdFrames();
    const card = renderCard("player");
    await settle();
    const moves = recordMoves(card);

    const dock = renderDock();
    await settle();
    expect(moves()).toEqual([ABOVE_DOCK]);

    dock.unmount();
    await settle();
    expect(moves()).toEqual([ABOVE_DOCK, PARKED]);
  });

  it("does not move for a bar it is clear of", async () => {
    const settle = holdFrames();
    dockRect = { ...DOCK, top: 200, bottom: 272 } as DOMRect;
    const card = renderCard("player");
    await settle();
    const moves = recordMoves(card);

    const dock = renderDock();
    await settle();
    dock.unmount();
    await settle();

    expect(moves()).toEqual([]);
  });

  it("watches only what its own moves cannot resize", async () => {
    const settle = holdFrames();
    renderDock();
    const card = renderCard("player");
    await settle();
    const moves = recordMoves(card);

    const dock = document.querySelector("[data-voice-dock]")!;
    const layout = [...watchers].filter(({ targets }) => targets.has(dock));
    expect(layout).toHaveLength(1);
    const watcher = layout[0]!;
    expect(watcher.targets).toContain(dock.parentElement);
    for (const target of watcher.targets) {
      expect(target.contains(card)).toBe(false);
    }

    act(() => watcher.targets.forEach((target) => watcher.report(target)));
    await settle();
    expect(moves()).toEqual([]);
  });
});

describe("a phone window the keyboard has shortened", () => {
  let composer: HTMLElement;

  beforeEach(() => {
    media.phone = true;
    playerSize = PILL;
    composer = document.createElement("div");
    composer.setAttribute("data-floating-avoid", "");
    document.body.appendChild(composer);
  });

  async function park(height: number, dock: DOMRect, input: DOMRect) {
    const settle = holdFrames();
    resizeWindow(390, height);
    dockRect = dock;
    composerRect = input;
    renderDock();
    const card = renderCard("player");
    await settle();
    return { card, settle, y: () => heightIn(card.getAttribute("style")!) };
  }

  it("keeps the pill inside it, above the bar and the composer", async () => {
    const { card, settle, y } = await park(844, band(712, 784), band(784, 844));
    expect(y()).toBe(712 - 8 - PILL.height);
    const moves = recordMoves(card);

    resizeWindow(390, 500);
    dockRect = band(368, 440);
    composerRect = band(440, 500);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    await settle();

    expect(moves()).toEqual([368 - 8 - PILL.height]);
  });

  it("covers the composer rather than the bar when all three do not fit", async () => {
    const { y } = await park(250, band(30, 100), band(140, 250));

    // Under the bar, the only side with room, and so over the composer.
    expect(y()).toBe(100 + 8);
    expect(y() + PILL.height).toBeGreaterThan(140);
  });

  it("sits flush below the bar when the gap would push it offscreen", async () => {
    const { y } = await park(170, band(38, 110), band(110, 170));

    // Both 110 and 112 clear the bar. The former is nearer to the start.
    expect(y()).toBe(110);
  });
});

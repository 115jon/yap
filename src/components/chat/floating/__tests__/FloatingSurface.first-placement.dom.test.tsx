// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { FloatingSurface } from "../FloatingSurface";

// act flushes even passive effects. They may run after paint in a browser.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useEffect: vi.fn(react.useEffect) };
});
vi.mock("@/hooks/useMediaQuery", () => ({ useIsMobile: () => false }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(useEffect).mockReset();
});

function card(id: string) {
  return (
    <FloatingSurface
      key={id}
      id={id}
      label={id}
      testId={id}
      defaultCorner={id === "top" ? "top-right" : "bottom-right"}
      width={{ min: 280, max: 440, default: 340 }}
      compact={null}
      sheet={null}
      bubble={<span />}
    >
      <p>{id}</p>
    </FloatingSurface>
  );
}

it("publishes both measurements before paint and forgets a replaced player", () => {
  vi.stubGlobal("innerWidth", 1366);
  vi.stubGlobal("innerHeight", 350);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    frames.push(callback),
  );
  const readLayout = () =>
    act(() => {
      for (const cb of frames.splice(0)) cb(0);
    });
  const sizes = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      report = () =>
        this.callback(
          [{ contentRect: { width: 340, height: 202 } } as ResizeObserverEntry],
          this,
        );
      observe(target: Element) {
        if (target.hasAttribute("data-floating-surface"))
          sizes.add(this.report);
      }
      unobserve() {}
      disconnect() {
        sizes.delete(this.report);
      }
    },
  );
  const { rerender } = render(
    <>
      {card("bottom")}
      {card("top")}
    </>,
  );
  readLayout();
  const effect = vi.mocked(useEffect).getMockImplementation()!;
  vi.mocked(useEffect).mockImplementation((_, deps) => effect(() => {}, deps));
  act(() => sizes.forEach((report) => report()));
  const transform = (id: string) => screen.getByTestId(id).style.transform;
  expect(transform("bottom")).toBe("translate3d(1010px, 132px, 0)");
  expect(transform("top")).toBe("translate3d(662px, 64px, 0)");

  vi.mocked(useEffect).mockReset();
  rerender(
    <>
      {card("replacement")}
      {card("top")}
    </>,
  );
  readLayout();
  act(() => sizes.forEach((report) => report()));
  expect(transform("top")).toBe("translate3d(1010px, 64px, 0)");
  expect(transform("replacement")).toBe("translate3d(662px, 132px, 0)");
});

import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach } from "vitest";
import { resetUpstreamState } from "@/lib/upstream-guard";

// jsdom has no ResizeObserver. A no-op default keeps components that observe
// their size (sliders, floating surfaces) mounting; tests that need to drive
// resizes install their own stub.
if (
  typeof window !== "undefined" &&
  typeof globalThis.ResizeObserver === "undefined"
) {
  class ResizeObserverStub implements ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverStub;
}

afterEach(() => {
  // Breakers and memos are isolate state; one test's 429 must not block the next.
  resetUpstreamState();
  if (typeof document !== "undefined") {
    cleanup();
  }
});

// The real timer, whatever a test file puts in its place.
const realSetTimeout = globalThis.setTimeout;

// A Radix dialog, popover or menu that is still open when it unmounts gives the
// focus back in a setTimeout(0). After the last test that timer can lose the
// race against the end of the jsdom environment, and it then throws ("parameter
// 1 is not of type 'Event'") outside every test. Timers of the same length fire
// in the order they were set, so one more of them lets it run first.
afterAll(async () => {
  if (typeof document === "undefined") return;
  await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
});

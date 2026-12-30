import { afterAll, afterEach } from "vitest";
import { resetUpstreamState } from "@/lib/upstream-state";

// Vitest runs this setup in every isolated file, including plain Node tests.
let cleanup: (() => void) | undefined;
if (typeof document !== "undefined") {
  await import("@testing-library/jest-dom/vitest");
  cleanup = (await import("@testing-library/react")).cleanup;
}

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
  cleanup?.();
});

// The real timer, whatever a test file puts in its place.
const realSetTimeout = globalThis.setTimeout;

// A Radix dialog, popover or menu that is still open when it unmounts gives the
// focus back in a setTimeout(0). After the last test that timer can lose the
// race against the end of the jsdom environment, and it then throws ("parameter
// 1 is not of type 'Event'") outside every test. Timers of the same length fire
// in the order they were set, so one more of them lets it run first.
//
// The auth client's session store does the same 1 s after its last reader
// unmounts, and throws "window is not defined". It sets this global when it
// starts, so only the files that ran it wait that long.
const authSessionStarted = Symbol.for("better-auth:broadcast-channel");
afterAll(async () => {
  if (typeof document === "undefined") return;
  const delay = authSessionStarted in globalThis ? 1_000 : 0;
  await new Promise<void>((resolve) => realSetTimeout(resolve, delay));
});

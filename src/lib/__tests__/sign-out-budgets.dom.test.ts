// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const browser = vi.hoisted(() => ({ aborted: false }));

/** The browser-session step never answers; only its budget ends it. */
vi.mock("@/lib/kova-sign-out", () => ({
  endKovaBrowserSession: (signal: AbortSignal) =>
    new Promise<void>((_, reject) =>
      signal.addEventListener("abort", () => {
        browser.aborted = true;
        reject(signal.reason);
      }),
    ),
  revokeKovaToken: async () => {},
}));

import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { finishDesktopSignOut } from "@/lib/sign-out-to-sign-in";

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  browser.aborted = false;
  // Loaded before the clock is faked: the sign-out imports it on demand.
  await import("@/lib/sign-out-steps");
  vi.useFakeTimers();
  // The report to Yap never answers either.
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          ),
        ),
    ),
  );
  expect(await acceptExplicitSignIn("session-token-1", "user-1")).toBe(true);
});

afterEach(() => {
  resetAuthStateForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("finishes its own sign-out before the 12 second deadline when every step takes its whole budget", async () => {
  const signOut = vi.fn(() => new Promise<void>(() => {}));
  let finished: boolean | undefined;
  void finishDesktopSignOut(signOut).then((result) => (finished = result));

  await vi.advanceTimersByTimeAsync(11_000);

  expect(fetch).toHaveBeenCalledTimes(1);
  expect(browser.aborted).toBe(true);
  expect(signOut).toHaveBeenCalledWith(false);
  expect(finished).toBe(true);
  expect(readAuthState()).toMatchObject({
    state: "signed-out",
    cause: "signed-out",
  });
});

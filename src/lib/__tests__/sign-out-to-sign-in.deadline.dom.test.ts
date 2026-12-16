// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The steps overrun the deadline (a slow chunk, a stuck step). */
vi.mock("@/lib/sign-out-steps", () => ({
  runSignOutSteps: () =>
    new Promise<void>((resolve) => setTimeout(resolve, 13_000)),
}));

import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { signOutToSignIn } from "@/lib/sign-out-to-sign-in";

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  vi.useFakeTimers();
  expect(await acceptExplicitSignIn("session-token-1", "user-1")).toBe(true);
});

afterEach(() => {
  resetAuthStateForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("goes to sign-in when the deadline finished the sign-out first", async () => {
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });

  signOutToSignIn(vi.fn(async () => {}));
  await vi.advanceTimersByTimeAsync(12_000);
  expect(readAuthState()).toMatchObject({
    state: "signed-out",
    cause: "signed-out",
  });
  expect(replace).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1_000);

  expect(replace).toHaveBeenCalledWith("/sign-in");
});

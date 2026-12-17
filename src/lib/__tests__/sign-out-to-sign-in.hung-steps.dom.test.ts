// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The step module's request hangs (a stalled network). */
vi.mock("@/lib/sign-out-steps", () => new Promise(() => {}));
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));

import { toast } from "@/components/ui/toast";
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
  vi.mocked(toast.error).mockClear();
});

it("goes to sign-in at the deadline when the step module never loads", async () => {
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });

  signOutToSignIn(vi.fn(async () => {}));
  await vi.advanceTimersByTimeAsync(12_000);

  expect(readAuthState()).toMatchObject({
    state: "signed-out",
    cause: "signed-out",
  });
  expect(replace).toHaveBeenCalledWith("/sign-in");
  expect(toast.error).not.toHaveBeenCalled();
});

it("goes to sign-in without a word when another tab finished a sign-out first", async () => {
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  const before = readAuthState()!;
  // Another tab signs out while this one waits for the record.
  vi.stubGlobal("navigator", {
    ...navigator,
    locks: {
      request: <T>(_name: string, _options: LockOptions, callback: () => T) => {
        localStorage.setItem(
          "yap:auth",
          JSON.stringify({
            rev: before.rev + 1,
            nonce: crypto.randomUUID(),
            epoch: before.rev + 1,
            state: "signed-out",
            cause: "signed-out",
          }),
        );
        return Promise.resolve(callback());
      },
    },
  });

  signOutToSignIn(vi.fn(async () => {}));
  await vi.advanceTimersByTimeAsync(0);

  expect(readAuthState()).toMatchObject({ state: "signed-out" });
  expect(replace).toHaveBeenCalledWith("/sign-in");
  expect(toast.error).not.toHaveBeenCalled();
});

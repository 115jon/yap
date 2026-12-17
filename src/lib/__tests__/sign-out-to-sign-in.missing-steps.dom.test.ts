// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The step module won't load: offline, or a deploy removed its chunk. */
vi.mock("@/lib/sign-out-steps", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));

import { toast } from "@/components/ui/toast";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { signOutToSignIn } from "@/lib/sign-out-to-sign-in";

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  expect(await acceptExplicitSignIn("session-token-1", "user-1")).toBe(true);
});

afterEach(() => {
  resetAuthStateForTests();
  vi.unstubAllGlobals();
});

it("still signs out and goes to sign-in when the step module won't load", async () => {
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  const signOut = vi.fn(async () => {});

  signOutToSignIn(signOut);

  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  expect(readAuthState()).toMatchObject({
    state: "signed-out",
    cause: "signed-out",
  });
  expect(toast.error).not.toHaveBeenCalled();
});

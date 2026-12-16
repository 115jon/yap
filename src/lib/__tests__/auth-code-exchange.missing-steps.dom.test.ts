// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";

/** The step module won't load: offline, or a deploy removed its chunk. */
vi.mock("@/lib/sign-out-steps", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});

import { persistKovaToken } from "@/lib/auth-code-exchange";
import { resetAuthStateForTests } from "@/lib/auth-state";

afterEach(() => {
  resetAuthStateForTests();
});

it("lets an unaccepted exchange's session go quietly when the step module won't load", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    // No exchange is waiting for this answer: its session is revoked.
    expect(
      await persistKovaToken("session-token-1", { kind: "exchange" }),
    ).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  expect(unhandled).toEqual([]);
});

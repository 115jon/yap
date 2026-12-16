// @vitest-environment jsdom

import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_verified",
  getKovaAuthUrl: () => "https://auth.test",
}));

import {
  noteVerifiedAppSession,
  resetAppSessionRecoveryForTests,
} from "@/lib/app-session-recovery";
import {
  readAuthState,
  resetAuthStateForTests,
  transition,
} from "@/lib/auth-state";

beforeEach(() => {
  localStorage.clear();
  resetAuthStateForTests();
  resetAppSessionRecoveryForTests();
});

it("keeps the recorded expiry and outbound attempt when it names the user", async () => {
  const expiresAt = Date.now() + 3_600_000;
  const attempt = { rev: 1, startedAt: Date.now(), state: "st1" };
  expect(
    (
      await transition(0, {
        state: "signed-in",
        token: "tok_live",
        expiresAt,
        attempt,
      })
    ).ok,
  ).toBe(true);

  await noteVerifiedAppSession("tok_live", "user-1");

  expect(readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_live",
    userId: "user-1",
    expiresAt,
    attempt,
  });
});

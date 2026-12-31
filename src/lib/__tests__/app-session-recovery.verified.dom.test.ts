// @vitest-environment jsdom

import { beforeEach, expect, it, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/console-logger", () => ({
  clog: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));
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
  warn.mockClear();
});

it("keeps the recorded expiry when it names the user", async () => {
  const expiresAt = Date.now() + 3_600_000;
  // Only a bearer an earlier release stored is unnamed.
  localStorage.setItem(
    "yap:auth",
    JSON.stringify({
      rev: 1,
      nonce: "unnamed",
      epoch: 1,
      state: "signed-in",
      token: "tok_live",
      expiresAt,
    }),
  );

  await noteVerifiedAppSession("tok_live", "user-1");

  expect(readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_live",
    userId: "user-1",
    expiresAt,
  });
});

it("keeps the named account, and says so without ids or tokens, when the same bearer is verified as another account", async () => {
  expect(
    (
      await transition(0, {
        state: "signed-in",
        token: "tok_live",
        userId: "user-1",
      })
    ).ok,
  ).toBe(true);

  await noteVerifiedAppSession("tok_live", "user-2");

  expect(readAuthState()).toMatchObject({
    token: "tok_live",
    userId: "user-1",
  });
  expect(warn).toHaveBeenCalledTimes(1);
  const logged = JSON.stringify(warn.mock.calls);
  expect(logged).not.toMatch(/tok_live|user-1|user-2/);
});

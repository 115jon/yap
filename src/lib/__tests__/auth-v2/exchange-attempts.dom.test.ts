// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "./two-tabs";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_attempts",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_attempts",
  }),
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform")>()),
  apiUrl: (path: string) => `https://meet.test${path}`,
}));

import {
  beginAuthCodeExchangeForTests,
  beginKovaAttempt,
  getAuthExchangeStatus,
  persistKovaToken,
  resetAuthCodeExchangeForTests,
} from "@/lib/auth-code-exchange";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import {
  acceptExplicitSignIn,
  getStoredKovaAuthSessionToken,
} from "@/lib/desktop-auth";
import { finishDesktopSignOut } from "@/lib/sign-out-to-sign-in";

const fetchMock = vi.fn(
  async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}),
);

/** Bearers sent to the auth service's sign-out. */
function revoked() {
  return fetchMock.mock.calls.flatMap(([input, init]) => {
    const request = input instanceof Request ? input : null;
    const url = request?.url ?? String(input);
    if (!url.startsWith("https://auth.test/") || !url.endsWith("/sign-out"))
      return [];
    const bearer = new Headers(init?.headers ?? request?.headers)
      .get("Authorization")
      ?.replace(/^Bearer /, "");
    return bearer ? [bearer] : [];
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
  resetAuthCodeExchangeForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  resetAuthCodeExchangeForTests();
  vi.unstubAllGlobals();
});

it("refuses an outbound sign-in attempt while a sign-out is finishing, so the sign-out completes", async () => {
  expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
  const sdkSignOut = deferred<void>();
  const started = deferred<void>();
  const finished = finishDesktopSignOut(() => {
    started.resolve();
    return sdkSignOut.promise;
  });
  await started.promise;
  expect(readAuthState()?.state).toBe("signing-out");

  expect(await beginKovaAttempt("outbound", "st1")).toBe(false);
  sdkSignOut.resolve();

  expect(await finished).toBe(true);
  expect(readAuthState()).toMatchObject({ state: "signed-out" });
  expect(readAuthState()?.attempt).toBeUndefined();
});

// Through the SDK a newer account aborts the exchange's signal first, so the
// SDK drops the answer itself; auth-code-exchange.sdk.dom.test.tsx covers the
// revoke the SDK does reach. This pins persist's own guard.
it("persist turns down and revokes an exchange answer that arrives under a newer account", async () => {
  expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(AbortSignal);
  beginAuthCodeExchangeForTests();
  const owner = await beginKovaAttempt("exchange", "st1");
  expect(owner).toBeInstanceOf(AbortSignal);
  expect(await acceptExplicitSignIn("tok_other", "user-2")).toBe(true);

  expect(
    await persistKovaToken("tok_stale", {
      kind: "exchange",
      signal: owner as AbortSignal,
    }),
  ).toBe(false);

  // The newer sign-in settled this return when it landed: it is the outcome.
  expect(getAuthExchangeStatus()).toBe("succeeded");
  expect(getStoredKovaAuthSessionToken()).toBe("tok_other");
  await vi.waitFor(() => expect(revoked()).toEqual(["tok_stale"]));
});

it("never revokes the session the record holds", async () => {
  expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(AbortSignal);
  beginAuthCodeExchangeForTests();
  const owner = await beginKovaAttempt("exchange", "st1");
  expect(await acceptExplicitSignIn("tok_same", "user-1")).toBe(true);

  expect(
    await persistKovaToken("tok_same", {
      kind: "exchange",
      signal: owner as AbortSignal,
    }),
  ).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(revoked()).toEqual([]);
});

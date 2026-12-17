// @vitest-environment jsdom

import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_blank_token";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_blank_token",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_blank_token",
  }),
}));

import { AppAuthProvider } from "@/lib/app-auth-provider";
import {
  beginAuthCodeExchangeForTests,
  beginKovaAttempt,
  getAuthExchangeStatus,
  persistKovaToken,
  resetAuthCodeExchangeForTests,
} from "@/lib/auth-code-exchange";
import {
  authStorageUnavailable,
  readAuthState,
  resetAuthStateForTests,
  transition,
} from "@/lib/auth-state";
import {
  acceptExplicitSignIn,
  getStoredKovaAuthSessionToken,
} from "@/lib/desktop-auth";

/** What the SDK's mint and code exchange answer with. */
let issued: unknown;

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === MINT_URL || url.endsWith("/exchange-code"))
    return Response.json({ sessionToken: issued });
  return Response.json(null, { status: 404 });
});

const calls = (suffix: string) =>
  fetchMock.mock.calls.filter(([input]) =>
    String(input instanceof Request ? input.url : input).endsWith(suffix),
  );

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
  resetAuthCodeExchangeForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  resetAuthCodeExchangeForTests();
  vi.unstubAllGlobals();
});

function expectNoCredential() {
  expect(getStoredKovaAuthSessionToken()).toBeNull();
  expect(readAuthState()?.state).not.toBe("signed-in");
  expect(authStorageUnavailable()).toBe(false);
}

const blanks = [null, "", "   "] as const;

describe("a blank credential", () => {
  it.each(blanks)(
    "is refused by the transition and the explicit sign-in (%j)",
    async (blank) => {
      const token = blank as unknown as string;
      expect((await transition(0, { state: "signed-in", token })).ok).toBe(
        false,
      );
      expect(await acceptExplicitSignIn(token, "user-1")).toBe(false);
      const owner = await beginKovaAttempt("credentials");
      expect(owner).toBeInstanceOf(AbortSignal);
      expect(
        await persistKovaToken(token, {
          kind: "credentials",
          signal: owner as AbortSignal,
        }),
      ).toBe(false);
      expectNoCredential();
    },
  );

  it.each(blanks)(
    "from the SDK's mint never reaches the auth record (%j)",
    async (blank) => {
      issued = blank;
      render(
        <AppAuthProvider>
          <span />
        </AppAuthProvider>,
      );

      await waitFor(() => expect(calls("/session-token")).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expectNoCredential();
    },
  );

  it.each(blanks)(
    "from the code exchange never reaches the auth record (%j)",
    async (blank) => {
      issued = blank;
      localStorage.setItem(
        `kova-auth:${PK}:pending-states`,
        JSON.stringify([{ state: "st1", createdAt: Date.now() }]),
      );
      expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(
        AbortSignal,
      );
      window.history.replaceState(
        {},
        "",
        "/sign-in?redirect_url=%2Fchat&kova_auth_code=code1&state=st1",
      );
      beginAuthCodeExchangeForTests();
      render(
        <AppAuthProvider>
          <span />
        </AppAuthProvider>,
      );

      await waitFor(() => expect(calls("/exchange-code")).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expectNoCredential();
      expect(getAuthExchangeStatus()).not.toBe("succeeded");
    },
  );
});

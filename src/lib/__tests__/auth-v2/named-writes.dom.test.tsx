// @vitest-environment jsdom

/**
 * Every signed-in record names its account, so a view can always tell whose
 * it is without asking the server. The one exception is an older build's
 * bearer taken over at start, while no record exists.
 */

import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_named_writes";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_named_writes",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_named_writes",
  }),
}));

import { AppAuthProvider } from "@/lib/app-auth-provider";
import { noteVerifiedAppSession } from "@/lib/app-session-recovery";
import {
  beginAuthCodeExchangeForTests,
  beginKovaAttempt,
  getAuthExchangeStatus,
  persistKovaToken,
  resetAuthCodeExchangeForTests,
} from "@/lib/auth-code-exchange";
import {
  accountSignal,
  readAuthState,
  resetAuthStateForTests,
  transition,
} from "@/lib/auth-state";
import {
  acceptExplicitSignIn,
  getStoredKovaAuthSessionToken,
  initializeDesktopAuth,
} from "@/lib/desktop-auth";

/** What the SDK's mint and code exchange answer with. */
type KovaSessionAnswer = {
  sessionToken?: string;
  userId?: string;
  expiresAt?: string;
};
let answer: KovaSessionAnswer = {};

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("/session-token") || url.endsWith("/exchange-code"))
    return Response.json(answer);
  return Response.json(null, { status: 404 });
});

const calls = (suffix: string) =>
  fetchMock.mock.calls.filter(([input]) =>
    String(input instanceof Request ? input.url : input).endsWith(suffix),
  );

const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

beforeEach(() => {
  warn.mockClear();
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

function startExchange() {
  localStorage.setItem(
    `kova-auth:${PK}:pending-states`,
    JSON.stringify([{ state: "st1", createdAt: Date.now() }]),
  );
  window.history.replaceState(
    {},
    "",
    "/sign-in?redirect_url=%2Fchat&kova_auth_code=code1&state=st1",
  );
  beginAuthCodeExchangeForTests();
}

/**
 * One line says an answer couldn't name its account: what answered and how,
 * never the token, the answer or an id.
 */
function expectWarnedOnly(endpoint: string) {
  const lines = warn.mock.calls
    .map((call) => JSON.stringify(call))
    .filter((line) => line.includes("did not name the account"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(endpoint);
  expect(lines[0]).toContain("2xx");
  expect(lines[0]).not.toMatch(/tok_|user-|sessionToken/);
}

describe("a signed-in write", () => {
  it("is refused when it doesn't name its account", async () => {
    expect(
      (await transition(0, { state: "signed-in", token: "tok_a" })).ok,
    ).toBe(false);
    expect(readAuthState()).toBeNull();

    const owner = await beginKovaAttempt("credentials");
    expect(
      await persistKovaToken("tok_a", {
        kind: "credentials",
        signal: owner as AbortSignal,
      }),
    ).toBe(false);
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    expect(getAuthExchangeStatus()).toBe("failed");
    expectWarnedOnly("session-token");
  });

  it("from the SDK's mint is refused without the account's id", async () => {
    answer = { sessionToken: "tok_minted" };
    render(
      <AppAuthProvider>
        <span />
      </AppAuthProvider>,
    );

    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    expect(calls("/session-token")).toHaveLength(1);
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    expectWarnedOnly("session-token");
  });

  it("from the code exchange is refused without the account's id", async () => {
    answer = { sessionToken: "tok_exchanged" };
    expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(
      AbortSignal,
    );
    startExchange();
    render(
      <AppAuthProvider>
        <span />
      </AppAuthProvider>,
    );

    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    expect(calls("/exchange-code")).toHaveLength(1);
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    expectWarnedOnly("exchange-code");
  });

  it("from the code exchange names its account", async () => {
    answer = {
      sessionToken: "tok_exchanged",
      userId: "user-1",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(
      AbortSignal,
    );
    startExchange();
    render(
      <AppAuthProvider>
        <span />
      </AppAuthProvider>,
    );

    await waitFor(() =>
      expect(readAuthState()).toMatchObject({
        state: "signed-in",
        token: "tok_exchanged",
        userId: "user-1",
      }),
    );
  });

  it("takes an older build's bearer over at start without a name, only while no record exists", async () => {
    localStorage.setItem(`kova-auth:${PK}:session-token`, "tok_legacy");

    initializeDesktopAuth();

    await waitFor(() =>
      expect(readAuthState()).toMatchObject({
        state: "signed-in",
        token: "tok_legacy",
      }),
    );
    expect(readAuthState()?.userId).toBeUndefined();
  });
});

describe("a sign-in sent out over an older build's bearer", () => {
  it("is recorded over a bearer taken over at start and not named yet", async () => {
    localStorage.setItem(`kova-auth:${PK}:session-token`, "tok_legacy");
    initializeDesktopAuth();
    await waitFor(() =>
      expect(readAuthState()).toMatchObject({ token: "tok_legacy" }),
    );

    expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(
      AbortSignal,
    );
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_legacy",
      attempt: { state: "st1" },
    });
    expect(readAuthState()?.userId).toBeUndefined();
  });

  it("is recorded while only an older build's slot holds the bearer", async () => {
    localStorage.setItem(`kova-auth:${PK}:session-token`, "tok_legacy");

    expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(
      AbortSignal,
    );
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_legacy",
      attempt: { state: "st1" },
    });
  });

  it("can't bring in another unnamed bearer once a record exists", async () => {
    expect(await acceptExplicitSignIn("tok_a", "user-1")).toBe(true);

    const adopted = await transition(
      readAuthState()!.rev,
      { state: "signed-in", token: "tok_other" },
      { legacyAdoption: true },
    );

    expect(adopted.ok).toBe(false);
    expect(readAuthState()).toMatchObject({ token: "tok_a", userId: "user-1" });
  });
});

describe("one bearer", () => {
  it("is never named as another account", async () => {
    expect(await acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
    const owner = accountSignal();

    const renamed = await transition(readAuthState()!.rev, {
      state: "signed-in",
      token: "tok_a",
      userId: "user-2",
    });
    await noteVerifiedAppSession("tok_a", "user-2");

    expect(renamed.ok).toBe(false);
    expect(readAuthState()).toMatchObject({ token: "tok_a", userId: "user-1" });
    expect(owner.aborted).toBe(false);
  });
});

describe("the same account", () => {
  it("keeps its generation, and its account signal, through a new named bearer", async () => {
    expect(await acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
    const owner = accountSignal();
    const epoch = readAuthState()!.epoch;

    const renewed = await transition(readAuthState()!.rev, {
      state: "signed-in",
      token: "tok_a2",
      userId: "user-1",
      expiresAt: Date.now() + 3_600_000,
    });

    expect(renewed.ok).toBe(true);
    expect(readAuthState()?.epoch).toBe(epoch);
    expect(owner.aborted).toBe(false);
  });

  it("signing in again starts the sign-in time again", async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
    try {
      expect(await acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
      const first = readAuthState()!.at;
      vi.setSystemTime(1_060_000);

      expect(await acceptExplicitSignIn("tok_a2", "user-1")).toBe(true);

      expect(first).toBe(1_000_000);
      expect(readAuthState()?.at).toBe(1_060_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

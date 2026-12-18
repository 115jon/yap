// @vitest-environment jsdom

/**
 * A sign-in in this browser that switches accounts (A then B) ends A's
 * session: @kova/react reads the bearer it holds before Yap persists the new
 * one, then asks the auth service to revoke it as superseded (Bearer B, body
 * `{ previous: A }`). The service ends A only if it is a live session of
 * another user, so a renewal of the same account ends nothing.
 *
 * Yap ends sessions too: a bearer the record refused (`revokeStale`) and the
 * current one at sign-out. These pin that the two never aim at the same
 * bearer and that the bearer the record holds is never the one revoked.
 *
 * Boots the app's real auth provider over the real SDK; only the network (a
 * small model of the auth service's sessions) is faked.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_switch_revoke";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;
const REVOKE_URL = `https://auth.test/api/pub/apps/${PK}/revoke-session`;
const SUPERSEDED_URL = `https://auth.test/api/pub/apps/${PK}/revoke-superseded`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_switch_revoke",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_switch_revoke",
  }),
}));

import { useAppSessionRecovery } from "@/hooks/useAppSessionRecovery";
import { AppAuthProvider } from "@/lib/app-auth-provider";
import {
  noteVerifiedAppSession,
  recoverAppSession,
  resetAppSessionRecoveryForTests,
} from "@/lib/app-session-recovery";
import {
  beginAuthCodeExchangeForTests,
  beginKovaAttempt,
  getAuthExchangeStatus,
  resetAuthCodeExchangeForTests,
} from "@/lib/auth-code-exchange";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import {
  acceptExplicitSignIn,
  getStoredKovaAuthSessionToken,
} from "@/lib/desktop-auth";
import { finishDesktopSignOut } from "@/lib/sign-out-to-sign-in";
import { useAuth } from "@kova/react";

/** The accounts behind the bearers the auth service knows. */
const accounts = new Map([
  ["tok_a", "user-a"],
  ["tok_a2", "user-a"],
  ["tok_b", "user-b"],
  ["tok_c", "user-c"],
]);
/** Sessions the service still treats as live. */
let live = new Set<string>();
/** Sessions the service ended, in order. */
let ended: string[] = [];
/** Every request that asked the service to end a bearer, by that bearer. */
let aimedAt: string[] = [];

function end(token: string | null) {
  if (!token) return;
  aimedAt.push(token);
  if (live.delete(token)) ended.push(token);
}

/** What the code exchange answers once released. */
let exchangeAnswer = { sessionToken: "tok_b", userId: "user-b" };
let releaseExchange: () => void = () => {};
let mintAnswer: () => Response = () => Response.json({}, { status: 401 });
/** The session lookup never answers: the SDK can't name the held account. */
let lookupHangs = false;
let hungLookups: Array<() => void> = [];

function urlOf(input: RequestInfo | URL) {
  return String(input instanceof Request ? input.url : input);
}

function bearerOf(input: RequestInfo | URL, init?: RequestInit) {
  const headers =
    input instanceof Request ? input.headers : new Headers(init?.headers);
  return headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
}

function bodyOf(init?: RequestInit) {
  return JSON.parse(String(init?.body ?? "null")) as {
    previous?: string;
  } | null;
}

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (url.endsWith("/exchange-code")) {
      await new Promise<void>((resolve) => {
        releaseExchange = resolve;
      });
      return Response.json(exchangeAnswer);
    }
    if (url === MINT_URL) return mintAnswer();
    if (url === SUPERSEDED_URL) {
      // The service's rule: the caller holds a live session, and `previous`
      // is a live session of a different user.
      const token = bearerOf(input, init);
      const previous = bodyOf(init)?.previous ?? null;
      if (!token || !live.has(token) || !previous || !live.has(previous))
        return Response.json({ result: "not_found" });
      if (accounts.get(previous) === accounts.get(token))
        return Response.json({ result: "same_user" });
      end(previous);
      return Response.json({ result: "revoked" });
    }
    if (url === REVOKE_URL || url.endsWith("/api/auth/sign-out")) {
      end(bearerOf(input, init));
      return Response.json({ ok: true });
    }
    if (url.includes("/api/auth/get-session")) {
      if (lookupHangs)
        return new Promise<Response>((resolve) => {
          hungLookups.push(() => resolve(Response.json(null)));
        });
      const token = bearerOf(input, init);
      const userId = token && live.has(token) ? accounts.get(token) : undefined;
      return userId
        ? Response.json({
            session: { id: `s-${token}`, token, userId },
            user: { id: userId, name: "Bench", email: "bench@test" },
          })
        : Response.json(null);
    }
    return Response.json(null, { status: 404 });
  },
);

/** The SDK's superseded-session requests: [new bearer, previous]. */
function supersededCalls() {
  return fetchMock.mock.calls.flatMap(([input, init]) =>
    urlOf(input) === SUPERSEDED_URL
      ? [[bearerOf(input, init), bodyOf(init)?.previous ?? null]]
      : [],
  );
}

function exchangeCalls() {
  return fetchMock.mock.calls.filter(([input]) =>
    urlOf(input).endsWith("/exchange-code"),
  );
}

/** The SDK's sign-out, as the user menu gets it. */
const sdkSignOut = {
  current: async (_callbackURL?: string | false): Promise<void> => {},
};

function Probe() {
  useAppSessionRecovery();
  const { isLoaded, userId, signOut } = useAuth();
  useEffect(() => {
    sdkSignOut.current = signOut as typeof sdkSignOut.current;
  }, [signOut]);
  return (
    <output data-testid="probe">{isLoaded ? (userId ?? "none") : "…"}</output>
  );
}

/** The SDK's own record of the states it sent out. */
function sentStates(...states: string[]) {
  localStorage.setItem(
    `kova-auth:${PK}:pending-states`,
    JSON.stringify(states.map((state) => ({ state, createdAt: Date.now() }))),
  );
}

/**
 * Signed in as `token`, the tab leaves for the provider and comes back with a
 * code. Resolves once the exchange is out and, unless the lookup hangs, the
 * SDK has heard who holds `token`.
 */
async function switchFrom(token: string, userId: string) {
  expect(await acceptExplicitSignIn(token, userId)).toBe(true);
  sentStates("st1");
  expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(AbortSignal);
  window.history.replaceState(
    {},
    "",
    "/sign-in?redirect_url=%2Fchat&kova_auth_code=code1&state=st1",
  );
  beginAuthCodeExchangeForTests();
  render(
    <AppAuthProvider>
      <Probe />
    </AppAuthProvider>,
  );
  if (!lookupHangs)
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent(userId),
    );
  await waitFor(() => expect(exchangeCalls()).toHaveLength(1));
}

/** Lets the keepalive revoke and the record's writes settle. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
  resetAppSessionRecoveryForTests();
  resetAuthCodeExchangeForTests();
  live = new Set(accounts.keys());
  ended = [];
  aimedAt = [];
  lookupHangs = false;
  exchangeAnswer = { sessionToken: "tok_b", userId: "user-b" };
  mintAnswer = () => Response.json({}, { status: 401 });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  for (const answer of hungLookups) answer();
  hungLookups = [];
  resetAuthCodeExchangeForTests();
  vi.unstubAllGlobals();
});

describe("a sign-in that switches accounts", () => {
  it("ends the replaced account's session once, even before the SDK knows whose it was", async () => {
    lookupHangs = true;
    await switchFrom("tok_a", "user-a");

    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    await settle();

    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_b",
      userId: "user-b",
    });
    expect(supersededCalls()).toEqual([["tok_b", "tok_a"]]);
    expect(ended).toEqual(["tok_a"]);
  });

  it("never ends the bearer the record holds, and Yap's own revoke stays off the switch", async () => {
    await switchFrom("tok_a", "user-a");

    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    await settle();

    expect(getStoredKovaAuthSessionToken()).toBe("tok_b");
    expect(supersededCalls()).toEqual([["tok_b", "tok_a"]]);
    // Only the superseded request aimed at anything: A, once.
    expect(aimedAt).toEqual(["tok_a"]);
    expect(live.has("tok_b")).toBe(true);
  });

  it("then a sign-out ends only the new account's session: nothing aims at A again", async () => {
    await switchFrom("tok_a", "user-a");
    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    await settle();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("user-b"),
    );

    await act(async () => {
      expect(await finishDesktopSignOut(sdkSignOut.current)).toBe(true);
    });
    await settle();

    expect(readAuthState()?.state).toBe("signed-out");
    expect(ended).toEqual(["tok_a", "tok_b"]);
    expect(aimedAt.filter((token) => token === "tok_a")).toEqual(["tok_a"]);
    expect(supersededCalls()).toHaveLength(1);
  });

  it("ends nothing current when the record moved to another account meanwhile", async () => {
    await switchFrom("tok_a", "user-a");
    // Another tab signs in as C while this tab's exchange is out.
    expect(await acceptExplicitSignIn("tok_c", "user-c")).toBe(true);

    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    await settle();

    // The SDK drops the superseded answer before persisting it, so it
    // adopts nothing and asks to end nothing; C, the current bearer, lives.
    expect(getStoredKovaAuthSessionToken()).toBe("tok_c");
    expect(supersededCalls()).toEqual([]);
    expect(live.has("tok_c")).toBe(true);
    expect(new Set(aimedAt).size).toBe(aimedAt.length);
  });
});

describe("a renewal of the same account", () => {
  it("ends nothing when a sign-in returns a new bearer for the same account", async () => {
    exchangeAnswer = { sessionToken: "tok_a2", userId: "user-a" };
    await switchFrom("tok_a", "user-a");

    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    await settle();

    expect(getStoredKovaAuthSessionToken()).toBe("tok_a2");
    // The SDK asks; the service sees the same user and keeps A.
    expect(supersededCalls()).toEqual([["tok_a2", "tok_a"]]);
    expect(ended).toEqual([]);
  });

  it("ends nothing when the expiry is renewed or a recovery mints a new bearer", async () => {
    expect(await acceptExplicitSignIn("tok_a", "user-a")).toBe(true);
    render(
      <AppAuthProvider>
        <Probe />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("user-a"),
    );

    await act(async () => {
      await noteVerifiedAppSession("tok_a", "user-a", Date.now() + 3_600_000);
    });
    mintAnswer = () =>
      Response.json({
        sessionToken: "tok_a2",
        userId: "user-a",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    await act(async () => {
      expect(await recoverAppSession("tok_a")).toBe("tok_a2");
    });
    await settle();

    expect(getStoredKovaAuthSessionToken()).toBe("tok_a2");
    expect(supersededCalls()).toEqual([]);
    expect(aimedAt).toEqual([]);
  });
});

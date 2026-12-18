// @vitest-environment jsdom

/**
 * @kova/react 1.7.0 is meant to end the replaced account's session when a
 * sign-in in this browser switches accounts (A then B: A's bearer is
 * revoked). Yap ends sessions too: a bearer the record refused
 * (`revokeStale`) and the current one at sign-out. These pin that the two
 * never aim at the same bearer, that a renewal of the same account ends
 * nothing, and that the bearer the record holds is never the one revoked.
 *
 * Boots the app's real auth provider over the real SDK; only the network is
 * faked.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_switch_revoke";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;
const REVOKE_URL = `https://auth.test/api/pub/apps/${PK}/revoke-session`;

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
import { useAuth } from "@kova/react";

/** The accounts behind the bearers the auth service knows. */
const accounts = new Map([
  ["tok_a", "user-a"],
  ["tok_a2", "user-a"],
  ["tok_b", "user-b"],
  ["tok_c", "user-c"],
]);

/** What the code exchange answers once released. */
let exchangeAnswer = { sessionToken: "tok_b", userId: "user-b" };
let releaseExchange: () => void = () => {};
let mintAnswer: () => Response = () => Response.json({}, { status: 401 });

function urlOf(input: RequestInfo | URL) {
  return String(input instanceof Request ? input.url : input);
}

function bearerOf(input: RequestInfo | URL, init?: RequestInit) {
  const headers =
    input instanceof Request ? input.headers : new Headers(init?.headers);
  return headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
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
    if (url === REVOKE_URL) return Response.json({ ok: true });
    if (url.includes("/api/auth/get-session")) {
      const token = bearerOf(input, init);
      const userId = token ? accounts.get(token) : undefined;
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

/** Bearers the SDK ended (1.7.0's switch revoke). */
function sdkRevoked() {
  return fetchMock.mock.calls.flatMap(([input, init]) =>
    urlOf(input) === REVOKE_URL ? [bearerOf(input, init)] : [],
  );
}

/** Bearers Yap ended itself (a refused answer, or a sign-out). */
function appRevoked() {
  return fetchMock.mock.calls.flatMap(([input, init]) =>
    urlOf(input).endsWith("/api/auth/sign-out") ? [bearerOf(input, init)] : [],
  );
}

function exchangeCalls() {
  return fetchMock.mock.calls.filter(([input]) =>
    urlOf(input).endsWith("/exchange-code"),
  );
}

function Probe() {
  useAppSessionRecovery();
  const { isLoaded, userId } = useAuth();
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
 * code. Resolves once the SDK has heard who holds `token` and the exchange is
 * out.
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
  exchangeAnswer = { sessionToken: "tok_b", userId: "user-b" };
  mintAnswer = () => Response.json({}, { status: 401 });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  resetAuthCodeExchangeForTests();
  vi.unstubAllGlobals();
});

describe("a sign-in that switches accounts", () => {
  it("lands on the new account and never ends the bearer the record holds", async () => {
    await switchFrom("tok_a", "user-a");

    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    await settle();

    expect(getStoredKovaAuthSessionToken()).toBe("tok_b");
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_b",
      userId: "user-b",
    });
    expect(sdkRevoked()).not.toContain("tok_b");
    // Yap's own revoke stays off an accepted switch: it ends only bearers
    // the record refused, so A is never ended twice.
    expect(appRevoked()).toEqual([]);
  });

  // Known gap in 1.7.0: the SDK reads the bearer it holds only after the
  // app's persist resolves. Yap's persist writes the record first, and the
  // record hands the SDK the new bearer with no account named, so the SDK
  // sees no replaced account and ends nothing. Turn this into a plain `it`
  // once the SDK captures the held bearer before persisting.
  it.fails("ends the replaced account's session", async () => {
    await switchFrom("tok_a", "user-a");

    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    await settle();

    expect(sdkRevoked()).toEqual(["tok_a"]);
  });

  it("ends nothing current when the record moved to another account meanwhile", async () => {
    await switchFrom("tok_a", "user-a");
    // Another tab signs in as C while this tab's exchange is out.
    expect(await acceptExplicitSignIn("tok_c", "user-c")).toBe(true);

    await act(async () => releaseExchange());
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    await settle();

    // The SDK drops the superseded answer before persisting it, so it
    // adopts nothing and ends nothing; C, the current bearer, is untouched.
    expect(getStoredKovaAuthSessionToken()).toBe("tok_c");
    expect(sdkRevoked()).toEqual([]);
    expect(appRevoked()).not.toContain("tok_c");
    const ended = [...sdkRevoked(), ...appRevoked()];
    expect(new Set(ended).size).toBe(ended.length);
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
    expect(sdkRevoked()).toEqual([]);
    expect(appRevoked()).toEqual([]);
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
    expect(sdkRevoked()).toEqual([]);
    expect(appRevoked()).toEqual([]);
  });
});

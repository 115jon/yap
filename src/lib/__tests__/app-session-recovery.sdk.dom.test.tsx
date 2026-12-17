// @vitest-environment jsdom

/**
 * The production incident end to end at the SDK boundary (2026-11-01): the
 * stored app token was revoked server-side while the Kova cookie session
 * lived on. The tab woke, the SDK refetched get-session with the dead bearer
 * and got 200 null, so useAuth() went signed out, the chat gateway lost its
 * user id and stopped, and the SDK never minted a new token (it only mints
 * when it holds none). The strip said "Reconnecting" for 41 minutes.
 *
 * Boots the app's real auth provider (the root layout's wiring,
 * src/routes/__root.tsx); only the network is faked.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_sdk_recovery";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_sdk_recovery",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_sdk_recovery",
  }),
}));

import { GatewayConnectionBanner } from "@/components/chat/ConnectionBanner";
import { useAppSessionRecovery } from "@/hooks/useAppSessionRecovery";
import { AppAuthProvider } from "@/lib/app-auth-provider";
import {
  getAppSessionState,
  getSignedOutCause,
  resetAppSessionRecoveryForTests,
} from "@/lib/app-session-recovery";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import {
  acceptExplicitSignIn,
  getStoredKovaAuthSessionToken,
} from "@/lib/desktop-auth";
import { useChatStore } from "@/stores/chat-store";
import { useAuth } from "@kova/react";

function Bridge() {
  useAppSessionRecovery();
  return null;
}

function WhoAmI() {
  const { isLoaded, userId } = useAuth();
  return (
    <output data-testid="who">{isLoaded ? (userId ?? "none") : "…"}</output>
  );
}

/** RootComponent's provider wiring, plus the session recovery bridge. */
function RootShell({ children }: { children?: React.ReactNode }) {
  return (
    <AppAuthProvider>
      <Bridge />
      <WhoAmI />
      {children}
    </AppAuthProvider>
  );
}

/** What Kova's session-token mint answers (cookie session or not). */
let mint: () => Response;

function bearerOf(input: RequestInfo | URL, init?: RequestInit) {
  const headers =
    input instanceof Request ? input.headers : new Headers(init?.headers);
  return headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
}

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === MINT_URL) return mint();
    if (url.includes("/api/auth/get-session")) {
      // Kova answers 200 null for a bearer it no longer knows.
      return bearerOf(input, init) === "tok_fresh"
        ? Response.json({
            session: { id: "s1", token: "tok_fresh", userId: "user-1" },
            user: { id: "user-1", name: "Jon", email: "jon@test" },
          })
        : Response.json(null);
    }
    return Response.json(null, { status: 404 });
  },
);

function mintCalls() {
  return fetchMock.mock.calls.filter(
    ([input]) =>
      String(input instanceof Request ? input.url : input) === MINT_URL,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
  resetAppSessionRecoveryForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The tab holds an app token that Kova has since revoked. */
async function holdRevokedToken() {
  expect(await acceptExplicitSignIn("tok_revoked", "user-1")).toBe(true);
}

describe("a stored app token Kova no longer knows", () => {
  it("is replaced from the cookie session, and the user comes back", async () => {
    mint = () =>
      Response.json({
        sessionToken: "tok_fresh",
        userId: "user-1",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    await holdRevokedToken();
    render(<RootShell />);

    await waitFor(() =>
      expect(screen.getByTestId("who")).toHaveTextContent("user-1"),
    );
    expect(getStoredKovaAuthSessionToken()).toBe("tok_fresh");
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_fresh",
      userId: "user-1",
    });
    expect(mintCalls()).toHaveLength(1);
  });

  it("with no cookie session either, the strip says signed out, not reconnecting", async () => {
    mint = () => Response.json({ error: "Not authenticated" }, { status: 401 });
    await holdRevokedToken();
    // The gateway stopped when the user id went; it never saw a refused
    // ticket, so it reports no failure of its own.
    act(() => {
      useChatStore.setState({
        connected: false,
        reconnectAttempt: 0,
        gatewayFailure: null,
      });
    });
    render(
      <RootShell>
        <GatewayConnectionBanner initialHasConnected />
      </RootShell>,
    );

    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=connection-banner]"),
      ).toHaveAttribute("data-state", "signed-out"),
    );
    expect(screen.getByText("Signed out")).toBeInTheDocument();
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    expect(getAppSessionState()).toBe("signed-out");
    expect(getSignedOutCause()).toBe("signed-out");
    await waitFor(() =>
      expect(screen.getByTestId("who")).toHaveTextContent("none"),
    );
    expect(mintCalls()).toHaveLength(1);
  });

  it("ends on /sign-in: a cold /chat load that opened on the dead token offers Sign in, back to /chat", async () => {
    // /chat now opens straight from the stored token (no sign-in round trip
    // first), so a dead token is only found out by the first refused call.
    mint = () => Response.json({ error: "Not authenticated" }, { status: 401 });
    await holdRevokedToken();
    const assign = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      pathname: "/chat",
      search: "?c=1",
      hash: "",
      assign,
    });
    act(() => {
      useChatStore.setState({
        connected: false,
        reconnectAttempt: 0,
        gatewayFailure: null,
      });
    });
    render(
      <RootShell>
        <GatewayConnectionBanner initialHasConnected />
      </RootShell>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    expect(assign).toHaveBeenCalledWith(
      "/sign-in?redirect_url=%2Fchat%3Fc%3D1",
    );
    expect(getStoredKovaAuthSessionToken()).toBeNull();
  });
});

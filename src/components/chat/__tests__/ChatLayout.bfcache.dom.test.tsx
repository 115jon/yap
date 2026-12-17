// @vitest-environment jsdom

/**
 * /chat coming back from the back/forward cache after the session's recorded
 * expiry passed. The real auth record, session recovery and mint; only the
 * network and the chat shell's children are faked.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const PK = "pk_live_bfcache";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_bfcache",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@tanstack/react-router", () => ({
  Navigate: () => null,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/CommandMenu", () => ({ default: () => null }));
vi.mock("@/components/chat/ChatGateway", () => ({ ChatGateway: () => null }));
vi.mock("@/components/chat/ChatPageClient", () => ({
  default: () => <div data-testid="chat" />,
}));
vi.mock("@/components/chat/ConnectionReturn", () => ({
  ConnectionReturn: () => null,
}));
vi.mock("@/components/chat/ConnectionOverlay", () => ({
  ConnectionOverlay: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/ImageViewerModal", () => ({
  ImageViewerModal: () => null,
}));
vi.mock("@/components/chat/PendingDeletionGate", () => ({
  PendingDeletionGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/SettingsHost", () => ({
  SettingsHost: () => null,
}));

let mint: () => Response;
const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
  String(input) === MINT_URL
    ? mint()
    : Response.json({ error: "not found" }, { status: 404 }),
);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(async () => {
  const recovery = await import("@/lib/app-session-recovery");
  recovery.resetAppSessionRecoveryForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** /chat for user-1, whose recorded expiry passes while it sits in bfcache. */
async function restoreAfterExpiry() {
  vi.resetModules();
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  expect(
    (
      await state.transition(0, {
        state: "signed-in",
        token: "tok_live",
        userId: "user-1",
        expiresAt: Date.now() + 60_000,
      })
    ).ok,
  ).toBe(true);
  const { ChatLayout } = await import("../ChatLayout");
  render(<ChatLayout userId="user-1" />);
  const chat = screen.getByTestId("chat").parentElement!;
  expect(chat.hidden).toBe(false);

  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
  });
  vi.setSystemTime(Date.now() + 120_000);
  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  return { chat, state };
}

const mintCalls = () =>
  fetchMock.mock.calls.filter(([input]) => String(input) === MINT_URL);
const sessionLookups = () =>
  fetchMock.mock.calls.filter(([input]) =>
    String(input).includes("/api/auth/get-session"),
  );

it("asks the mint on a bfcache restore after expiry, and a refusal shows signed out (see docs/auth.md I3)", async () => {
  mint = () => Response.json({ error: "Not authenticated" }, { status: 401 });
  const { chat, state } = await restoreAfterExpiry();

  expect(
    await screen.findByRole("button", { name: "Sign in" }),
  ).toBeInTheDocument();
  expect(chat.isConnected).toBe(false);
  expect(state.readAuthState()).toMatchObject({
    state: "signed-out",
    cause: "expired",
  });
  expect(mintCalls()).toHaveLength(1);
  expect(sessionLookups()).toHaveLength(0);
});

it("keeps the cached chat covered while the mint is unreachable after expiry (see docs/auth.md I3)", async () => {
  mint = () => Response.json(null, { status: 503 });
  const { chat, state } = await restoreAfterExpiry();

  await waitFor(() => expect(mintCalls()).toHaveLength(1));
  const recovery = await import("@/lib/app-session-recovery");
  await waitFor(() => expect(recovery.getAppSessionState()).toBe("unverified"));
  expect(
    await screen.findByRole("button", { name: "Retry" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(chat.isConnected).toBe(false);
  expect(state.readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_live",
  });
  expect(sessionLookups()).toHaveLength(0);
});

it("reveals the cached chat once the mint renews the session after expiry (see docs/auth.md I3)", async () => {
  mint = () =>
    Response.json({
      sessionToken: "tok_renewed",
      userId: "user-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
  const { state } = await restoreAfterExpiry();

  expect(await screen.findByTestId("chat")).toBeVisible();
  expect(state.readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_renewed",
  });
  expect(mintCalls()).toHaveLength(1);
  expect(sessionLookups()).toHaveLength(0);
});

it("says sign-in is unavailable when the account service turns the app away, and stops asking", async () => {
  mint = () =>
    Response.json({ error: "Application suspended" }, { status: 403 });
  const { chat, state } = await restoreAfterExpiry();

  expect(await screen.findByText("Sign-in is unavailable")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  expect(chat.isConnected).toBe(false);
  // Past the recovery cooldown, a check still sends nothing.
  vi.setSystemTime(Date.now() + 60_000);
  const recovery = await import("@/lib/app-session-recovery");
  await expect(recovery.recheckAppSession()).resolves.toBeNull();
  expect(mintCalls()).toHaveLength(1);
  expect(recovery.getAppSessionState()).toBe("unverified");
  expect(state.readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_live",
  });
});

it("treats a 403 without the suspension answer as an unconfirmed session and asks again later", async () => {
  mint = () => Response.json({ error: "Forbidden" }, { status: 403 });
  const { chat, state } = await restoreAfterExpiry();

  expect(
    await screen.findByRole("button", { name: "Retry" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Sign-in is unavailable")).toBeNull();
  expect(chat.isConnected).toBe(false);
  // Past the recovery cooldown, a check asks the mint again.
  vi.setSystemTime(Date.now() + 60_000);
  const recovery = await import("@/lib/app-session-recovery");
  await recovery.recheckAppSession();
  expect(mintCalls()).toHaveLength(2);
  expect(state.readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_live",
  });
});

// @vitest-environment jsdom

/**
 * A sign-out in another tab of this browser takes the chat away in this one
 * and sends it to the sign-in page; a session that ended any other way keeps
 * what is on screen. The real auth record; only the network, the page's
 * location and the chat shell's children are faked.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const publishableKey = "pk_live_sign_out_tabs";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: publishableKey,
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@tanstack/react-router", () => ({
  Navigate: () => null,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/CommandMenu", () => ({ default: () => null }));
vi.mock("@/components/chat/ChatGateway", () => ({ ChatGateway: () => null }));
// The hook of the build under test; each test loads the modules anew.
const chat = vi.hoisted(() => ({
  useBackButton: undefined as
    | typeof import("@/hooks/useBackButton").useBackButton
    | undefined,
}));
vi.mock("@/components/chat/ChatPageClient", () => ({
  default: function Chat() {
    // As the real one: its history entry goes with the chat.
    chat.useBackButton?.(() => false);
    return (
      <ul aria-label="Messages">
        <li>A message only the signed-in account may read</li>
      </ul>
    );
  },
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

const originalLocation = window.location;
const replace = vi.fn();

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  replace.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, replace },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null, { status: 404 })),
  );
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: originalLocation,
  });
  vi.unstubAllGlobals();
});

async function signedInAs(userId: string, token: string) {
  vi.resetModules();
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  const desktop = await import("@/lib/desktop-auth");
  expect(await desktop.acceptExplicitSignIn(token, userId)).toBe(true);
  const recovery = await import("@/lib/app-session-recovery");
  chat.useBackButton = (await import("@/hooks/useBackButton")).useBackButton;
  const { ChatLayout } = await import("../ChatLayout");
  return { state, recovery, ChatLayout };
}

/** Another tab of this build writes the record, and this tab hears it. */
function otherTabWrites(next: Record<string, unknown>) {
  const current = JSON.parse(localStorage.getItem("yap:auth")!) as {
    rev: number;
  };
  localStorage.setItem(
    "yap:auth",
    JSON.stringify({
      rev: current.rev + 1,
      nonce: crypto.randomUUID(),
      epoch: current.rev + 1,
      ...next,
    }),
  );
  window.dispatchEvent(
    new StorageEvent("storage", { key: "yap:auth", storageArea: localStorage }),
  );
}

const messages = () => screen.queryByRole("list", { name: "Messages" });

it("clears the chat and goes to the sign-in page when another tab signs out (see docs/auth.md I10)", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  expect(messages()).toBeInTheDocument();

  act(() => otherTabWrites({ state: "signing-out", token: "tok_a" }));
  // Gone as soon as the sign-out starts.
  expect(await screen.findByText("Signing out…")).toBeInTheDocument();
  expect(messages()).toBeNull();
  expect(
    screen.queryByText("A message only the signed-in account may read"),
  ).toBeNull();
  expect(replace).not.toHaveBeenCalled();

  act(() => otherTabWrites({ state: "signed-out", cause: "signed-out" }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  expect(messages()).toBeNull();
});

it("does not step back while the sign-in page loads, when the session was ended elsewhere", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  expect(window.history.state).toMatchObject({ backHandlerOpen: true });
  const go = vi.spyOn(window.history, "go");
  // No "signing-out" before it: the chat goes and the tab leaves at once.
  act(() => otherTabWrites({ state: "signed-out", cause: "elsewhere" }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  expect(messages()).toBeNull();
  for (let i = 0; i < 4; i++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(go).not.toHaveBeenCalled();
  go.mockRestore();
});

it("clears the chat when an older build's tab signs out (see docs/auth.md I10)", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  const { startLegacyCompat } = await import("@/lib/legacy-auth-compat");
  const { LEGACY_LOGOUT_BROADCAST_KEY } = await import("@/lib/desktop-auth");
  const stop = startLegacyCompat();
  try {
    render(<ChatLayout userId="user-a" />);
    expect(messages()).toBeInTheDocument();
    // An older build broadcasts the time of its sign-out.
    const sent = String(Date.now() + 1);
    localStorage.setItem(LEGACY_LOGOUT_BROADCAST_KEY, sent);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: LEGACY_LOGOUT_BROADCAST_KEY,
          newValue: sent,
          storageArea: localStorage,
        }),
      );
    });
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
    expect(messages()).toBeNull();
  } finally {
    stop();
  }
});

it("keeps the chat behind the notice when the session expired (see docs/auth.md I10)", async () => {
  const { recovery, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  const record = JSON.parse(localStorage.getItem("yap:auth")!) as {
    rev: number;
  };
  act(() =>
    otherTabWrites({
      state: "signed-in",
      token: "tok_a",
      userId: "user-a",
      expiresAt: Date.now() - 1_000,
      epoch: record.rev,
    }),
  );
  await act(async () => {
    await recovery.noteSessionSignedOut(false);
  });
  expect(JSON.parse(localStorage.getItem("yap:auth")!)).toMatchObject({
    state: "signed-out",
    cause: "expired",
  });
  expect(messages()).toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
});

it("keeps the chat when the server ended the session (see docs/auth.md I10)", async () => {
  const { recovery, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  await act(async () => {
    await recovery.noteSessionSignedOut(false);
  });
  expect(JSON.parse(localStorage.getItem("yap:auth")!)).toMatchObject({
    state: "signed-out",
    cause: "ended",
  });
  expect(messages()).toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
});

it("still leaves when the server's refusal lands before the other tab's sign-out finishes (see docs/auth.md I10)", async () => {
  const { recovery, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  act(() => otherTabWrites({ state: "signing-out", token: "tok_a" }));
  expect(await screen.findByText("Signing out…")).toBeInTheDocument();

  // That sign-out revoked the session first: this tab's socket is closed as
  // signed out before the other tab writes its last step.
  await act(async () => {
    await recovery.noteSessionSignedOut(false);
  });

  expect(JSON.parse(localStorage.getItem("yap:auth")!)).toMatchObject({
    state: "signed-out",
    cause: "signed-out",
  });
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  expect(messages()).toBeNull();
});

it("clears the chat and goes to the sign-in page when another device signed this one out (see docs/auth.md I10)", async () => {
  const { recovery, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  expect(messages()).toBeInTheDocument();

  await act(async () => {
    await recovery.noteSessionSignedOut(true);
  });

  expect(JSON.parse(localStorage.getItem("yap:auth")!)).toMatchObject({
    state: "signed-out",
    cause: "elsewhere",
  });
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  expect(messages()).toBeNull();
});

it("still leaves when the tab that started the sign-out died: any tab finishes it after the deadline (see docs/auth.md I10)", async () => {
  const { state, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  vi.useFakeTimers({ shouldAdvanceTime: true });

  // The other tab starts a sign-out and is closed before it writes again. The
  // clock moves only when the case moves it: real time would eat the margin.
  vi.setTimerTickMode("manual");
  act(() => otherTabWrites({ state: "signing-out", token: "tok_a" }));
  expect(screen.getByText("Signing out…")).toBeInTheDocument();
  const started = state.readAuthState()!;

  await act(() =>
    vi.advanceTimersByTimeAsync(state.SIGN_OUT_DEADLINE_MS - 100),
  );
  expect(state.readAuthState()?.nonce).toBe(started.nonce);
  expect(replace).not.toHaveBeenCalled();

  await act(() => vi.advanceTimersByTimeAsync(100));
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  // One write ends it, from the record the sign-out left.
  expect(state.readAuthState()).toMatchObject({
    rev: started.rev + 1,
    state: "signed-out",
    cause: "signed-out",
  });
  expect(messages()).toBeNull();
});

it("leaves at once when the tab loads into a sign-out whose tab died (see docs/auth.md I10)", async () => {
  await signedInAs("user-a", "tok_a");
  const current = JSON.parse(localStorage.getItem("yap:auth")!) as {
    rev: number;
  };
  localStorage.setItem(
    "yap:auth",
    JSON.stringify({
      rev: current.rev + 1,
      nonce: "dead-tab",
      epoch: current.rev + 1,
      state: "signing-out",
      token: "tok_a",
    }),
  );

  // A fresh load of this tab.
  vi.resetModules();
  const state = await import("@/lib/auth-state");
  const { ChatLayout } = await import("../ChatLayout");
  render(<ChatLayout userId="user-a" />);

  await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  expect(state.readAuthState()).toMatchObject({
    rev: current.rev + 2,
    state: "signed-out",
    cause: "signed-out",
  });
  expect(replace).toHaveBeenCalledTimes(1);
});

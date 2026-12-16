// @vitest-environment jsdom

/**
 * Tabs share one stored auth record (`yap:auth`). A sign-out, a sign-in or a
 * dead session in one tab reaches the others through storage events. These
 * drive the real auth-state, desktop-auth and app-session-recovery; only the
 * network is faked. "Another tab" writes the next record and delivers the
 * storage event the browser would.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthState } from "@/lib/auth-state";

const PK = "pk_live_tabs";
const PK_KEY = `kova-auth:${PK}:session-token`;
const AUTH_KEY = "yap:auth";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;
const SESSION_URL = "https://meet.test/api/auth/get-session";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_tabs",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@/lib/platform", () => ({
  apiUrl: (path: string) => `https://meet.test${path}`,
}));
vi.mock("@/lib/console-logger", () => ({
  clog: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

/** What Kova's session-token mint answers (cookie session or not). */
let mint: () => Response | Promise<Response>;

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  if (String(input) === MINT_URL) return mint();
  if (String(input) === SESSION_URL) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }
  return Response.json({ error: "not found" }, { status: 404 });
});

function mintCalls() {
  return fetchMock.mock.calls.filter(([input]) => String(input) === MINT_URL);
}

const signedOutMint = () =>
  Response.json({ error: "Not authenticated" }, { status: 401 });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  mint = () => Response.json({ sessionToken: "tok_fresh", userId: "user-1" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A tab that is signed in as user-1 on tok_a, with module state per test. */
async function freshModules() {
  vi.resetModules();
  const recovery = await import("@/lib/app-session-recovery");
  const auth = await import("@/lib/desktop-auth");
  const state = await import("@/lib/auth-state");
  await auth.acceptExplicitSignIn("tok_a", "user-1");
  return { recovery, auth, state };
}

/** What the browser delivers to this tab when another tab writes. */
function otherTabWrites(
  key: string | null,
  oldValue: string | null,
  newValue: string | null,
) {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key,
      oldValue,
      newValue,
      storageArea: localStorage,
    }),
  );
}

/** Another tab commits the next record, then this tab hears about it. */
function otherTabTransitions(next: Omit<AuthState, "rev" | "nonce">) {
  const oldValue = localStorage.getItem(AUTH_KEY);
  const current = JSON.parse(oldValue ?? "null") as AuthState;
  const newValue = JSON.stringify({
    ...next,
    rev: current.rev + 1,
    nonce: crypto.randomUUID(),
  });
  localStorage.setItem(AUTH_KEY, newValue);
  otherTabWrites(AUTH_KEY, oldValue, newValue);
}

describe("a sign-out in another tab", () => {
  it("is signed out at once, without minting", async () => {
    const { recovery, auth } = await freshModules();
    expect(recovery.getAppSessionState()).toBe("active");

    // finishDesktopSignOut's order: the pending sign-out, then the terminal
    // record once the auth-domain session has ended.
    otherTabTransitions({ state: "signing-out", token: "tok_a" });
    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();

    otherTabTransitions({ state: "signed-out", cause: "signed-out" });
    await vi.waitFor(() =>
      expect(recovery.getAppSessionState()).toBe("signed-out"),
    );
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
    // The auth-domain cookie may still be alive here: a mint would sign this
    // tab straight back in.
    expect(mintCalls()).toHaveLength(0);
  });

  it("ends when another tab signs in again", async () => {
    const { recovery, auth } = await freshModules();
    otherTabTransitions({ state: "signed-out", cause: "signed-out" });
    expect(recovery.getAppSessionState()).toBe("signed-out");

    otherTabTransitions({
      state: "signed-in",
      token: "tok_b",
      userId: "user-1",
    });

    expect(recovery.getAppSessionState()).toBe("active");
    expect(auth.getStoredKovaAuthSessionToken()).toBe("tok_b");
    expect(mintCalls()).toHaveLength(0);
  });
});

describe("the token changing in another tab", () => {
  it("announces a new token to this tab", async () => {
    const { auth } = await freshModules();
    const seen: (string | null)[] = [];
    const stop = auth.subscribeDesktopTokenChanges((token) => seen.push(token));

    otherTabTransitions({
      state: "signed-in",
      token: "tok_b",
      userId: "user-1",
    });

    expect(seen).toEqual(["tok_b"]);
    stop();
  });

  it("adopts the fresh token another tab stored, without minting itself", async () => {
    const { recovery, auth } = await freshModules();

    otherTabTransitions({
      state: "signed-in",
      token: "tok_fresh",
      userId: "user-1",
    });

    expect(auth.getStoredKovaAuthSessionToken()).toBe("tok_fresh");
    expect(recovery.getAppSessionState()).toBe("active");
    await expect(recovery.recoverAppSession(null)).resolves.toBe("tok_fresh");
    expect(mintCalls()).toHaveLength(0);
  });

  // v2 intentionally replaced "token removed, re-check with a mint" with
  // failing closed: a record that vanishes cannot be told from tampering or
  // a cleared profile, so no bearer is offered and nothing is minted (a mint
  // could silently sign a different account in).
  it("fails closed, offering no bearer and minting nothing, when the record is removed", async () => {
    mint = signedOutMint;
    const { recovery, auth } = await freshModules();
    const oldValue = localStorage.getItem(AUTH_KEY);

    localStorage.removeItem(AUTH_KEY);
    otherTabWrites(AUTH_KEY, oldValue, null);

    expect(recovery.getAppSessionState()).toBe("storage-unavailable");
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
    await expect(recovery.recoverAppSession("tok_a")).resolves.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mintCalls()).toHaveLength(0);
  });
});

describe("storage changes that are not about the session", () => {
  it("ignores unrelated keys", async () => {
    const { recovery, auth } = await freshModules();
    otherTabWrites("yap:theme", "dark", null);
    otherTabWrites("kova-auth:pk_live_other:session-token", "tok_x", null);
    otherTabWrites(PK_KEY, "tok_a", null);
    otherTabWrites("yap:logout-broadcast", "1700000000000", null);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mintCalls()).toHaveLength(0);
    expect(recovery.getAppSessionState()).toBe("active");
    expect(auth.getStoredKovaAuthSessionToken()).toBe("tok_a");
  });

  it("does nothing for this tab's own writes", async () => {
    const { recovery, auth } = await freshModules();

    // Storage events never fire in the tab that wrote: this tab signing out
    // and in again must not re-check its own session.
    await auth.markAuthLogoutIntent();
    expect(recovery.getAppSessionState()).toBe("signed-out");
    await auth.acceptExplicitSignIn("tok_b", "user-1");
    localStorage.removeItem(PK_KEY);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mintCalls()).toHaveLength(0);
    expect(recovery.getAppSessionState()).toBe("active");
    expect(auth.getStoredKovaAuthSessionToken()).toBe("tok_b");
  });

  // Same v2 fail-closed rule as a removed record.
  it("fails closed when another tab clears all storage", async () => {
    mint = signedOutMint;
    const { recovery, auth } = await freshModules();
    localStorage.clear();
    otherTabWrites(null, null, null);

    expect(recovery.getAppSessionState()).toBe("storage-unavailable");
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mintCalls()).toHaveLength(0);
  });
});

describe("the signed-out cause", () => {
  it("is a sign-out, not an expiry, when another tab's sign-out lands while a mint is out", async () => {
    // This tab's recovery mint is in flight; the other tab's sign-out lands,
    // then Kova answers 401.
    let answer: (response: Response) => void = () => {};
    mint = () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      });
    const { recovery } = await freshModules();

    const recovered = recovery.recoverAppSession("tok_a");
    await vi.waitFor(() => expect(mintCalls()).toHaveLength(1));

    otherTabTransitions({ state: "signed-out", cause: "signed-out" });
    expect(recovery.getSignedOutCause()).toBe("signed-out");

    answer(signedOutMint());
    await expect(recovered).resolves.toBeNull();
    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(recovery.getSignedOutCause()).toBe("signed-out");
  });

  it("is an expiry when Kova has no session and nobody signed out", async () => {
    const { recovery, state } = await freshModules();
    const current = state.readAuthState()!;

    // The token's recorded expiry has passed; Kova refuses it.
    await state.transition(current.rev, {
      state: "signed-in",
      token: "tok_a",
      userId: "user-1",
      expiresAt: Date.now() - 1_000,
    });

    await vi.waitFor(() =>
      expect(recovery.getSignedOutCause()).toBe("expired"),
    );
    expect(recovery.getAppSessionState()).toBe("signed-out");
  });

  it("never rewords a confirmed sign-out from another device", async () => {
    const { recovery } = await freshModules();
    await recovery.noteSessionSignedOut(true);
    expect(recovery.getSignedOutCause()).toBe("elsewhere");

    // A stale or repeated delivery of the same record changes nothing.
    const value = localStorage.getItem(AUTH_KEY);
    otherTabWrites(AUTH_KEY, null, value);
    otherTabWrites(null, null, null);

    expect(recovery.getSignedOutCause()).toBe("elsewhere");
  });
});

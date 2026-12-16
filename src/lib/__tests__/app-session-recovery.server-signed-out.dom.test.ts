// @vitest-environment jsdom

/**
 * The server closed this device's socket as signed out (this browser's
 * sign-out reaching another tab, Settings > Devices elsewhere, or Kova). The
 * auth-domain cookie session can still be alive, so a mint would sign the
 * device straight back in: none happens until a new token is stored. The real
 * desktop-auth and app-session-recovery; only the network is faked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_server_signed_out";
const USER = "user_server_signed_out";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_server_signed_out",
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

/** A mint that would succeed: the cookie session is still alive. */
const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
  String(input) === MINT_URL
    ? Response.json({
        sessionToken: "tok_minted",
        userId: USER,
        expiresAt: "2099-01-01T00:00:00.000Z",
      })
    : Response.json({ error: "not found" }, { status: 404 }),
);

function mintCalls() {
  return fetchMock.mock.calls.filter(([input]) => String(input) === MINT_URL);
}

async function freshModules(session: { expiresAt?: number } = {}) {
  // Module state (in-flight mint, cooldown, rejected tokens) per test.
  vi.resetModules();
  const recovery = await import("@/lib/app-session-recovery");
  const auth = await import("@/lib/desktop-auth");
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  const record = await state.transition(0, {
    state: "signed-in",
    token: "tok_live",
    userId: USER,
    expiresAt: session.expiresAt,
  });
  expect(record.ok).toBe(true);
  return { recovery, auth, state };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("app session recovery after a server sign-out", () => {
  it("goes signed out, origin unknown, and clears the token", async () => {
    const { recovery, auth } = await freshModules();
    expect(recovery.getAppSessionState()).toBe("active");

    await recovery.noteSessionSignedOut();

    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(recovery.getSignedOutCause()).toBe("signed-out");
    expect(recovery.getSignedOutElsewhere()).toBe(false);
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
    expect(auth.getDesktopAuthHandoffToken()).toBeNull();
  });

  it("says another device did it only when the close named one", async () => {
    const { recovery, auth } = await freshModules();

    await recovery.noteSessionSignedOut(true);

    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(recovery.getSignedOutCause()).toBe("elsewhere");
    expect(recovery.getSignedOutElsewhere()).toBe(true);
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
    expect(auth.getDesktopAuthHandoffToken()).toBeNull();
  });

  it("an other-tab sign-out is neutral, not another device", async () => {
    const { recovery, auth, state } = await freshModules();

    // The other tab's sign-out is the next record in shared storage.
    const signedOut = JSON.stringify({
      rev: state.readAuthState()!.rev + 1,
      nonce: "other-tab",
      state: "signed-out",
      cause: "signed-out",
    });
    localStorage.setItem(auth.LOGOUT_BROADCAST_KEY, signedOut);
    recovery.handleOtherTabStorageChange({
      key: auth.LOGOUT_BROADCAST_KEY,
      storageArea: localStorage,
      oldValue: null,
      newValue: signedOut,
    });

    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(recovery.getSignedOutCause()).toBe("signed-out");
    expect(recovery.getSignedOutElsewhere()).toBe(false);
  });

  it("mints nothing for a refused call or a recheck, even if a mint would succeed", async () => {
    const { recovery, auth } = await freshModules();
    await recovery.noteSessionSignedOut();

    await expect(recovery.recoverAppSession(null)).resolves.toBeNull();
    await expect(recovery.recoverAppSession("tok_live")).resolves.toBeNull();
    recovery.recheckAppSession();
    await Promise.resolve();

    expect(mintCalls()).toHaveLength(0);
    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
  });

  it("does not mint from a signed-out state that was already showing", async () => {
    // Kova had already refused the mint, after the session's own expiry
    // passed: the state exists, then the socket close confirms it.
    fetchMock.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return Response.json({ error: "Not authenticated" }, { status: 401 });
    });
    const { recovery } = await freshModules({ expiresAt: Date.now() + 40 });
    await recovery.recoverAppSession("tok_live");
    expect(mintCalls()).toHaveLength(1);
    expect(recovery.getSignedOutCause()).toBe("expired");

    await recovery.noteSessionSignedOut(true);

    expect(recovery.getSignedOutElsewhere()).toBe(true);
    await expect(recovery.recoverAppSession(null)).resolves.toBeNull();
    expect(mintCalls()).toHaveLength(1);
  });

  it("is active again once a new token is stored, and can mint again after that token is refused", async () => {
    const { recovery, auth } = await freshModules();
    await recovery.noteSessionSignedOut();

    await auth.setDesktopAuthSession("tok_new", USER);

    expect(recovery.getAppSessionState()).toBe("active");
    expect(recovery.getSignedOutElsewhere()).toBe(false);
    // The stored new token is the answer: nothing to mint.
    await expect(recovery.recoverAppSession(null)).resolves.toBe("tok_new");
    expect(mintCalls()).toHaveLength(0);

    // Refused later (revoked server-side): recovery works as before.
    await expect(recovery.recoverAppSession("tok_new")).resolves.toBe(
      "tok_minted",
    );
    expect(mintCalls()).toHaveLength(1);
    expect(auth.getStoredKovaAuthSessionToken()).toBe("tok_minted");
    expect(recovery.getAppSessionState()).toBe("active");
  });
});

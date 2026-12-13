// @vitest-environment jsdom

/**
 * Tabs share the stored session token. A sign-out, a sign-in or a dead token
 * in one tab reaches the others through storage events. These drive the real
 * desktop-auth and app-session-recovery; only the network is faked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_tabs";
const PK_KEY = `kova-auth:${PK}:session-token`;
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_tabs",
  getKovaAuthUrl: () => "https://auth.test",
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
let mint: () => Response;

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  if (String(input) === MINT_URL) return mint();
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
  mint = () => Response.json({ sessionToken: "tok_fresh" });
  localStorage.setItem(PK_KEY, "tok_a");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function freshModules() {
  // Module state (in-flight mint, cooldown, rejected tokens) per test.
  vi.resetModules();
  const recovery = await import("@/lib/app-session-recovery");
  const auth = await import("@/lib/desktop-auth");
  return { recovery, auth };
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

describe("a sign-out in another tab", () => {
  it("is signed out at once, without minting", async () => {
    const { recovery } = await freshModules();

    // signOutToSignIn's order: the broadcast, then the token is cleared,
    // then the auth-domain session ends.
    otherTabWrites("yap:logout-broadcast", null, "1700000000000");
    expect(recovery.getAppSessionState()).toBe("signed-out");

    localStorage.removeItem(PK_KEY);
    otherTabWrites(PK_KEY, "tok_a", null);
    await vi.waitFor(() =>
      expect(recovery.getAppSessionState()).toBe("signed-out"),
    );
    // The auth-domain cookie may still be alive here: a mint would sign this
    // tab straight back in.
    expect(mintCalls()).toHaveLength(0);
  });

  it("ends when another tab signs in again", async () => {
    const { recovery } = await freshModules();
    otherTabWrites("yap:logout-broadcast", null, "1700000000000");
    expect(recovery.getAppSessionState()).toBe("signed-out");

    localStorage.setItem(PK_KEY, "tok_b");
    otherTabWrites(PK_KEY, null, "tok_b");

    expect(recovery.getAppSessionState()).toBe("active");
    expect(mintCalls()).toHaveLength(0);
  });
});

describe("the token changing in another tab", () => {
  it("announces a new token to this tab", async () => {
    const { auth } = await freshModules();
    const seen: (string | null)[] = [];
    const stop = auth.subscribeDesktopTokenChanges((token) => seen.push(token));

    localStorage.setItem(PK_KEY, "tok_b");
    otherTabWrites(PK_KEY, "tok_a", "tok_b");

    expect(seen).toEqual(["tok_b"]);
    stop();
  });

  it("re-checks the session when the token is removed without a sign-out", async () => {
    mint = signedOutMint;
    const { recovery, auth } = await freshModules();
    // A recovery moments ago must not hold this check back.
    await recovery.recoverAppSession(null);
    fetchMock.mockClear();
    localStorage.setItem(PK_KEY, "tok_a");

    localStorage.removeItem(PK_KEY);
    otherTabWrites(PK_KEY, "tok_a", null);

    await vi.waitFor(() =>
      expect(recovery.getAppSessionState()).toBe("signed-out"),
    );
    expect(mintCalls()).toHaveLength(1);
    expect(auth.isSessionTokenRejected("tok_a")).toBe(true);
  });

  it("adopts the other tab's fresh token after a removal", async () => {
    const { recovery } = await freshModules();

    localStorage.removeItem(PK_KEY);
    otherTabWrites(PK_KEY, "tok_a", null);
    await vi.waitFor(() => expect(mintCalls()).toHaveLength(1));
    await vi.waitFor(() =>
      expect(localStorage.getItem(PK_KEY)).toBe("tok_fresh"),
    );
    expect(recovery.getAppSessionState()).toBe("active");
  });
});

describe("storage changes that are not about the session", () => {
  it("ignores unrelated keys", async () => {
    const { recovery } = await freshModules();
    otherTabWrites("yap:theme", "dark", null);
    otherTabWrites("kova-auth:pk_live_other:session-token", "tok_x", null);
    otherTabWrites("yap:logout-broadcast", "1700000000000", null);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mintCalls()).toHaveLength(0);
    expect(recovery.getAppSessionState()).toBe("active");
  });

  it("does nothing for this tab's own writes", async () => {
    const { recovery, auth } = await freshModules();

    // Storage events never fire in the tab that wrote: this tab signing out,
    // clearing and storing tokens must not re-check its own session.
    auth.markAuthLogoutIntent();
    auth.clearDesktopAuthSession();
    auth.setDesktopAuthSession("tok_b");
    localStorage.removeItem(PK_KEY);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mintCalls()).toHaveLength(0);
    expect(recovery.getAppSessionState()).toBe("active");
  });

  it("re-checks when another tab clears all storage", async () => {
    mint = signedOutMint;
    const { recovery } = await freshModules();
    localStorage.clear();
    otherTabWrites(null, null, null);
    await vi.waitFor(() =>
      expect(recovery.getAppSessionState()).toBe("signed-out"),
    );
  });
});

describe("the signed-out cause", () => {
  it("is a sign-out, not an expiry, when the removal beats the broadcast", async () => {
    // The token removal reaches this tab first and starts a mint; the
    // broadcast lands while it is out, then Kova answers 401.
    let answer: (response: Response) => void = () => {};
    mint = () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }) as unknown as Response;
    const { recovery } = await freshModules();

    localStorage.removeItem(PK_KEY);
    otherTabWrites(PK_KEY, "tok_a", null);
    await vi.waitFor(() => expect(mintCalls()).toHaveLength(1));

    otherTabWrites("yap:logout-broadcast", null, "1700000000000");
    expect(recovery.getSignedOutCause()).toBe("signed-out");

    answer(signedOutMint());
    await vi.waitFor(() =>
      expect(recovery.getAppSessionState()).toBe("signed-out"),
    );
    await Promise.resolve();
    expect(recovery.getSignedOutCause()).toBe("signed-out");
  });

  it("is an expiry when Kova has no session and nobody signed out", async () => {
    mint = signedOutMint;
    const { recovery } = await freshModules();
    localStorage.removeItem(PK_KEY);
    otherTabWrites(PK_KEY, "tok_a", null);
    await vi.waitFor(() =>
      expect(recovery.getSignedOutCause()).toBe("expired"),
    );
  });

  it("never rewords a confirmed sign-out from another device", async () => {
    mint = signedOutMint;
    const { recovery } = await freshModules();
    recovery.noteSessionSignedOut(true);
    otherTabWrites("yap:logout-broadcast", null, "1700000000000");
    expect(recovery.getSignedOutCause()).toBe("elsewhere");
  });
});

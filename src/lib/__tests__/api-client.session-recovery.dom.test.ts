// @vitest-environment jsdom

/**
 * A stored Kova app token revoked server-side while the auth-domain cookie
 * session is still valid (production, 2026-11-01): every Ralph call answered
 * 401 and the client never asked Kova for a new token. These drive the real
 * api-client, desktop-auth and app-session-recovery; only the network is
 * faked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_recovery";
const USER = "user_recovery";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_recovery",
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

/** Bearer tokens Ralph accepts; anything else is a 401. */
let validTokens: Set<string>;
/** What Kova's session-token mint answers (cookie session or not). */
let mint: () => Response;

function bearerOf(init?: RequestInit): string | null {
  const headers = new Headers(init?.headers);
  return headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
}

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === MINT_URL) return mint();
    const token = bearerOf(init);
    if (!token || !validTokens.has(token)) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return Response.json({ ok: true, url, token });
  },
);

function mintCalls() {
  return fetchMock.mock.calls.filter(([input]) => String(input) === MINT_URL);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  validTokens = new Set(["tok_fresh"]);
  // The mint names the user and the session's expiry.
  mint = () =>
    Response.json({
      sessionToken: "tok_fresh",
      userId: USER,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function freshClient(session: { expiresAt?: number } | null = {}) {
  // Module state (in-flight mint, cooldown, rejected tokens) per test.
  vi.resetModules();
  const api = await import("@/lib/api-client");
  const auth = await import("@/lib/desktop-auth");
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  if (session) {
    const record = await state.transition(0, {
      state: "signed-in",
      token: "tok_revoked",
      userId: USER,
      expiresAt: session.expiresAt,
    });
    expect(record.ok).toBe(true);
  }
  return { apiGet: api.apiGet, api, auth, state };
}

describe("api-client 401 recovery (web)", () => {
  it("re-mints the app token once and retries the refused call", async () => {
    const { apiGet, auth } = await freshClient();

    await expect(apiGet("/api/users/me")).resolves.toMatchObject({
      ok: true,
      token: "tok_fresh",
    });
    expect(mintCalls()).toHaveLength(1);
    const [, mintInit] = mintCalls()[0]!;
    expect(mintInit).toMatchObject({
      method: "POST",
      credentials: "include",
    });
    expect(new Headers(mintInit?.headers).get("X-Publishable-Key")).toBe(PK);
    // Stored for every later call, the SDK and the sockets.
    expect(auth.getStoredKovaAuthSessionToken()).toBe("tok_fresh");
  });

  it("shares one mint between concurrent refused calls", async () => {
    const { apiGet } = await freshClient();

    const results = await Promise.all([
      apiGet("/api/users/me"),
      apiGet("/api/servers"),
      apiGet("/api/presence"),
      apiGet("/api/dms"),
    ]);

    expect(results).toEqual(
      Array.from({ length: 4 }, () =>
        expect.objectContaining({ token: "tok_fresh" }),
      ),
    );
    expect(mintCalls()).toHaveLength(1);
  });

  it("goes signed out (token cleared) when Kova has no session either", async () => {
    mint = () => Response.json({ error: "Not authenticated" }, { status: 401 });
    const { apiGet, auth } = await freshClient();

    await expect(apiGet("/api/users/me")).rejects.toMatchObject({
      status: 401,
    });
    expect(mintCalls()).toHaveLength(1);
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
    const { getAppSessionState } = await import("@/lib/app-session-recovery");
    expect(getAppSessionState()).toBe("signed-out");
  });

  it("goes signed out, and says why, when another device signed this browser out", async () => {
    // Kova's terminal answer while the browser's app session stays revoked.
    mint = () =>
      Response.json({ error: "app_session_revoked" }, { status: 401 });
    const { apiGet, auth } = await freshClient();

    await expect(apiGet("/api/users/me")).rejects.toMatchObject({
      status: 401,
    });
    expect(auth.getStoredKovaAuthSessionToken()).toBeNull();
    const recovery = await import("@/lib/app-session-recovery");
    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(recovery.getSignedOutElsewhere()).toBe(true);
    expect(recovery.getSignedOutCause()).toBe("elsewhere");
    // No retry loop: later refusals inside the cooldown do not ask again.
    await expect(apiGet("/api/servers")).rejects.toMatchObject({ status: 401 });
    expect(mintCalls()).toHaveLength(1);
  });

  it("does not say another device did it for a plain expired session", async () => {
    mint = () => Response.json({ error: "Not authenticated" }, { status: 401 });
    // The record's own expiry has passed: that is what makes it "expired".
    const { apiGet } = await freshClient({ expiresAt: Date.now() - 1_000 });

    await expect(apiGet("/api/users/me")).rejects.toMatchObject({
      status: 401,
    });
    const recovery = await import("@/lib/app-session-recovery");
    expect(recovery.getSignedOutElsewhere()).toBe(false);
    expect(recovery.getSignedOutCause()).toBe("expired");
  });

  it("does not loop when a freshly minted token is refused too", async () => {
    validTokens = new Set();
    const { apiGet } = await freshClient();

    // The session is still signed in and its minted token is refused: the
    // call can't be told apart from an outage, so it is unverified, not 401.
    await expect(apiGet("/api/users/me")).rejects.toMatchObject({
      status: 503,
    });
    await expect(apiGet("/api/servers")).rejects.toMatchObject({
      status: 503,
    });
    expect(mintCalls()).toHaveLength(1);
  });

  it("does not mint while a sign-out is in progress", async () => {
    const { apiGet, auth } = await freshClient();
    await auth.markAuthLogoutIntent();

    await expect(apiGet("/api/users/me")).rejects.toMatchObject({
      status: 401,
    });
    expect(mintCalls()).toHaveLength(0);
  });

  it("stops asking once the account service turns the app away", async () => {
    mint = () =>
      Response.json({ error: "Application suspended" }, { status: 403 });
    const { api, state } = await freshClient();
    const before = state.readAuthState();
    const recovery = await import("@/lib/app-session-recovery");

    await expect(api.apiGet("/api/users/me")).rejects.toBeDefined();
    expect(recovery.getAppSuspended()).toBe(true);
    // Past the cooldown, refused calls still send no mint.
    const later = Date.now() + 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await expect(api.apiGet("/api/users/me")).rejects.toBeDefined();
      await expect(recovery.recheckAppSession()).resolves.toBeNull();
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
    expect(mintCalls()).toHaveLength(1);
    expect(recovery.getAppSessionState()).toBe("unverified");
    expect(state.readAuthState()).toEqual(before);
  });

  it.each([
    [
      "the user",
      { sessionToken: "tok_fresh", expiresAt: "2099-01-01T00:00:00.000Z" },
    ],
    ["the expiry", { sessionToken: "tok_fresh", userId: USER }],
    [
      "a null expiry",
      { sessionToken: "tok_fresh", userId: USER, expiresAt: null },
    ],
    [
      "a user id that is a string",
      {
        sessionToken: "tok_fresh",
        userId: 42,
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    ],
    ["anything at all", {}],
  ])(
    "stays unverified, with no retry, when the mint lacks %s (see docs/auth.md I2)",
    async (_, body) => {
      mint = () => Response.json(body);
      const { api, state } = await freshClient();
      const before = state.readAuthState();

      await expect(
        api.apiPatch("/api/users/me", { bio: "hello" }),
      ).rejects.toBeDefined();
      const writes = fetchMock.mock.calls.filter(
        ([, init]) => init?.method === "PATCH",
      );
      expect(writes.map(([, init]) => bearerOf(init))).toEqual(["tok_revoked"]);
      expect(state.readAuthState()).toEqual(before);
      const { getAppSessionState } = await import("@/lib/app-session-recovery");
      expect(getAppSessionState()).toBe("unverified");
    },
  );

  it("starts a new account generation and drops the write when the mint names another user (see docs/auth.md I2)", async () => {
    mint = () =>
      Response.json({
        sessionToken: "tok_fresh",
        userId: "user_other",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    const { api, state } = await freshClient();
    const owner = state.accountSignal();

    await expect(
      api.apiPatch("/api/users/me", { bio: "hello" }),
    ).rejects.toBeDefined();
    const writes = fetchMock.mock.calls.filter(
      ([, init]) => init?.method === "PATCH",
    );
    expect(writes.map(([, init]) => bearerOf(init))).toEqual(["tok_revoked"]);
    expect(owner.aborted).toBe(true);
    expect(state.readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_fresh",
      userId: "user_other",
    });
  });

  it("keeps the generation and retries a write when the mint names the same user (see docs/auth.md I2)", async () => {
    const { api, state } = await freshClient();
    const owner = state.accountSignal();

    await expect(
      api.apiPatch("/api/users/me", { bio: "hello" }),
    ).resolves.toMatchObject({ token: "tok_fresh" });
    expect(owner.aborted).toBe(false);
    expect(state.readAuthState()).toMatchObject({
      token: "tok_fresh",
      userId: USER,
      expiresAt: Date.parse("2099-01-01T00:00:00.000Z"),
    });
  });

  it("retries a 401 that arrives after the same account rotated its bearer, with no mint", async () => {
    const { api, state } = await freshClient();
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    const write = api.apiPatch("/api/users/me", { bio: "hello" });
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));

    const rev = state.readAuthState()!.rev;
    expect(
      (
        await state.transition(rev, {
          state: "signed-in",
          token: "tok_fresh",
          userId: USER,
        })
      ).ok,
    ).toBe(true);
    answer(Response.json({ error: "Unauthorized" }, { status: 401 }));

    await expect(write).resolves.toMatchObject({ token: "tok_fresh" });
    expect(mintCalls()).toHaveLength(0);
  });
});

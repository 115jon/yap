// @vitest-environment jsdom

/**
 * The chat gateway after its app token was revoked server-side (production,
 * 2026-11-01). The real ticket client, desktop-auth, session recovery and
 * realtime socket; only the network and the WebSocket are faked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, type ChatState } from "@/lib/chat-reducer";
import type { ChatRestActions } from "./chat-actions";

const PK = "pk_live_gateway";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;
const TICKET_URL = "https://meet.test/api/voice/socket-ticket";

const mocks = vi.hoisted(() => ({
  bootstrapChat: vi.fn(),
  loadMessages: vi.fn(),
}));

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_gateway",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@/lib/platform", () => ({
  getApiBaseUrl: () => "https://meet.test",
  getCurrentPresencePlatform: () => "web",
  wsUrl: (path: string) => `wss://meet.test${path}`,
}));
vi.mock("@/lib/console-logger", () => ({
  clog: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/lib/display-name", () => ({ getDisplayName: vi.fn() }));
vi.mock("@/lib/presence-platform", () => ({
  normalizePresencePlatforms: (platforms: unknown) => platforms,
}));
vi.mock("@/lib/reconnect-sound-guard", () => ({
  areReconnectSoundsSuppressed: vi.fn(() => true),
  beginReconnectSoundSuppression: vi.fn(() => vi.fn()),
  getVoiceChannelPresenceSound: vi.fn(),
}));
vi.mock("@/lib/sounds", () => ({
  playCallConnect: vi.fn(),
  playCallEnd: vi.fn(),
  playNotification: vi.fn(),
  playOutgoingRingStart: vi.fn(),
  playOutgoingRingStop: vi.fn(),
  playRingStart: vi.fn(),
  playRingStop: vi.fn(),
  playVoiceJoin: vi.fn(),
  playVoiceLeave: vi.fn(),
}));
vi.mock("./useCallStore", () => ({
  useCallStore: { getState: () => ({}) },
}));
vi.mock("./useSoundSettingsStore", () => ({
  isSoundEnabled: vi.fn(() => false),
}));

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  onclose: ((event: CloseEvent) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];

  constructor(
    readonly url: string,
    readonly protocols?: string[],
  ) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  message(message: { op: number; d?: unknown }) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>);
  }

  disconnect(code = 1006, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

/** Bearer tokens Ralph accepts for a ticket. */
let validTokens: Set<string>;
/** Kova's session-token mint: the cookie session, or none. */
let mint: () => Response;

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === MINT_URL) return mint();
    if (url === TICKET_URL) {
      const bearer = new Headers(init?.headers)
        .get("Authorization")
        ?.replace(/^Bearer /, "");
      return bearer && validTokens.has(bearer)
        ? Response.json({ ticket: `ticket_${bearer}` })
        : Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  },
);

const signedOutMint = () =>
  Response.json({ error: "Not authenticated" }, { status: 401 });

function mintCalls() {
  return fetchMock.mock.calls.filter(([input]) => String(input) === MINT_URL);
}

async function createFixture() {
  // Fresh module state (mint in flight, cooldown, rejected tokens) per test.
  vi.resetModules();
  const { createChatGateway } = await import("./chat-gateway");
  const { acceptExplicitSignIn, getStoredKovaAuthSessionToken } =
    await import("@/lib/desktop-auth");
  // Recovery loads its request module lazily; have it ready so a fake-timer
  // tick is enough to reach the mint.
  await import("@/lib/session-recovery-requests");
  // The signed-in user whose app token the server has revoked.
  await acceptExplicitSignIn("tok_revoked", "user-1");
  const state: ChatState = {
    ...initialState,
    user: { ...initialState.user, id: "user-1" } as NonNullable<
      ChatState["user"]
    >,
    activeChannelId: "channel-1",
  };
  const dispatch = vi.fn();
  const actions = {
    bootstrapChat: mocks.bootstrapChat,
    loadMessages: mocks.loadMessages,
  } as unknown as ChatRestActions;
  const gateway = createChatGateway(() => state, dispatch, actions);
  return {
    gateway,
    dispatch,
    signIn: acceptExplicitSignIn,
    storedToken: getStoredKovaAuthSessionToken,
  };
}

/** Kova's mint answering for the cookie session of `user-1`. */
const freshMint = () =>
  Response.json({
    sessionToken: "tok_fresh",
    userId: "user-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });

const authFailure = { type: "SET_GATEWAY_FAILURE", failure: "auth" };

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  mocks.bootstrapChat.mockReset().mockResolvedValue(undefined);
  mocks.loadMessages.mockReset().mockResolvedValue({
    messages: [],
    hasMoreBefore: false,
    hasMoreAfter: false,
  });
  validTokens = new Set(["tok_fresh"]);
  mint = freshMint;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("chat gateway with a revoked app token", () => {
  it("re-mints on the refused ticket and connects, never showing signed out", async () => {
    const { gateway, dispatch, storedToken } = await createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);

    expect(mintCalls()).toHaveLength(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]!.protocols).toEqual(
      expect.arrayContaining([expect.stringContaining("ticket_tok_fresh")]),
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(dispatch).not.toHaveBeenCalledWith(authFailure);
    expect(storedToken()).toBe("tok_fresh");
    gateway.disconnectGateway();
  });

  it("signed out after two refusals, then a wake after signing in elsewhere reconnects", async () => {
    mint = signedOutMint;
    const { gateway, dispatch, signIn, storedToken } = await createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(1600);

    expect(dispatch).toHaveBeenCalledWith(authFailure);
    expect(FakeWebSocket.instances).toHaveLength(0);
    // Two refused tickets, one mint: the second refusal is in the cooldown.
    expect(mintCalls()).toHaveLength(1);
    expect(storedToken()).toBeNull();

    // Another tab signs in. A sign-out is terminal: the new sign-in, not a
    // mint from the cookie session, is what brings the session back.
    mint = freshMint;
    await vi.advanceTimersByTimeAsync(16_000);
    await signIn("tok_fresh", "user-1");
    gateway.wake();
    await vi.advanceTimersByTimeAsync(0);

    expect(mintCalls()).toHaveLength(1);
    expect(storedToken()).toBe("tok_fresh");
    expect(FakeWebSocket.instances).toHaveLength(1);
    const failures = dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === "SET_GATEWAY_FAILURE");
    expect(failures.at(-1)).toEqual({
      type: "SET_GATEWAY_FAILURE",
      failure: null,
    });
    gateway.disconnectGateway();
  });

  it('a server sign-out (4004 "Signed out") ends the session: no mint, no reconnect, signed out shown', async () => {
    // The auth-domain cookie session is still alive: minting from it would
    // sign this device straight back in.
    validTokens.add("tok_revoked");
    const { gateway, dispatch, storedToken } = await createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    await vi.advanceTimersByTimeAsync(0);

    socket.disconnect(4004, "Signed out");
    await vi.advanceTimersByTimeAsync(60_000);
    gateway.wake();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(mintCalls()).toHaveLength(0);
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input) === TICKET_URL),
    ).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledWith(authFailure);
    expect(storedToken()).toBeNull();
    const recovery = await import("@/lib/app-session-recovery");
    expect(recovery.getAppSessionState()).toBe("signed-out");
    // A plain "Signed out" close does not say another device did it.
    expect(recovery.getSignedOutCause()).toBe("signed-out");
    expect(recovery.getSignedOutElsewhere()).toBe(false);
    gateway.disconnectGateway();
  });

  it("a 4004 close with another reason is not a sign-out and reconnects", async () => {
    validTokens.add("tok_revoked");
    const { gateway, dispatch, storedToken } = await createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances[0]!;
    socket.open();

    socket.disconnect(4004, "Invalid or expired ticket");
    await vi.advanceTimersByTimeAsync(1600);

    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(dispatch).not.toHaveBeenCalledWith(authFailure);
    expect(storedToken()).toBe("tok_revoked");
    gateway.disconnectGateway();
  });

  it("a wake while the user id is gone re-checks the session", async () => {
    // Kova could not answer: the session is unverified, not signed out (a
    // confirmed sign-out is terminal and only a new sign-in reopens it).
    mint = () => Response.json(null, { status: 503 });
    const { gateway, storedToken } = await createFixture();
    const recovery = await import("@/lib/app-session-recovery");
    await recovery.recoverAppSession("tok_revoked");
    expect(recovery.getAppSessionState()).toBe("unverified");
    // The SDK's get-session found no session: the gateway has no user id.
    gateway.setGatewayUserId(null);

    mint = freshMint;
    await vi.advanceTimersByTimeAsync(16_000);
    gateway.wake();
    await vi.advanceTimersByTimeAsync(0);

    expect(mintCalls()).toHaveLength(2);
    expect(storedToken()).toBe("tok_fresh");
    expect(recovery.getAppSessionState()).toBe("active");
  });

  it("the user id going away and coming back is a reconnect that reloads, not a cold load", async () => {
    validTokens.add("tok_revoked");
    const { gateway, dispatch, signIn } = await createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    first.message({ op: 2, d: { participant_id: "session-1" } });

    // The session is gone (so the missing id is not ignored), then a sign-in
    // brings the same user back. ChatGateway's order: the user id effect,
    // then initGateway.
    mint = signedOutMint;
    const recovery = await import("@/lib/app-session-recovery");
    await recovery.recoverAppSession("tok_revoked");
    expect(recovery.getAppSessionState()).toBe("signed-out");
    gateway.setGatewayUserId(null);
    // Signing in again stores a token Ralph accepts.
    await signIn("tok_fresh", "user-1");
    dispatch.mockClear();
    gateway.initGateway("user-1");
    gateway.setGatewayUserId("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const second = FakeWebSocket.instances[1]!;
    second.open();
    second.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    second.message({ op: 2, d: { participant_id: "session-2" } });
    await vi.advanceTimersByTimeAsync(0);

    expect(dispatch).not.toHaveBeenCalledWith({
      type: "SET_CONNECT_STEP",
      step: 0,
    });
    expect(mocks.bootstrapChat).toHaveBeenCalled();
    expect(mocks.loadMessages).toHaveBeenCalledWith("channel-1");
    gateway.disconnectGateway();
  });

  it("the user id going away while the session is active keeps the socket", async () => {
    validTokens.add("tok_revoked");
    const { gateway, dispatch } = await createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    first.message({ op: 2, d: { participant_id: "session-1" } });
    dispatch.mockClear();

    gateway.setGatewayUserId(null);
    gateway.setGatewayUserId("user-1");
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(first.readyState).toBe(1);
    expect(dispatch).not.toHaveBeenCalledWith({
      type: "SET_CONNECTED",
      connected: false,
    });
    gateway.disconnectGateway();
  });
});

describe("chat gateway when the session's expiry passes", () => {
  /** user-1 connected on tok_revoked, whose recorded expiry is a minute out. */
  async function connectedUntilExpiry() {
    validTokens.add("tok_revoked");
    const fixture = await createFixture();
    const state = await import("@/lib/auth-state");
    const current = state.readAuthState()!;
    expect(
      (
        await state.transition(current.rev, {
          state: "signed-in",
          token: "tok_revoked",
          userId: "user-1",
          expiresAt: Date.now() + 60_000,
        })
      ).ok,
    ).toBe(true);
    fixture.gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    await vi.advanceTimersByTimeAsync(0);
    fixture.dispatch.mockClear();
    return fixture;
  }

  const sessionLookups = () =>
    fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/api/auth/get-session"),
    );

  it("checks with the mint on wake, and a refusal ends the session as expired (see docs/auth.md I3)", async () => {
    mint = signedOutMint;
    const { gateway, dispatch, storedToken } = await connectedUntilExpiry();

    await vi.advanceTimersByTimeAsync(60_000);
    gateway.wake();
    await vi.advanceTimersByTimeAsync(0);

    expect(mintCalls()).toHaveLength(1);
    expect(sessionLookups()).toHaveLength(0);
    const recovery = await import("@/lib/app-session-recovery");
    expect(recovery.getAppSessionState()).toBe("signed-out");
    expect(recovery.getSignedOutCause()).toBe("expired");
    expect(storedToken()).toBeNull();
    expect(dispatch).toHaveBeenCalledWith(authFailure);
    expect(FakeWebSocket.instances).toHaveLength(1);
    gateway.disconnectGateway();
  });

  it("stays unverified, never signed out, when the mint is unreachable at expiry (see docs/auth.md I3)", async () => {
    mint = () => Response.json(null, { status: 503 });
    const { gateway, dispatch, storedToken } = await connectedUntilExpiry();

    await vi.advanceTimersByTimeAsync(60_000);
    gateway.wake();
    await vi.advanceTimersByTimeAsync(0);

    expect(mintCalls()).toHaveLength(1);
    expect(sessionLookups()).toHaveLength(0);
    const recovery = await import("@/lib/app-session-recovery");
    expect(recovery.getAppSessionState()).toBe("unverified");
    expect(storedToken()).toBe("tok_revoked");
    expect(dispatch).not.toHaveBeenCalledWith(authFailure);
    gateway.disconnectGateway();
  });

  it("keeps the socket and renews the bearer when the mint answers at expiry (see docs/auth.md I3)", async () => {
    const { gateway, dispatch, storedToken } = await connectedUntilExpiry();

    await vi.advanceTimersByTimeAsync(60_000);
    gateway.wake();
    await vi.advanceTimersByTimeAsync(0);

    expect(mintCalls()).toHaveLength(1);
    expect(sessionLookups()).toHaveLength(0);
    expect(storedToken()).toBe("tok_fresh");
    const recovery = await import("@/lib/app-session-recovery");
    expect(recovery.getAppSessionState()).toBe("active");
    // The same user: the open socket stays, and the next one uses the renewal.
    expect(FakeWebSocket.instances).toHaveLength(1);
    FakeWebSocket.instances[0]!.disconnect();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(FakeWebSocket.instances.at(-1)!.protocols).toEqual(
      expect.arrayContaining([expect.stringContaining("ticket_tok_fresh")]),
    );
    expect(dispatch).not.toHaveBeenCalledWith(authFailure);
    gateway.disconnectGateway();
  });
});

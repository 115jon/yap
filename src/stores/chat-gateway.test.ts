// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatReducer, initialState, type ChatState } from "@/lib/chat-reducer";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import {
  accountLook,
  getThemePreferenceSeed,
  normalizeThemePreferences,
} from "@/lib/theme-preferences";
import type { ChatRestActions } from "./chat-actions";
import type * as CallStoreModule from "./useCallStore";

type CallStore = ReturnType<typeof CallStoreModule.useCallStore.getState>;

const mocks = vi.hoisted(() => ({
  fetchSocketProtocols: vi.fn(),
  bootstrapChat: vi.fn(),
  loadMessages: vi.fn(),
  callState: {} as Record<string, unknown>,
  /** The real call store, for the tests that follow a call through. */
  callStore: null as { getState: () => CallStore } | null,
}));

vi.mock("@/lib/voice/socket-ticket-client", () => ({
  fetchSocketProtocols: mocks.fetchSocketProtocols,
  SocketTicketError: class extends Error {
    constructor(readonly status: number) {
      super(`Socket ticket request failed (${status})`);
    }
  },
}));
const session = vi.hoisted(() => ({
  state: "active" as "active" | "unverified" | "signed-out",
}));
vi.mock("@/lib/app-session-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-session-recovery")>()),
  getAppSessionState: () => session.state,
}));
vi.mock("@/lib/platform", () => ({
  getCurrentPresencePlatform: () => "web",
  wsUrl: (path: string) => `wss://meet.test${path}`,
}));
vi.mock("@/lib/console-logger", () => ({
  clog: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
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
  useCallStore: {
    getState: () => mocks.callStore?.getState() ?? mocks.callState,
  },
}));
vi.mock("./useSoundSettingsStore", () => ({
  isSoundEnabled: vi.fn(() => false),
  useSoundSettingsStore: {
    getState: () => ({ getSettings: () => ({ voiceChannelJoins: true }) }),
  },
}));
vi.mock("@/components/chat/voice-join-toast", () => ({
  applyVoiceJoinAction: vi.fn(),
}));
vi.mock("@/components/ui/toast", () => ({
  toast: { error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/voice-join-setting-sync", () => ({
  applyVoiceJoinNotifyUpdate: vi.fn(),
  reconcileVoiceJoinNotify: vi.fn(),
}));

import { createChatGateway } from "./chat-gateway";
import { SocketTicketError } from "@/lib/voice/socket-ticket-client";
import { toast } from "@/components/ui/toast";
import { applyVoiceJoinAction } from "@/components/chat/voice-join-toast";
import { applyVoiceJoinNotifyUpdate } from "@/lib/voice-join-setting-sync";
import { areReconnectSoundsSuppressed } from "@/lib/reconnect-sound-guard";
import { useDmBlockStore } from "./useDmBlockStore";
import {
  playCallConnect,
  playCallEnd,
  playOutgoingRingStart,
  playOutgoingRingStop,
  playRingStop,
} from "@/lib/sounds";

// The gateway is bound to the signed-in account, so each test starts with one.
beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  await signInAs("user-1");
});

/** Another account takes over this browser, as a real switch does. */
function signInAs(userId: string) {
  return acceptExplicitSignIn(`token-${userId}`, userId);
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  onclose: ((event: CloseEvent) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onopen: (() => void) | null = null;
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
    this.readyState = FakeWebSocket.CLOSED;
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  message(message: { op: number; d?: unknown }) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>);
  }

  disconnect(code = 1006, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

function sentMessages(socket: FakeWebSocket) {
  return socket.sent.map(
    (message) =>
      JSON.parse(message) as { op: number; d?: Record<string, unknown> },
  );
}

function createFixture({
  withUser = true,
  relationships = [] as ChatState["relationships"],
  overrides = {} as Partial<ChatState>,
} = {}) {
  const state: ChatState = {
    ...initialState,
    ...overrides,
    relationships,
    user: withUser
      ? ({ ...initialState.user, id: "user-1" } as NonNullable<
          ChatState["user"]
        >)
      : null,
    activeChannelId: "channel-1",
  };
  const dispatch = vi.fn();
  const actions = {
    bootstrapChat: mocks.bootstrapChat,
    loadMessages: mocks.loadMessages,
    loadChannels: vi.fn(),
  } as unknown as ChatRestActions;
  const gateway = createChatGateway(() => state, dispatch, actions);
  return { gateway, dispatch, actions, state };
}

describe("chat gateway continuity", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    mocks.bootstrapChat.mockResolvedValue(undefined);
    mocks.loadMessages.mockResolvedValue({
      messages: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  it("resumes with the last dispatch cursor and becomes usable on Resumed", async () => {
    const { gateway } = createFixture();
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    expect(sentMessages(first)).toContainEqual({
      op: 0,
      d: expect.objectContaining({
        name: "ChatClient",
        supports_voice_state_deltas: true,
      }),
    });
    first.message({ op: 2, d: { participant_id: "session-1" } });
    first.message({
      op: 19,
      d: { seq: 7, event: "GUILD_UPDATE", data: { id: "server-1" } },
    });
    first.message({ op: 6, d: { seq: 99 } });
    first.disconnect();

    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = FakeWebSocket.instances[1]!;
    second.open();
    second.message({ op: 8, d: { heartbeat_interval: 45_000 } });

    expect(sentMessages(second)).toContainEqual({
      op: 7,
      d: { session_id: "session-1", seq_ack: 7 },
    });
    expect(sentMessages(second)).not.toContainEqual(
      expect.objectContaining({ op: 0 }),
    );

    second.message({ op: 9, d: {} });
    gateway.subscribeServer("server-1");
    expect(sentMessages(second)).toContainEqual({
      op: 35,
      d: { server_id: "server-1" },
    });

    gateway.disconnectGateway();
  });

  it("falls back to Identify and reconciliation when Resume loses continuity", async () => {
    const { gateway } = createFixture();
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    first.message({ op: 2, d: { participant_id: "session-1" } });
    first.message({
      op: 19,
      d: { seq: 4, event: "GUILD_UPDATE", data: { id: "server-1" } },
    });
    first.disconnect();

    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = FakeWebSocket.instances[1]!;
    second.open();
    second.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    second.message({
      op: 18,
      d: { code: 4006, message: "Continuity lost" },
    });

    expect(sentMessages(second)).toContainEqual({
      op: 0,
      d: expect.objectContaining({
        name: "ChatClient",
        supports_voice_state_deltas: true,
      }),
    });
    expect(gateway.getSessionId()).toBeNull();

    second.message({ op: 2, d: { participant_id: "fresh-session" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.bootstrapChat).toHaveBeenCalled();
    expect(mocks.loadMessages).toHaveBeenCalledWith("channel-1");

    gateway.disconnectGateway();
  });

  it("does not resume the previous user session after an identity change", async () => {
    const { gateway } = createFixture();
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    first.message({ op: 2, d: { participant_id: "session-1" } });
    first.message({
      op: 19,
      d: { seq: 4, event: "GUILD_UPDATE", data: { id: "server-1" } },
    });
    first.disconnect();

    await signInAs("user-2");
    gateway.setGatewayUserId("user-2");
    gateway.initGateway("user-2");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const second = FakeWebSocket.instances[1]!;
    second.open();
    second.message({ op: 8, d: { heartbeat_interval: 45_000 } });

    expect(sentMessages(second)).toContainEqual({
      op: 0,
      d: expect.objectContaining({ name: "ChatClient" }),
    });
    expect(sentMessages(second)).not.toContainEqual(
      expect.objectContaining({ op: 7 }),
    );

    gateway.disconnectGateway();
  });
});

describe("chat gateway wake", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
  });

  afterEach(async () => {
    vi.useRealTimers();
    // A signed-out close leaves the session recovery in "signed-out".
    const recovery = await import("@/lib/app-session-recovery");
    recovery.resetAppSessionRecoveryForTests();
  });

  async function connected() {
    const fixture = createFixture();
    fixture.gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances.at(-1)!;
    socket.open();
    return { ...fixture, socket };
  }

  it("retries at once instead of waiting out the backoff", async () => {
    const { gateway, socket } = await connected();
    socket.disconnect();
    // Two failed attempts push the backoff past 2s.
    await vi.advanceTimersByTimeAsync(1600);
    FakeWebSocket.instances.at(-1)!.disconnect();
    const before = FakeWebSocket.instances.length;

    gateway.wake();
    await vi.advanceTimersByTimeAsync(0);

    expect(FakeWebSocket.instances.length).toBe(before + 1);
    gateway.disconnectGateway();
  });

  it("probes an open socket and keeps it when it answers", async () => {
    const { gateway, socket, dispatch } = await connected();

    gateway.wake();
    // The wake first re-checks the session, then probes.
    await vi.advanceTimersByTimeAsync(0);
    expect(sentMessages(socket)).toContainEqual({ op: 3 });
    socket.message({ op: 6 });
    await vi.advanceTimersByTimeAsync(6000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(dispatch).not.toHaveBeenCalledWith({
      type: "SET_CONNECTED",
      connected: false,
    });
    gateway.disconnectGateway();
  });

  it("drops a socket that died while the page slept and reconnects", async () => {
    const { gateway, dispatch } = await connected();

    gateway.wake();
    await vi.advanceTimersByTimeAsync(5000);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_CONNECTED",
      connected: false,
    });

    await vi.advanceTimersByTimeAsync(1600);
    expect(FakeWebSocket.instances).toHaveLength(2);
    gateway.disconnectGateway();
  });

  it("does nothing after an intentional disconnect", async () => {
    const { gateway } = await connected();
    gateway.disconnectGateway();

    gateway.wake();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("retry connects again after an intentional disconnect when the user is known", async () => {
    const { gateway } = await connected();
    gateway.disconnectGateway();
    expect(FakeWebSocket.instances).toHaveLength(1);

    gateway.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // A second tap while that attempt is out does not open another socket.
    gateway.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWebSocket.instances).toHaveLength(2);
    gateway.disconnectGateway();
  });

  it("retry does nothing when no user id is known", async () => {
    const { gateway } = createFixture();
    gateway.retry();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("stays down when the server closes the socket as signed out (4004)", async () => {
    const { gateway, socket, dispatch } = await connected();
    mocks.fetchSocketProtocols.mockClear();

    socket.disconnect(4004, "Signed out");
    await vi.advanceTimersByTimeAsync(60_000);
    gateway.wake();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(mocks.fetchSocketProtocols).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_GATEWAY_FAILURE",
      failure: "auth",
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_CONNECTED",
      connected: false,
    });
    // getAppSessionState is mocked in this file; read the real state.
    const { getAppSessionState, getSignedOutCause } = await vi.importActual<
      typeof import("@/lib/app-session-recovery")
    >("@/lib/app-session-recovery");
    expect(getAppSessionState()).toBe("signed-out");
    expect(getSignedOutCause()).toBe("ended");
    gateway.disconnectGateway();
  });

  it("stays down and says another device did it when the close names one", async () => {
    const { gateway, socket } = await connected();
    mocks.fetchSocketProtocols.mockClear();

    socket.disconnect(4004, "Signed out elsewhere");
    await vi.advanceTimersByTimeAsync(60_000);
    gateway.wake();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(mocks.fetchSocketProtocols).not.toHaveBeenCalled();
    const { getAppSessionState, getSignedOutCause } = await vi.importActual<
      typeof import("@/lib/app-session-recovery")
    >("@/lib/app-session-recovery");
    expect(getAppSessionState()).toBe("signed-out");
    expect(getSignedOutCause()).toBe("elsewhere");
    gateway.disconnectGateway();
  });

  it("still reconnects after a 4004 close that is not a sign-out", async () => {
    const { gateway, socket, dispatch } = await connected();

    socket.disconnect(4004, "Invalid ticket");
    await vi.advanceTimersByTimeAsync(1600);

    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(dispatch).not.toHaveBeenCalledWith({
      type: "SET_GATEWAY_FAILURE",
      failure: "auth",
    });
    gateway.disconnectGateway();
  });

  it("retry wakes a live socket like wake does", async () => {
    const { gateway, socket } = await connected();

    gateway.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(sentMessages(socket)).toContainEqual({ op: 3 });
    gateway.disconnectGateway();
  });
});

describe("chat gateway heartbeat", () => {
  // The real HeartbeatManager, scheduled on the fake timers: it is not stubbed
  // here, so a regression in the beat or the zombie check shows up.
  const HEARTBEAT_OP = 3;
  const ACK_OP = 6;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function openHelloedSocket() {
    const { gateway } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    // Ready, so the socket's Ready deadline is not what ends it.
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    const beats = () =>
      sentMessages(socket).filter((message) => message.op === HEARTBEAT_OP)
        .length;
    return { gateway, socket, beats };
  }

  it("beats once per server interval while the beats are acknowledged", async () => {
    const { gateway, socket, beats } = await openHelloedSocket();

    await vi.advanceTimersByTimeAsync(44_999);
    expect(beats()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(beats()).toBe(1);

    socket.message({ op: ACK_OP, d: {} });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(beats()).toBe(2);
    socket.message({ op: ACK_OP, d: {} });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(beats()).toBe(3);
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);

    gateway.disconnectGateway();
  });

  it("drops a socket that stops acknowledging after three missed beats", async () => {
    const { gateway, socket, beats } = await openHelloedSocket();

    // Beats at 45s, 90s and 135s go unanswered; the 180s check gives up.
    await vi.advanceTimersByTimeAsync(135_000);
    expect(beats()).toBe(3);
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);

    await vi.advanceTimersByTimeAsync(45_000);
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(beats()).toBe(3);

    gateway.disconnectGateway();
  });
});

describe("chat gateway sign-in failure and first-load steps", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockReset();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries a single 401 on the normal backoff without saying signed out", async () => {
    mocks.fetchSocketProtocols
      .mockRejectedValueOnce(new SocketTicketError(401))
      .mockResolvedValue([]);
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);

    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "SET_GATEWAY_FAILURE", failure: "auth" }),
    );
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "SET_GATEWAY_FAILURE", failure: "auth" }),
    );
    gateway.disconnectGateway();
  });

  it("reports auth after two 401s in a row, then retries only once a minute", async () => {
    mocks.fetchSocketProtocols.mockRejectedValue(new SocketTicketError(401));
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(1600);

    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_GATEWAY_FAILURE",
      failure: "auth",
    });
    const attemptsBefore = dispatch.mock.calls.filter(
      ([action]) => action.type === "SET_RECONNECT_ATTEMPT",
    ).length;

    await vi.advanceTimersByTimeAsync(59_000);
    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(4);
    // The slow retry is not a reconnect attempt: the strip keeps "Signed out".
    expect(
      dispatch.mock.calls.filter(
        ([action]) => action.type === "SET_RECONNECT_ATTEMPT",
      ),
    ).toHaveLength(attemptsBefore);
    gateway.disconnectGateway();
  });

  it("a 401 then a 503 is not two refusals in a row", async () => {
    mocks.fetchSocketProtocols
      .mockRejectedValueOnce(new SocketTicketError(401))
      .mockRejectedValueOnce(new SocketTicketError(503))
      .mockRejectedValueOnce(new SocketTicketError(401))
      .mockResolvedValue([]);
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(4);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "SET_GATEWAY_FAILURE", failure: "auth" }),
    );
    gateway.disconnectGateway();
  });

  it("the slow retry clears signed out once the session is back", async () => {
    mocks.fetchSocketProtocols
      .mockRejectedValueOnce(new SocketTicketError(401))
      .mockRejectedValueOnce(new SocketTicketError(401))
      .mockResolvedValue([]);
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(1600);
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "SET_GATEWAY_FAILURE",
      failure: "auth",
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_GATEWAY_FAILURE",
      failure: null,
    });
    gateway.disconnectGateway();
  });

  it("keeps retrying with backoff on other ticket failures", async () => {
    mocks.fetchSocketProtocols.mockRejectedValue(new SocketTicketError(503));
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);

    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "SET_GATEWAY_FAILURE", failure: "auth" }),
    );
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(2);
    gateway.disconnectGateway();
  });

  it("tries once more when the page comes back, and clears the failure on success", async () => {
    mocks.fetchSocketProtocols
      .mockRejectedValueOnce(new SocketTicketError(401))
      .mockRejectedValueOnce(new SocketTicketError(401))
      .mockResolvedValue([]);
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(1600);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_GATEWAY_FAILURE",
      failure: "auth",
    });

    gateway.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_GATEWAY_FAILURE",
      failure: null,
    });
    gateway.disconnectGateway();
  });

  it("reports the first-load steps: ticket, socket, ready", async () => {
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });

    const steps = dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === "SET_CONNECT_STEP")
      .map((action) => action.step);
    expect(steps).toEqual([0, 1, 2, 3]);
    gateway.disconnectGateway();
  });

  it("leaving /chat after Ready keeps step 3, so coming back is a reconnect", async () => {
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });

    gateway.disconnectGateway();
    dispatch.mockClear();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    FakeWebSocket.instances[1]!.open();

    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "SET_CONNECT_STEP" }),
    );
    gateway.disconnectGateway();
  });

  it("leaving /chat before Ready resets to step 0 for a clean cold load", async () => {
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    FakeWebSocket.instances[0]!.open();

    dispatch.mockClear();
    gateway.disconnectGateway();
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_CONNECT_STEP",
      step: 0,
    });
  });
});

describe("chat gateway frame decoding", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    mocks.bootstrapChat.mockResolvedValue(undefined);
    mocks.loadMessages.mockResolvedValue({
      messages: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  it("drops malformed frames without throwing and keeps the replay cursor", async () => {
    const { gateway, dispatch } = createFixture();
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const first = FakeWebSocket.instances[0]!;
    first.open();
    const raw = (data: unknown) =>
      first.onmessage?.({ data } as MessageEvent<string>);

    expect(() => {
      raw("not-json");
      raw("null");
      raw("[1,2]");
      raw('{"op":"8"}');
      raw(new ArrayBuffer(2));
      first.message({ op: 8, d: { heartbeat_interval: "soon" } });
      first.message({ op: 18, d: { code: 4006 } });
    }).not.toThrow();
    expect(first.sent).toEqual([]);

    first.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    // The wire bytes of Identify are unchanged by the codec. No user id: the
    // room takes it from the ticket.
    expect(first.sent).toEqual([
      '{"op":0,"d":{"name":"ChatClient","platform":"web","supports_voice_state_deltas":true}}',
    ]);
    first.message({ op: 2, d: { participant_id: "session-1" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_CONNECT_STEP",
      step: 3,
    });

    // A Dispatch that fails its schema is dropped, but its cursor counts, as
    // does the cursor of an opcode this store does not know.
    first.message({ op: 19, d: { seq: 3, event: 42 } });
    first.message({ op: 4242, d: { seq: 5 } });
    first.message({ op: 6, d: { seq: 99 } });

    gateway.wake();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(first.sent.at(-1)).toBe('{"op":3}');
    first.disconnect();

    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = FakeWebSocket.instances[1]!;
    second.open();
    second.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    expect(second.sent).toEqual([
      '{"op":7,"d":{"session_id":"session-1","seq_ack":5}}',
    ]);
    gateway.disconnectGateway();
  });

  it("builds the DM call room from the gateway user before the store user loads", async () => {
    vi.stubGlobal("document", { hasFocus: () => true });
    const setIncomingCall = vi.fn();
    const setOutgoingCall = vi.fn();
    mocks.callState = { status: "idle", setIncomingCall, setOutgoingCall };
    await signInAs("user-b");
    const { gateway } = createFixture({ withUser: false });
    gateway.initGateway("user-b");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });

    socket.message({
      op: 19,
      d: {
        seq: 1,
        event: "CALL_RING",
        data: {
          call_id: "call-1",
          caller_id: "user-a",
          caller_name: "A",
          channel_id: "dm-1",
        },
      },
    });
    socket.message(emptyRoster);
    gateway.sendCallInitiate("user-c", "dm-2");
    socket.message({
      op: 19,
      d: {
        seq: 2,
        event: "CALL_RINGING",
        data: {
          call_id: "call-2",
          callee_id: "user-c",
          callee_name: "C",
          channel_id: "dm-2",
        },
      },
    });

    expect(setIncomingCall).toHaveBeenCalledWith(
      expect.objectContaining({ voiceRoomId: "dm-call-user-a-user-b" }),
    );
    expect(setOutgoingCall).toHaveBeenCalledWith(
      expect.objectContaining({ voiceRoomId: "dm-call-user-b-user-c" }),
    );
    gateway.disconnectGateway();
    mocks.callState = {};
    vi.unstubAllGlobals();
  });

  it("prefers the gateway user over a stale store user for the DM call room", async () => {
    vi.stubGlobal("document", { hasFocus: () => true });
    const setIncomingCall = vi.fn();
    mocks.callState = { status: "idle", setIncomingCall };
    // Store still holds the previous account ("user-1") after a switch.
    await signInAs("user-b");
    const { gateway } = createFixture();
    gateway.initGateway("user-b");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });

    socket.message({
      op: 19,
      d: {
        seq: 1,
        event: "CALL_RING",
        data: {
          call_id: "call-1",
          caller_id: "user-a",
          caller_name: "A",
          channel_id: "dm-1",
        },
      },
    });

    expect(setIncomingCall).toHaveBeenCalledWith(
      expect.objectContaining({ voiceRoomId: "dm-call-user-a-user-b" }),
    );
    gateway.disconnectGateway();
    mocks.callState = {};
    vi.unstubAllGlobals();
  });
});

/** The voice snapshot after Ready; the fixture keeps the rooms it was given. */
const emptyRoster = {
  op: 19,
  d: { seq: 1, event: "VOICE_CHANNEL_STATES", data: { voice_states: {} } },
};

describe("chat gateway CALL_RING_STOP", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.clearAllMocks();
  });

  afterEach(() => {
    mocks.callState = {};
    vi.unstubAllGlobals();
  });

  async function connectWithCall(callState: {
    status: string;
    callId: string | null;
    channelId?: string;
    hasJoinedSFU?: boolean;
  }) {
    const endCall = vi.fn();
    const acceptCall = vi.fn();
    const setOutgoingCall = vi.fn();
    const { gateway } = createFixture();
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    socket.message(emptyRoster);
    mocks.callState = {
      hasJoinedSFU: false,
      ...callState,
      endCall,
      acceptCall,
      setOutgoingCall,
    };
    return { gateway, socket, endCall, acceptCall, setOutgoingCall };
  }

  function ringing(socket: FakeWebSocket, callId: string, channelId: string) {
    socket.message({
      op: 19,
      d: {
        seq: 1,
        event: "CALL_RINGING",
        data: {
          call_id: callId,
          callee_id: "user-2",
          callee_name: "Two",
          channel_id: channelId,
        },
      },
    });
  }

  function ringStop(
    socket: FakeWebSocket,
    data: { call_id: string | null; reason: string },
  ) {
    socket.message({
      op: 19,
      d: { seq: 1, event: "CALL_RING_STOP", data },
    });
  }

  it("ignores a stop for another call while a call is active", async () => {
    const { gateway, socket, endCall, acceptCall } = await connectWithCall({
      status: "active",
      callId: "call-mine",
    });

    ringStop(socket, { call_id: "call-foreign", reason: "declined" });

    expect(endCall).not.toHaveBeenCalled();
    expect(acceptCall).not.toHaveBeenCalled();
    expect(playRingStop).not.toHaveBeenCalled();
    expect(playOutgoingRingStop).not.toHaveBeenCalled();
    expect(playCallEnd).not.toHaveBeenCalled();
    expect(playCallConnect).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it.each(["declined", "cancelled", "timeout", "accepted"])(
    "keeps a rejoined call through another ring's %s stop",
    async (reason) => {
      const { gateway, socket, endCall, acceptCall } = await connectWithCall({
        status: "active",
        callId: null,
        channelId: "dm-1",
        hasJoinedSFU: true,
      });

      socket.message({
        op: 19,
        d: {
          seq: 1,
          event: "CALL_RING",
          data: {
            call_id: "call-foreign",
            caller_id: "user-3",
            caller_name: "Three",
            channel_id: "dm-3",
          },
        },
      });
      expect(sentMessages(socket)).toContainEqual({
        op: 38,
        d: { call_id: "call-foreign" },
      });
      ringStop(socket, { call_id: "call-foreign", reason });

      expect(endCall).not.toHaveBeenCalled();
      expect(acceptCall).not.toHaveBeenCalled();
      expect(playRingStop).not.toHaveBeenCalled();
      expect(playOutgoingRingStop).not.toHaveBeenCalled();
      expect(playCallEnd).not.toHaveBeenCalled();
      expect(playCallConnect).not.toHaveBeenCalled();
      gateway.disconnectGateway();
    },
  );

  it("stops the tone of a ring this tab started from a rejoined call", async () => {
    const { gateway, socket } = await connectWithCall({
      status: "active",
      callId: null,
      channelId: "dm-1",
    });

    gateway.sendCallInitiate("user-2", "dm-2");
    ringing(socket, "call-2", "dm-2");
    expect(playOutgoingRingStart).toHaveBeenCalledTimes(1);
    ringStop(socket, { call_id: "call-2", reason: "declined" });

    expect(playOutgoingRingStop).toHaveBeenCalledTimes(1);
    gateway.disconnectGateway();
  });

  it("keeps a rejoined call when the stop has no call id", async () => {
    const { gateway, socket, endCall } = await connectWithCall({
      status: "active",
      callId: null,
      channelId: "dm-1",
    });

    // An earlier call of this tab, from before it joined this one.
    gateway.sendCallAccept("call-earlier");
    ringStop(socket, { call_id: null, reason: "busy" });

    expect(endCall).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("clears an active state that has no call behind it", async () => {
    const { gateway, socket, endCall } = await connectWithCall({
      status: "active",
      callId: null,
    });

    ringStop(socket, { call_id: "call-foreign", reason: "declined" });

    expect(endCall).toHaveBeenCalledWith("declined");
    gateway.disconnectGateway();
  });

  it("still ends the call this tab is being rung for", async () => {
    const { gateway, socket, endCall } = await connectWithCall({
      status: "ringing_incoming",
      callId: "call-1",
    });

    ringStop(socket, { call_id: "call-1", reason: "cancelled" });

    expect(endCall).toHaveBeenCalledWith("cancelled");
    expect(playRingStop).toHaveBeenCalledTimes(1);
    gateway.disconnectGateway();
  });

  it("still ends the call when the stop carries the matching id", async () => {
    const { gateway, socket, endCall } = await connectWithCall({
      status: "active",
      callId: "call-mine",
    });

    ringStop(socket, { call_id: "call-mine", reason: "cancelled" });

    expect(endCall).toHaveBeenCalledWith("cancelled");
    expect(playRingStop).toHaveBeenCalledTimes(1);
    expect(playOutgoingRingStop).toHaveBeenCalledTimes(1);
    expect(playCallEnd).toHaveBeenCalledTimes(1);
    gateway.disconnectGateway();
  });

  it("says why when a ring is refused over a block, without the end tone", async () => {
    const { gateway, socket } = await connectWithCall({
      status: "idle",
      callId: null,
    });

    ringStop(socket, { call_id: null, reason: "blocked" });

    expect(playCallEnd).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("You can't call this user.", {
      account: true,
    });
    gateway.disconnectGateway();
  });

  it("names the callee when their DM setting refuses the ring", async () => {
    const { gateway, socket } = await connectWithCall({
      status: "idle",
      callId: null,
    });

    socket.message({
      op: 19,
      d: {
        seq: 1,
        event: "CALL_RING_STOP",
        data: {
          call_id: null,
          reason: "not_accepting",
          message: "Alex isn't accepting calls from you.",
        },
      },
    });

    expect(playCallEnd).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Alex isn't accepting calls from you.",
      { account: true },
    );
    gateway.disconnectGateway();
  });

  it("reopens a DM the recipient's setting closed once they write in it", async () => {
    const { gateway, socket } = await connectWithCall({
      status: "idle",
      callId: null,
    });
    useDmBlockStore
      .getState()
      .refuseNotAccepting("dm-1", "Alex isn't accepting messages from you.");

    // Our own message (another device) leaves it closed.
    const message = (authorId: string) =>
      socket.message({
        op: 19,
        d: {
          seq: 2,
          event: "MESSAGE_CREATE",
          data: {
            id: `m-${authorId}`,
            channel_id: "dm-1",
            author_id: authorId,
            content: "hi",
            created_at: "2026-11-16T00:00:00.000Z",
          },
        },
      });
    message("user-1");
    expect(useDmBlockStore.getState().notAccepting["dm-1"]).toBeDefined();
    message("user-2");
    expect(useDmBlockStore.getState().notAccepting["dm-1"]).toBeUndefined();
    gateway.disconnectGateway();
  });

  it("keeps a running call and its tones when the stop has no call id", async () => {
    const { gateway, socket, endCall } = await connectWithCall({
      status: "active",
      callId: "call-mine",
    });

    ringStop(socket, { call_id: null, reason: "busy" });

    expect(endCall).not.toHaveBeenCalled();
    expect(playRingStop).not.toHaveBeenCalled();
    expect(playOutgoingRingStop).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("joins when this tab answered the call", async () => {
    const { gateway, socket, endCall, acceptCall } = await connectWithCall({
      status: "ringing_incoming",
      callId: "call-1",
    });

    gateway.sendCallAccept("call-1");
    ringStop(socket, { call_id: "call-1", reason: "accepted" });

    expect(acceptCall).toHaveBeenCalledTimes(1);
    expect(playCallConnect).toHaveBeenCalledTimes(1);
    expect(endCall).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("ends the ring without joining when another session answered", async () => {
    const { gateway, socket, endCall, acceptCall } = await connectWithCall({
      status: "ringing_incoming",
      callId: "call-1",
    });

    ringStop(socket, { call_id: "call-1", reason: "accepted" });

    expect(acceptCall).not.toHaveBeenCalled();
    expect(endCall).toHaveBeenCalledWith("answered_elsewhere");
    expect(playRingStop).toHaveBeenCalledTimes(1);
    expect(playCallConnect).not.toHaveBeenCalled();
    expect(playCallEnd).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("keeps a tab that is already in the call's room in it", async () => {
    const { gateway, socket, endCall, acceptCall } = await connectWithCall({
      status: "active",
      callId: "call-1",
      hasJoinedSFU: true,
    });

    ringStop(socket, { call_id: "call-1", reason: "accepted" });

    expect(acceptCall).toHaveBeenCalledTimes(1);
    expect(endCall).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("joins the caller tab that started the call", async () => {
    const { gateway, socket, acceptCall, setOutgoingCall } =
      await connectWithCall({ status: "idle", callId: null });

    gateway.sendCallInitiate("user-2", "dm-2");
    ringing(socket, "call-2", "dm-2");
    expect(setOutgoingCall).toHaveBeenCalledTimes(1);
    expect(playOutgoingRingStart).toHaveBeenCalledTimes(1);
    mocks.callState = {
      ...mocks.callState,
      status: "ringing_outgoing",
      callId: "call-2",
    };
    ringStop(socket, { call_id: "call-2", reason: "accepted" });

    expect(acceptCall).toHaveBeenCalledTimes(1);
    gateway.disconnectGateway();
  });

  it("ignores a call another session of ours started", async () => {
    const { gateway, socket, acceptCall, setOutgoingCall } =
      await connectWithCall({ status: "idle", callId: null });

    ringing(socket, "call-2", "dm-2");
    expect(setOutgoingCall).not.toHaveBeenCalled();
    expect(playOutgoingRingStart).not.toHaveBeenCalled();
    for (const reason of ["accepted", "timeout", "declined"]) {
      ringStop(socket, { call_id: "call-2", reason });
    }

    // The tab stays idle: no join, no tones (endCall on idle is a no-op).
    expect(acceptCall).not.toHaveBeenCalled();
    expect(playCallConnect).not.toHaveBeenCalled();
    expect(playCallEnd).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("forgets a refused call start", async () => {
    const { gateway, socket, setOutgoingCall } = await connectWithCall({
      status: "idle",
      callId: null,
    });

    gateway.sendCallInitiate("user-2", "dm-2");
    ringStop(socket, { call_id: null, reason: "busy" });
    ringing(socket, "call-3", "dm-2");

    expect(setOutgoingCall).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  /** Our op 36 went out; the socket drops and a new one is opened. */
  async function startThenDrop() {
    const call = await connectWithCall({ status: "idle", callId: null });
    call.gateway.sendCallInitiate("user-2", "dm-2");
    expect(sentMessages(call.socket)).toContainEqual({
      op: 36,
      d: { target_user_id: "user-2", channel_id: "dm-2" },
    });
    call.socket.disconnect();
    call.gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const next = FakeWebSocket.instances.at(-1)!;
    next.open();
    next.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    return { ...call, next };
  }

  it.each([
    ["a Resume that replays no ring", { op: 9, d: {} }],
    ["a fresh Ready", { op: 2, d: { participant_id: "session-2" } }],
  ])("forgets a call start lost with its socket after %s", async (_, frame) => {
    const { gateway, next, setOutgoingCall } = await startThenDrop();
    // The server never got our op 36.
    next.message(frame);
    // Another session of ours calls the same DM.
    ringing(next, "call-3", "dm-2");

    expect(setOutgoingCall).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("takes up the ring a Resume replays for a call start and joins it", async () => {
    const { gateway, next, setOutgoingCall, acceptCall } =
      await startThenDrop();
    // The server took our op 36; its CALL_RINGING missed the old socket and
    // is replayed before Resumed.
    ringing(next, "call-2", "dm-2");
    next.message({ op: 9, d: {} });

    expect(setOutgoingCall).toHaveBeenCalledTimes(1);
    expect(playOutgoingRingStart).toHaveBeenCalledTimes(1);
    mocks.callState = {
      ...mocks.callState,
      status: "ringing_outgoing",
      callId: "call-2",
    };
    ringStop(next, { call_id: "call-2", reason: "accepted" });

    expect(acceptCall).toHaveBeenCalledTimes(1);
    gateway.disconnectGateway();
  });

  it("does not keep a call start for later while the connection is away", async () => {
    const { gateway, socket } = await connectWithCall({
      status: "idle",
      callId: null,
    });
    socket.disconnect();

    gateway.sendCallInitiate("user-2", "dm-2");
    expect(toast.error).toHaveBeenCalledWith(
      "Not connected. Try calling again in a moment.",
      { id: "start-call", account: true },
    );
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const next = FakeWebSocket.instances.at(-1)!;
    next.open();
    next.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    next.message({ op: 2, d: { participant_id: "session-2" } });

    expect(sentMessages(next).map(({ op }) => op)).not.toContain(36);
    gateway.disconnectGateway();
  });

  it("forgets a call start when the gateway disconnects", async () => {
    const { gateway, setOutgoingCall } = await connectWithCall({
      status: "idle",
      callId: null,
    });

    gateway.sendCallInitiate("user-2", "dm-2");
    gateway.disconnectGateway();
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const next = FakeWebSocket.instances.at(-1)!;
    next.open();
    next.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    next.message({ op: 2, d: { participant_id: "session-2" } });
    ringing(next, "call-3", "dm-2");

    expect(setOutgoingCall).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("keeps the existing behaviour when the store has no call id", async () => {
    const { gateway, socket, endCall } = await connectWithCall({
      status: "ringing_outgoing",
      callId: null,
      channelId: "dm-1",
    });

    ringStop(socket, { call_id: "call-x", reason: "cancelled" });

    expect(endCall).toHaveBeenCalledWith("cancelled");
    gateway.disconnectGateway();
  });
});

describe("chat gateway starting a call from another one", () => {
  let calls: typeof CallStoreModule.useCallStore;

  beforeEach(async () => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.clearAllMocks();
    calls = (await vi.importActual<typeof CallStoreModule>("./useCallStore"))
      .useCallStore;
    mocks.callStore = calls;
  });

  afterEach(() => {
    calls.getState().reset();
    mocks.callStore = null;
    vi.unstubAllGlobals();
  });

  /** `members`: who is in the voice room of dm-1, once that is known. */
  async function connect(members?: string[], state = {}, roster = true) {
    const { gateway, dispatch } = createFixture({
      overrides: {
        voiceChannelStates: members
          ? {
              "dm-1": members.map((user_id) => ({
                user_id,
                name: user_id,
                self_mute: false,
                self_deaf: false,
                self_video: false,
                self_stream: false,
                ...state,
              })),
            }
          : {},
      },
    });
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    if (roster) socket.message(emptyRoster);
    const event = (name: string, data: Record<string, string | null>) =>
      socket.message({ op: 19, d: { seq: 1, event: name, data } });
    return { gateway, dispatch, socket, event };
  }

  function inCall(
    callId: string | null,
    status: "active" | "ringing_outgoing" = "active",
  ) {
    calls.setState({
      status,
      callId,
      channelId: "dm-1",
      voiceRoomId: "room-1",
      remoteUser: { id: "user-9", username: "nine" },
      hasJoinedSFU: status === "active",
    });
  }

  const newRing = {
    call_id: "call-new",
    callee_id: "user-2",
    callee_name: "Two",
    channel_id: "dm-2",
  };
  const callOps = (socket: FakeWebSocket) =>
    sentMessages(socket)
      .filter(({ op }) => op >= 36 && op <= 39)
      .map(({ op, d }) => [op, d?.call_id ?? d?.channel_id]);
  const last = (mock: unknown) =>
    vi.mocked(mock as () => void).mock.invocationCallOrder.at(-1) ?? 0;

  /** As "Join voice" in another DM does, once the own ring is left. */
  const joinElsewhere = () =>
    calls.getState().joinRunningCall({
      remoteUser: { id: "user-5", username: "five" },
      channelId: "dm-5",
      voiceRoomId: "room-5",
      joinedAt: 1,
    });

  it.each(["cancelled", "accepted", "declined", "timeout"])(
    "ends its own ring for a call joined elsewhere, which its %s stop leaves alone",
    async (reason) => {
      const { gateway, socket, event } = await connect();
      gateway.sendCallInitiate("user-2", "dm-2");
      event("CALL_RINGING", newRing);

      gateway.leaveOwnRing();
      expect(calls.getState()).toMatchObject({
        status: "idle",
        endReason: "switched",
      });
      expect(callOps(socket)).toEqual([
        [36, "dm-2"],
        [39, "call-new"],
      ]);
      expect(last(playOutgoingRingStop)).toBeGreaterThan(
        last(playOutgoingRingStart),
      );
      joinElsewhere();
      const joined = calls.getState();
      event("CALL_RING_STOP", { call_id: "call-new", reason });
      expect(calls.getState()).toEqual(joined);
      gateway.disconnectGateway();
    },
  );

  it("ends a ring it left before the answer, once the answer names it", async () => {
    const { gateway, socket, event } = await connect();
    gateway.sendCallInitiate("user-2", "dm-2");

    gateway.leaveOwnRing();
    joinElsewhere();
    const joined = calls.getState();
    vi.mocked(playOutgoingRingStart).mockClear();
    event("CALL_RINGING", newRing);

    expect(callOps(socket)).toEqual([
      [36, "dm-2"],
      [39, "call-new"],
    ]);
    event("CALL_RING_STOP", { call_id: "call-new", reason: "cancelled" });
    expect(calls.getState()).toEqual(joined);
    expect(playOutgoingRingStart).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("keeps the call joined elsewhere when the ring it left is refused", async () => {
    const { gateway, event } = await connect();
    gateway.sendCallInitiate("user-2", "dm-2");

    gateway.leaveOwnRing();
    joinElsewhere();
    const joined = calls.getState();
    event("CALL_RING_STOP", { call_id: null, reason: "busy" });
    expect(calls.getState()).toEqual(joined);

    // Only that one: the next ring is this tab's own again.
    gateway.sendCallInitiate("user-2", "dm-2");
    event("CALL_RINGING", newRing);
    expect(calls.getState()).toMatchObject({
      status: "ringing_outgoing",
      callId: "call-new",
    });
    gateway.disconnectGateway();
  });

  it.each(["busy", "unavailable", "blocked", "not_accepting"])(
    "keeps an incoming ring when its own call is refused (%s)",
    async (reason) => {
      const { gateway, event } = await connect();
      gateway.sendCallInitiate("user-2", "dm-2");
      event("CALL_RING", {
        call_id: "call-in",
        caller_id: "user-3",
        caller_name: "three",
        channel_id: "dm-3",
      });
      const rung = calls.getState();
      expect(rung).toMatchObject({
        status: "ringing_incoming",
        callId: "call-in",
      });
      vi.mocked(playRingStop).mockClear();

      event("CALL_RING_STOP", { call_id: null, reason });
      expect(calls.getState()).toEqual(rung);
      expect(playRingStop).not.toHaveBeenCalled();
      // The own call is over: what comes for it later is not ours.
      event("CALL_RINGING", newRing);
      expect(calls.getState()).toEqual(rung);

      event("CALL_RING_STOP", { call_id: "call-in", reason: "cancelled" });
      expect(calls.getState().status).toBe("idle");
      expect(playRingStop).toHaveBeenCalledOnce();
      gateway.disconnectGateway();
    },
  );

  it("ends no incoming ring with a stop that names none", async () => {
    const { gateway, event } = await connect();
    event("CALL_RING", {
      call_id: "call-in",
      caller_id: "user-3",
      caller_name: "three",
      channel_id: "dm-3",
    });
    const rung = calls.getState();
    vi.mocked(playRingStop).mockClear();
    event("CALL_RING_STOP", { call_id: null, reason: "busy" });
    expect(calls.getState()).toEqual(rung);
    expect(playRingStop).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("cancels an own call that starts to ring once another is answered", async () => {
    const { gateway, socket, event } = await connect();
    gateway.sendCallInitiate("user-2", "dm-2");
    event("CALL_RING", {
      call_id: "call-in",
      caller_id: "user-3",
      caller_name: "three",
      channel_id: "dm-3",
    });
    gateway.sendCallAccept("call-in");
    event("CALL_RING_STOP", { call_id: "call-in", reason: "accepted" });
    const answered = calls.getState();
    expect(answered.status).toBe("active");

    event("CALL_RINGING", newRing);
    expect(calls.getState()).toEqual(answered);
    expect(playOutgoingRingStart).not.toHaveBeenCalled();
    expect(callOps(socket)).toEqual([
      [36, "dm-2"],
      [37, "call-in"],
      [39, "call-new"],
    ]);
    gateway.disconnectGateway();
  });

  it.each(["ringing_outgoing", "ringing_incoming"])(
    "keeps a ring (%s) over a Resume and ends it with a fresh session",
    async (status) => {
      const { gateway, socket, event } = await connect();
      if (status === "ringing_outgoing") {
        gateway.sendCallInitiate("user-2", "dm-2");
        event("CALL_RINGING", newRing);
      } else {
        event("CALL_RING", {
          call_id: "call-new",
          caller_id: "user-2",
          caller_name: "two",
          channel_id: "dm-2",
        });
      }
      const rung = calls.getState();
      expect(rung).toMatchObject({ status, callId: "call-new" });
      async function reopen(old: FakeWebSocket) {
        old.disconnect();
        gateway.initGateway("user-1");
        await new Promise((resolve) => setTimeout(resolve, 0));
        const next = FakeWebSocket.instances.at(-1)!;
        next.open();
        next.message({ op: 8, d: { heartbeat_interval: 45_000 } });
        return next;
      }

      const resumed = await reopen(socket);
      resumed.message({ op: 9, d: {} });
      expect(calls.getState()).toEqual(rung);

      vi.mocked(playRingStop).mockClear();
      vi.mocked(playOutgoingRingStop).mockClear();
      const fresh = await reopen(resumed);
      fresh.message({ op: 2, d: { participant_id: "session-2" } });
      expect(calls.getState().status).toBe("idle");
      expect(playRingStop).toHaveBeenCalledOnce();
      expect(playOutgoingRingStop).toHaveBeenCalledOnce();
      expect(callOps(fresh)).toEqual(
        status === "ringing_outgoing" ? [[39, "call-new"]] : [],
      );
      gateway.disconnectGateway();
    },
  );

  describe("a ring whose stop got lost", () => {
    afterEach(() => vi.useRealTimers());

    const wait = (seconds: number) =>
      vi.advanceTimersByTimeAsync(seconds * 1000);
    /** Sleep: the clock goes on, no timer fires. */
    const sleep = (seconds: number) =>
      vi.setSystemTime(Date.now() + seconds * 1000);
    const incoming = (call_id: string, from = "user-2", channel_id = "dm-2") =>
      [
        "CALL_RING",
        { call_id, caller_id: from, caller_name: from, channel_id },
      ] as const;

    type Connected = Awaited<ReturnType<typeof connect>>;
    async function ring(way: string): Promise<Connected> {
      const connected = await connect();
      vi.useFakeTimers();
      if (way === "outgoing") {
        connected.gateway.sendCallInitiate("user-2", "dm-2");
        connected.event("CALL_RINGING", newRing);
      } else {
        connected.event(...incoming("call-new"));
      }
      expect(calls.getState()).toMatchObject({
        status: `ringing_${way}`,
        callId: "call-new",
      });
      vi.mocked(playRingStop).mockClear();
      vi.mocked(playOutgoingRingStop).mockClear();
      return connected;
    }

    /** The connection comes back; `frame` is the server's first answer. */
    async function reopen(
      { gateway, socket }: Connected,
      frame: { op: number; d?: unknown },
    ) {
      socket.disconnect();
      gateway.initGateway("user-1");
      await vi.advanceTimersByTimeAsync(0);
      const next = FakeWebSocket.instances.at(-1)!;
      expect(next).not.toBe(socket);
      next.open();
      next.message({ op: 8, d: { heartbeat_interval: 45_000 } });
      next.message(frame);
      return next;
    }
    const resumed = { op: 9, d: {} };
    const stop = (
      socket: FakeWebSocket,
      reason: string,
      call_id = "call-new",
    ) =>
      socket.message({
        op: 19,
        d: { seq: 2, event: "CALL_RING_STOP", data: { call_id, reason } },
      });

    it.each(["incoming", "outgoing"])(
      "ends by itself after 40 seconds (%s), cancelling only an own ring",
      async (way) => {
        const { gateway, socket } = await ring(way);
        const sent = callOps(socket);
        await wait(39);
        expect(calls.getState().status).toBe(`ringing_${way}`);
        expect(playRingStop).not.toHaveBeenCalled();
        expect(playOutgoingRingStop).not.toHaveBeenCalled();

        await wait(2);
        expect(calls.getState()).toMatchObject({
          status: "idle",
          endReason: "disconnected",
        });
        expect(playRingStop).toHaveBeenCalledOnce();
        expect(playOutgoingRingStop).toHaveBeenCalledOnce();
        expect(playCallEnd).not.toHaveBeenCalled();
        expect(callOps(socket)).toEqual(
          way === "outgoing" ? [...sent, [39, "call-new"]] : sent,
        );
        gateway.disconnectGateway();
      },
    );

    it("ends also once the gateway has stopped for good", async () => {
      const { gateway } = await ring("incoming");
      gateway.disconnectGateway();
      await wait(41);
      expect(calls.getState().status).toBe("idle");
      expect(playRingStop).toHaveBeenCalledOnce();
    });

    it.each([
      ["incoming", "after its time"],
      ["outgoing", "after its time"],
      ["incoming", "on waking, before any timer"],
      ["outgoing", "on waking, before any timer"],
    ])(
      "joins nothing on an accepted that comes late (%s, %s)",
      async (way, when) => {
        const connected = await ring(way);
        if (way === "incoming") connected.gateway.sendCallAccept("call-new");
        if (when === "after its time") await wait(41);
        else sleep(3600);
        stop(connected.socket, "accepted");
        expect(calls.getState()).toMatchObject({
          status: "idle",
          hasJoinedSFU: false,
          endReason: "disconnected",
        });
        expect(playCallConnect).not.toHaveBeenCalled();
        expect(playRingStop).toHaveBeenCalled();
        expect(playOutgoingRingStop).toHaveBeenCalled();
        connected.gateway.disconnectGateway();
      },
    );

    it.each(["incoming", "outgoing"])(
      "still joins on an accepted after 35 seconds (%s)",
      async (way) => {
        const { gateway, socket } = await ring(way);
        if (way === "incoming") gateway.sendCallAccept("call-new");
        await wait(35);
        stop(socket, "accepted");
        const joined = calls.getState();
        expect(joined).toMatchObject({ status: "active", hasJoinedSFU: true });
        // The ring's time running out later is nothing to the call.
        await wait(60);
        expect(calls.getState()).toEqual(joined);
        stop(socket, "accepted");
        expect(calls.getState().status).toBe("active");
        gateway.disconnectGateway();
      },
    );

    it("counts an own ring from the press, not from a replay long after", async () => {
      const connected = await connect();
      vi.useFakeTimers();
      connected.gateway.sendCallInitiate("user-2", "dm-2");
      sleep(60);
      connected.event("CALL_RINGING", newRing);
      stop(connected.socket, "accepted");
      expect(calls.getState()).toMatchObject({
        status: "idle",
        hasJoinedSFU: false,
      });
      connected.gateway.disconnectGateway();
    });

    it("lasts no longer when the clock is set back after the press", async () => {
      const connected = await connect();
      vi.useFakeTimers();
      connected.gateway.sendCallInitiate("user-2", "dm-2");
      sleep(-3600);
      connected.event("CALL_RINGING", newRing);
      await wait(41);
      expect(calls.getState().status).toBe("idle");
      connected.gateway.disconnectGateway();
    });

    it("gets its full time again when the server sends it again", async () => {
      const { gateway, event } = await ring("incoming");
      await wait(30);
      event(...incoming("call-new"));
      await wait(35);
      expect(calls.getState().status).toBe("ringing_incoming");
      await wait(6);
      expect(calls.getState().status).toBe("idle");
      gateway.disconnectGateway();
    });

    it("leaves the next ring its own time", async () => {
      const { gateway, socket, event } = await ring("incoming");
      await wait(20);
      stop(socket, "cancelled");
      event(...incoming("call-next", "user-3", "dm-3"));
      await wait(35);
      expect(calls.getState()).toMatchObject({
        status: "ringing_incoming",
        callId: "call-next",
      });
      await wait(6);
      expect(calls.getState().status).toBe("idle");
      gateway.disconnectGateway();
    });

    it("joins when it was answered offline and is rung again in time", async () => {
      const connected = await ring("incoming");
      connected.socket.disconnect();
      connected.gateway.sendCallAccept("call-new");
      await wait(1);
      const next = await reopen(connected, {
        op: 2,
        d: { participant_id: "session-2" },
      });
      expect(callOps(next)).toEqual([[37, "call-new"]]);
      const [event, data] = incoming("call-new");
      next.message({ op: 19, d: { seq: 1, event, data } });
      stop(next, "accepted");
      expect(calls.getState()).toMatchObject({
        status: "active",
        callId: "call-new",
      });
      connected.gateway.disconnectGateway();
    });

    it("opens no empty call on a late accepted after Decline", async () => {
      const connected = await ring("incoming");
      connected.gateway.sendCallAccept("call-new");
      connected.socket.disconnect();
      // As the Decline buttons do.
      connected.gateway.sendCallDecline("call-new");
      calls.getState().endCall("declined");
      const next = await reopen(connected, resumed);
      stop(next, "accepted");
      expect(calls.getState()).toMatchObject({
        status: "idle",
        endReason: "declined",
      });
      expect(playCallConnect).not.toHaveBeenCalled();

      const sent = callOps(next);
      const [event, data] = incoming("call-next", "user-3", "dm-3");
      next.message({ op: 19, d: { seq: 3, event, data } });
      expect(calls.getState()).toMatchObject({
        status: "ringing_incoming",
        callId: "call-next",
      });
      expect(callOps(next)).toEqual(sent);
      connected.gateway.disconnectGateway();
    });

    it("opens no empty call when a fresh session ended the own ring first", async () => {
      const connected = await ring("outgoing");
      const next = await reopen(connected, {
        op: 2,
        d: { participant_id: "session-2" },
      });
      expect(calls.getState().status).toBe("idle");
      stop(next, "accepted");
      expect(calls.getState().status).toBe("idle");
      expect(playCallConnect).not.toHaveBeenCalled();
      connected.gateway.disconnectGateway();
    });

    it.each([
      ["a declined ring", "incoming", "accepted"],
      ["a declined ring", "incoming", "expired"],
      ["a declined ring", "incoming", "declined"],
      ["an own ring a fresh session ended", "outgoing", "accepted"],
      ["an own ring a fresh session ended", "outgoing", "cancelled"],
    ])(
      "leaves a call joined since alone: %s (%s, %s)",
      async (_, way, reason) => {
        const connected = await ring(way);
        connected.socket.disconnect();
        if (way === "incoming") {
          connected.gateway.sendCallAccept("call-new");
          connected.gateway.sendCallDecline("call-new");
          calls.getState().endCall("declined");
        }
        const next = await reopen(
          connected,
          way === "incoming"
            ? resumed
            : { op: 2, d: { participant_id: "session-2" } },
        );
        joinElsewhere();
        const joined = calls.getState();
        stop(next, reason);
        expect(calls.getState()).toEqual(joined);
        expect(playCallConnect).not.toHaveBeenCalled();
        connected.gateway.disconnectGateway();
      },
    );

    // An answer pressed offline goes out on the way back; the server knows
    // no such ring any more and says "expired".
    it.each([
      ["nothing else", () => {}],
      [
        "another ring",
        (next: FakeWebSocket) => {
          const [event, data] = incoming("call-next", "user-3", "dm-3");
          next.message({ op: 19, d: { seq: 1, event, data } });
        },
      ],
      ["a call joined by its DM", () => joinElsewhere()],
      [
        "a call answered since",
        (next: FakeWebSocket, gateway: Connected["gateway"]) => {
          const [event, data] = incoming("call-next", "user-3", "dm-3");
          next.message({ op: 19, d: { seq: 1, event, data } });
          gateway.sendCallAccept("call-next");
          stop(next, "accepted", "call-next");
        },
      ],
    ])(
      "is not touched by the reply to a late answer, with %s going on",
      async (_, goOn) => {
        const connected = await ring("incoming");
        connected.socket.disconnect();
        connected.gateway.sendCallAccept("call-new");
        await wait(41);
        expect(calls.getState().status).toBe("idle");
        const next = await reopen(connected, resumed);
        expect(callOps(next)).toEqual([[37, "call-new"]]);
        goOn(next, connected.gateway);
        const before = calls.getState();
        vi.mocked(playCallEnd).mockClear();
        stop(next, "expired");
        expect(calls.getState()).toEqual(before);
        expect(playCallEnd).not.toHaveBeenCalled();
        connected.gateway.disconnectGateway();
      },
    );
  });

  it("keeps a call it answered when its own call is refused after that", async () => {
    const { gateway, event } = await connect();
    gateway.sendCallInitiate("user-2", "dm-2");
    event("CALL_RING", {
      call_id: "call-in",
      caller_id: "user-3",
      caller_name: "three",
      channel_id: "dm-3",
    });
    gateway.sendCallAccept("call-in");
    event("CALL_RING_STOP", { call_id: "call-in", reason: "accepted" });
    const answered = calls.getState();
    expect(answered.status).toBe("active");

    event("CALL_RING_STOP", { call_id: null, reason: "unavailable" });
    expect(calls.getState()).toEqual(answered);
    gateway.disconnectGateway();
  });

  it.each([
    ["busy", "One of you is already in a call. Try again in a moment."],
    ["unavailable", "They can't be reached right now. Try again later."],
  ])(
    "says why a call is refused (%s), but not for a ring it left",
    async (reason, text) => {
      const { gateway, event } = await connect();
      gateway.sendCallInitiate("user-2", "dm-2");
      event("CALL_RING_STOP", { call_id: null, reason });
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(text, {
        account: true,
      });

      gateway.sendCallInitiate("user-2", "dm-2");
      gateway.leaveOwnRing();
      event("CALL_RING_STOP", { call_id: null, reason });
      expect(toast.error).toHaveBeenCalledOnce();
      gateway.disconnectGateway();
    },
  );

  it("says nothing when a call is refused as invalid", async () => {
    const { gateway, event } = await connect();
    gateway.sendCallInitiate("user-2", "dm-2");
    event("CALL_RING_STOP", { call_id: null, reason: "invalid" });
    expect(toast.error).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it.each(["ringing_outgoing", "ringing_incoming"])(
    "keeps a ring (%s) when the other person shows as offline, until its stop",
    async (status) => {
      const { gateway, dispatch, event } = await connect();
      if (status === "ringing_outgoing") {
        gateway.sendCallInitiate("user-2", "dm-2");
        event("CALL_RINGING", newRing);
      } else {
        event("CALL_RING", {
          call_id: "call-new",
          caller_id: "user-2",
          caller_name: "two",
          channel_id: "dm-2",
        });
      }
      const rung = calls.getState();
      expect(rung).toMatchObject({ status, callId: "call-new" });
      vi.mocked(playRingStop).mockClear();
      vi.mocked(playOutgoingRingStop).mockClear();

      // Someone who switches to invisible looks the same.
      event("PRESENCE_UPDATE", { user_id: "user-2", status: "offline" });
      expect(dispatch).toHaveBeenCalledWith({
        type: "USER_OFFLINE",
        userId: "user-2",
      });
      expect(calls.getState()).toEqual(rung);
      expect(playRingStop).not.toHaveBeenCalled();
      expect(playOutgoingRingStop).not.toHaveBeenCalled();
      expect(playCallEnd).not.toHaveBeenCalled();

      event("CALL_RING_STOP", { call_id: "call-new", reason: "disconnected" });
      expect(calls.getState().status).toBe("idle");
      expect(playRingStop).toHaveBeenCalledOnce();
      expect(playOutgoingRingStop).toHaveBeenCalledOnce();
      expect(playCallEnd).toHaveBeenCalledOnce();
      gateway.disconnectGateway();
    },
  );

  it("leaves a call and another's ring alone where it has none of its own", async () => {
    const { gateway, socket } = await connect();
    for (const status of ["active", "ringing_incoming"] as const) {
      inCall("call-old");
      calls.setState({ status });
      const before = calls.getState();
      gateway.leaveOwnRing();
      expect(calls.getState()).toEqual(before);
    }
    expect(callOps(socket)).toEqual([]);
    gateway.disconnectGateway();
  });

  it.each(
    ["call-old", null].flatMap((callId) =>
      ["declined", "timeout", "accepted"].map((reason) => ({ callId, reason })),
    ),
  )(
    "leaves call $callId for the new one, which is $reason",
    async ({ callId, reason }) => {
      const { gateway, socket, event } = await connect();
      inCall(callId);

      gateway.sendCallInitiate("user-2", "dm-2");
      expect(calls.getState()).toMatchObject({
        status: "idle",
        endReason: "switched",
      });
      event("CALL_RINGING", newRing);
      expect(calls.getState()).toMatchObject({
        status: "ringing_outgoing",
        callId: "call-new",
        channelId: "dm-2",
      });
      event("CALL_RING_STOP", { call_id: "call-new", reason });

      expect(calls.getState()).toMatchObject({
        status: "active",
        callId: "call-new",
        channelId: "dm-2",
        hasJoinedSFU: true,
      });
      expect(last(playOutgoingRingStart)).toBeGreaterThan(0);
      expect(last(playOutgoingRingStop)).toBeGreaterThan(
        last(playOutgoingRingStart),
      );
      expect(playCallEnd).not.toHaveBeenCalled();
      expect(callOps(socket)).toEqual([[36, "dm-2"]]);
      gateway.disconnectGateway();
    },
  );

  it("cancels its earlier ring before the new one", async () => {
    const { gateway, socket, event } = await connect();
    inCall("call-old", "ringing_outgoing");

    gateway.sendCallInitiate("user-2", "dm-2");
    expect(callOps(socket)).toEqual([
      [39, "call-old"],
      [36, "dm-2"],
    ]);
    expect(playOutgoingRingStop).toHaveBeenCalled();
    event("CALL_RING_STOP", { call_id: "call-old", reason: "cancelled" });
    event("CALL_RINGING", newRing);

    expect(calls.getState()).toMatchObject({
      status: "ringing_outgoing",
      callId: "call-new",
    });
    expect(playCallEnd).not.toHaveBeenCalled();
    expect(last(playOutgoingRingStart)).toBeGreaterThan(
      last(playOutgoingRingStop),
    );
    gateway.disconnectGateway();
  });

  it("ignores a late answer to the ring it left", async () => {
    const { gateway, event } = await connect();
    gateway.sendCallInitiate("user-9", "dm-1");
    event("CALL_RINGING", {
      ...newRing,
      call_id: "call-old",
      callee_id: "user-9",
      channel_id: "dm-1",
    });

    gateway.sendCallInitiate("user-2", "dm-2");
    event("CALL_RING_STOP", { call_id: "call-old", reason: "accepted" });
    expect(calls.getState().status).toBe("idle");
    event("CALL_RINGING", newRing);

    expect(calls.getState()).toMatchObject({
      status: "ringing_outgoing",
      callId: "call-new",
      channelId: "dm-2",
    });
    gateway.disconnectGateway();
  });

  it("leaves its earlier ring of the same DM alone", async () => {
    const { gateway, socket } = await connect();
    inCall("call-old", "ringing_outgoing");

    gateway.sendCallInitiate("user-9", "dm-1");

    expect(calls.getState()).toMatchObject({
      status: "ringing_outgoing",
      callId: "call-old",
      hasJoinedSFU: false,
    });
    expect(callOps(socket)).toEqual([]);
    gateway.disconnectGateway();
  });

  it.each([
    ["the ringing person's own DM", "user-3", "dm-3", []],
    ["another DM", "user-9", "dm-1", []],
    ["a DM whose call the other person is in", "user-9", "dm-1", ["user-9"]],
  ])(
    "keeps an incoming ring when the call button is pressed in %s",
    async (_, userId, channelId, members) => {
      const { gateway, socket } = await connect(members);
      calls.getState().setIncomingCall({
        callId: "call-in",
        remoteUser: { id: "user-3", username: "three" },
        channelId: "dm-3",
        voiceRoomId: "room-3",
      });
      const ring = calls.getState();
      const leaveVoice = vi.fn();

      gateway.sendCallInitiate(userId, channelId, leaveVoice);

      expect(calls.getState()).toEqual(ring);
      expect(callOps(socket)).toEqual([]);
      expect(leaveVoice).not.toHaveBeenCalled();
      expect(toast.info).toHaveBeenCalledWith(
        "Answer or decline the incoming call first.",
        { id: "start-call", account: true },
      );
      gateway.disconnectGateway();
    },
  );

  it("neither ends nor rings a call the other person is in", async () => {
    const { gateway, socket } = await connect(["user-1", "user-9"]);
    inCall("call-old");

    gateway.sendCallInitiate("user-9", "dm-1");

    expect(calls.getState()).toMatchObject({
      status: "active",
      callId: "call-old",
    });
    expect(callOps(socket)).toEqual([]);
    gateway.disconnectGateway();
  });

  it.each([
    ["the other person is not in", ["user-1"]],
    ["nobody is known to be in", undefined],
  ])("rings again from a call %s", async (_, members) => {
    const { gateway, socket, event } = await connect(members);
    inCall("call-old");

    gateway.sendCallInitiate("user-9", "dm-1");
    event("CALL_RINGING", {
      ...newRing,
      callee_id: "user-9",
      channel_id: "dm-1",
    });

    expect(callOps(socket)).toEqual([[36, "dm-1"]]);
    expect(calls.getState()).toMatchObject({
      status: "ringing_outgoing",
      callId: "call-new",
      channelId: "dm-1",
    });
    gateway.disconnectGateway();
  });

  it.each([
    ["no call", null],
    ["another DM's call", "active"],
    ["another DM's ring", "ringing_outgoing"],
  ] as const)(
    "joins the call the other person is in, coming from %s",
    async (_, status) => {
      const { gateway, socket, dispatch } = await connect(["user-9"]);
      if (status) {
        inCall("call-old", status);
        calls.setState({ channelId: "dm-3", voiceRoomId: "room-3" });
      }

      gateway.sendCallInitiate("user-9", "dm-1");

      expect(calls.getState()).toMatchObject({
        status: "active",
        callId: null,
        channelId: "dm-1",
        voiceRoomId: "dm-call-user-1-user-9",
        remoteUser: { id: "user-9", username: "user-9" },
        hasJoinedSFU: true,
        endReason: null,
      });
      expect(callOps(socket)).toEqual(
        status === "ringing_outgoing" ? [[39, "call-old"]] : [],
      );
      expect(playOutgoingRingStop).toHaveBeenCalledTimes(
        status === "ringing_outgoing" ? 1 : 0,
      );
      expect(dispatch).toHaveBeenCalledWith({
        type: "SWITCH_SERVER",
        serverId: "@me",
        channelId: "dm-1",
      });
      gateway.disconnectGateway();
    },
  );

  it("rings from no call someone who lost their connection to the DM's call", async () => {
    const { gateway, socket } = await connect(["user-9"], { connected: false });

    gateway.sendCallInitiate("user-9", "dm-1");

    expect(callOps(socket)).toEqual([[36, "dm-1"]]);
    expect(calls.getState().status).toBe("idle");
    gateway.disconnectGateway();
  });

  it("waits for the roster after a reload, then joins the call they are in", async () => {
    const { gateway, socket } = await connect(["user-9"], {}, false);
    const leaveVoice = vi.fn();

    gateway.sendCallInitiate("user-9", "dm-1", leaveVoice);
    expect(leaveVoice).not.toHaveBeenCalled();
    expect(calls.getState().status).toBe("idle");
    expect(toast.error).toHaveBeenCalledWith(
      "Not connected. Try calling again in a moment.",
      { id: "start-call", account: true },
    );
    socket.message(emptyRoster);
    gateway.sendCallInitiate("user-9", "dm-1", leaveVoice);
    expect(leaveVoice).toHaveBeenCalledOnce();

    expect(calls.getState()).toMatchObject({
      status: "active",
      channelId: "dm-1",
    });
    expect(callOps(socket)).toEqual([]);
    gateway.disconnectGateway();
  });

  describe("pressed again before the ring is answered", () => {
    afterEach(() => vi.restoreAllMocks());

    /** The page's clock, which `press` moves on. */
    async function pressing(members?: string[]) {
      let now = 1_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      const connected = await connect(members);
      const leaveVoice = vi.fn();
      return {
        ...connected,
        leaveVoice,
        press: (afterMs = 0, channelId = "dm-2", userId = "user-2") => {
          now += afterMs;
          connected.gateway.sendCallInitiate(userId, channelId, leaveVoice);
        },
      };
    }

    it("rings once, and takes up that ring", async () => {
      const { gateway, socket, event, press, leaveVoice } = await pressing();
      press();
      press(300);
      press(300, "dm-3");
      expect(leaveVoice).toHaveBeenCalledOnce();
      event("CALL_RINGING", newRing);

      expect(callOps(socket)).toEqual([[36, "dm-2"]]);
      expect(calls.getState()).toMatchObject({
        status: "ringing_outgoing",
        callId: "call-new",
      });
      gateway.disconnectGateway();
    });

    it("rings again when no answer came in 10 seconds", async () => {
      const { gateway, socket, press } = await pressing();
      press();
      press(9_999);
      expect(callOps(socket)).toHaveLength(1);
      press(1);

      expect(callOps(socket)).toHaveLength(2);
      gateway.disconnectGateway();
    });

    it("rings again at once after a refusal", async () => {
      const { gateway, socket, press } = await pressing();
      press();
      socket.message({
        op: 19,
        d: {
          seq: 1,
          event: "CALL_RING_STOP",
          data: { call_id: null, reason: "unavailable" },
        },
      });
      press(300);

      expect(callOps(socket)).toHaveLength(2);
      gateway.disconnectGateway();
    });

    it("ignores the late answer to a ring once it joined the call", async () => {
      const { gateway, event, press } = await pressing(["user-9"]);
      press();
      press(10_000, "dm-1", "user-9");
      expect(calls.getState()).toMatchObject({
        status: "active",
        channelId: "dm-1",
      });
      event("CALL_RINGING", newRing);

      expect(playOutgoingRingStart).not.toHaveBeenCalled();
      gateway.disconnectGateway();
    });

    it("says so when the server takes no more rings for now", async () => {
      const { gateway, socket, press } = await pressing();
      press();
      const limited = { code: 4290, message: "Operation rate limit exceeded" };
      socket.message({ op: 18, d: { ...limited, op: 7 } });
      expect(toast.error).not.toHaveBeenCalled();
      press(300);
      expect(callOps(socket)).toHaveLength(1);
      socket.message({ op: 18, d: { ...limited, op: 36 } });

      expect(toast.error).toHaveBeenCalledWith(
        "Too many calls in a row. Try again in a minute.",
        { account: true },
      );
      press(300);
      expect(callOps(socket)).toHaveLength(2);
      gateway.disconnectGateway();
    });
  });

  it("rings someone again whose connection to the call was lost", async () => {
    const { gateway, socket } = await connect(["user-1", "user-9"], {
      connected: false,
    });
    inCall("call-old");

    gateway.sendCallInitiate("user-9", "dm-1");

    expect(callOps(socket)).toEqual([[36, "dm-1"]]);
    gateway.disconnectGateway();
  });

  it("keeps the call when the new ring cannot go out", async () => {
    const { gateway, socket } = await connect();
    inCall("call-old");

    socket.readyState = FakeWebSocket.CLOSED;
    gateway.sendCallInitiate("user-2", "dm-2");
    expect(calls.getState()).toMatchObject({
      status: "active",
      callId: "call-old",
    });

    gateway.disconnectGateway();
    gateway.sendCallInitiate("user-2", "dm-2");
    expect(calls.getState()).toMatchObject({
      status: "active",
      callId: "call-old",
    });
  });

  it("keeps the call and says so while the connection is coming back", async () => {
    const { gateway, socket } = await connect();
    inCall("call-old");
    socket.close();

    gateway.sendCallInitiate("user-2", "dm-2");

    expect(calls.getState()).toMatchObject({
      status: "active",
      callId: "call-old",
    });
    expect(toast.error).toHaveBeenCalledWith(
      "Not connected. Try calling again in a moment.",
      { id: "start-call", account: true },
    );
    gateway.disconnectGateway();
  });
});

describe("chat gateway and blocked users", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not show typing from someone we blocked", async () => {
    const { gateway, dispatch } = createFixture({
      relationships: [
        {
          user: { id: "user-blocked", username: "blocked" },
          type: 1,
          created_at: "2026-11-14T00:00:00.000Z",
        },
      ] as ChatState["relationships"],
    });
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });

    const typing = (userId: string) =>
      socket.message({
        op: 19,
        d: {
          seq: 1,
          event: "TYPING_START",
          data: { channel_id: "channel-1", user_id: userId },
        },
      });
    typing("user-blocked");
    typing("user-friend");

    const typed = dispatch.mock.calls
      .map(([action]) => action as { type: string; userId?: string })
      .filter((action) => action.type === "SET_TYPING")
      .map((action) => action.userId);
    expect(typed).toEqual(["user-friend"]);
    gateway.disconnectGateway();
  });
});

describe("chat gateway voice join cards", () => {
  const lounge = {
    id: "voice-1",
    server_id: "server-b",
    name: "Lounge",
    channel_type: "voice",
    position: 0,
    created_at: "2026-12-01T00:00:00.000Z",
  };
  const member = (id: string, name: string) => ({
    user_id: id,
    name,
    display_name: name,
    self_mute: false,
    self_deaf: false,
    self_video: false,
    self_stream: false,
  });

  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    mocks.bootstrapChat.mockResolvedValue(undefined);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.clearAllMocks();
    vi.mocked(areReconnectSoundsSuppressed).mockReturnValue(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(areReconnectSoundsSuppressed).mockReturnValue(true);
  });

  async function connect(beforeReady?: () => void) {
    const { gateway, dispatch, state } = createFixture({
      overrides: {
        activeServerId: "server-a",
        servers: [{ id: "server-b", name: "Ralph HQ" }] as ChatState["servers"],
        channelsByServerId: {
          "server-b": [lounge],
        } as unknown as ChatState["channelsByServerId"],
      },
    });
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    beforeReady?.();
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    let seq = 0;
    const dispatchEvent = (event: string, data: unknown) =>
      socket.message({ op: 19, d: { seq: (seq += 1), event, data } });
    /** The signed-in user once the reducer has taken every dispatch. */
    const user = () =>
      dispatch.mock.calls.reduce<ChatState>(
        (next, [action]) => chatReducer(next, action),
        state,
      ).user;
    return { gateway, dispatchEvent, user };
  }

  it("drops only the theme of an update older than the one it has", async () => {
    const { gateway, dispatchEvent, user } = await connect();
    const theme = (family: string, at?: string, rest = {}) =>
      dispatchEvent("USER_PROFILE_UPDATE", {
        user_id: "user-1",
        theme_preference: `${family}-dark`,
        theme_sync_enabled: true,
        theme_family: family,
        theme_mode: "dark",
        updated_at: at,
        ...rest,
      });
    theme("miku", "2026-12-30T01:00:00.200Z");
    theme("spiderman", "2026-12-30T01:00:00.100Z", { username: "renamed" });
    expect(user()).toMatchObject({
      theme_preference: "miku-dark",
      theme_family: "miku",
      username: "renamed",
    });
    // Equal, newer and undated ones apply.
    for (const at of [
      "2026-12-30T01:00:00.200Z",
      "2026-12-30T01:00:00.300Z",
      undefined,
    ]) {
      theme("spiderman", at);
      expect(user()?.theme_family).toBe("spiderman");
      theme("miku", at);
      expect(user()?.theme_family).toBe("miku");
    }
    gateway.disconnectGateway();
  });

  it("takes a theme that a newer update of something else overtook", async () => {
    const { gateway, dispatchEvent, user } = await connect();
    dispatchEvent("USER_PROFILE_UPDATE", {
      user_id: "user-1",
      bio: "hi",
      updated_at: "2026-12-30T01:00:00.200Z",
    });
    dispatchEvent("USER_PROFILE_UPDATE", {
      user_id: "user-1",
      theme_preference: "miku-dark",
      theme_sync_enabled: true,
      theme_family: "miku",
      theme_mode: "dark",
      updated_at: "2026-12-30T01:00:00.100Z",
    });
    expect(user()).toMatchObject({ bio: "hi", theme_family: "miku" });
    gateway.disconnectGateway();
  });

  it("takes the account's theme from its private profile update", async () => {
    const { gateway, dispatchEvent, user } = await connect();
    const update = (data: Record<string, unknown>) =>
      dispatchEvent("USER_PROFILE_UPDATE", { user_id: "user-1", ...data });
    update({
      theme_preference: "miku-dark",
      theme_sync_enabled: true,
      theme_family: "miku",
      theme_mode: "system",
    });
    let prefs = normalizeThemePreferences(user());
    expect(accountLook(user())).toEqual({ family: "miku", mode: "system" });
    expect(prefs.themePreference).toBe("miku-dark");
    // The public update carries no theme and leaves it as it is.
    update({ bio: "hi" });
    expect(normalizeThemePreferences(user())).toEqual(prefs);

    update({
      theme_preference: null,
      theme_sync_enabled: false,
      theme_family: null,
      theme_mode: null,
    });
    prefs = normalizeThemePreferences(user());
    expect(prefs).toEqual({ themePreference: null, themeSyncEnabled: false });
    expect(accountLook(user())).toBeNull();
    expect(getThemePreferenceSeed(prefs, "light")).toBeNull();
    gateway.disconnectGateway();
  });

  it("applies the account's voice join setting from its own profile update only", async () => {
    const { gateway, dispatchEvent } = await connect();
    dispatchEvent("USER_PROFILE_UPDATE", {
      user_id: "user-1",
      voice_join_notify: false,
    });
    expect(applyVoiceJoinNotifyUpdate).toHaveBeenCalledWith("user-1", false);

    vi.mocked(applyVoiceJoinNotifyUpdate).mockClear();
    dispatchEvent("USER_PROFILE_UPDATE", {
      user_id: "user-2",
      voice_join_notify: false,
    });
    dispatchEvent("USER_PROFILE_UPDATE", { user_id: "user-1", bio: "hi" });
    expect(applyVoiceJoinNotifyUpdate).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });

  it("shows a card for a join after the first snapshot, naming the other server", async () => {
    const { gateway, dispatchEvent } = await connect();
    dispatchEvent("VOICE_CHANNEL_STATES", { voice_states: {} });
    dispatchEvent("VOICE_CHANNEL_STATE_UPDATE", {
      channel_id: "voice-1",
      members: [member("user-2", "Ana")],
    });
    expect(applyVoiceJoinAction).toHaveBeenCalledTimes(1);
    const [action] = vi.mocked(applyVoiceJoinAction).mock.calls[0]!;
    expect(action).toMatchObject({
      kind: "show",
      id: "voice-join:voice-1",
      canJoin: true,
      copy: { channel: "Lounge", server: "Ralph HQ" },
    });
    gateway.disconnectGateway();
  });

  it("waits for the first snapshot, and for a visible tab", async () => {
    const { gateway, dispatchEvent } = await connect();
    dispatchEvent("VOICE_CHANNEL_STATE_UPDATE", {
      channel_id: "voice-1",
      members: [member("user-2", "Ana")],
    });
    expect(applyVoiceJoinAction).not.toHaveBeenCalled();

    dispatchEvent("VOICE_CHANNEL_STATES", { voice_states: {} });
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    dispatchEvent("VOICE_CHANNEL_STATE_UPDATE", {
      channel_id: "voice-1",
      members: [member("user-3", "Ben")],
    });
    expect(applyVoiceJoinAction).not.toHaveBeenCalled();
    visibility.mockRestore();
    gateway.disconnectGateway();
  });

  it("opens the gate after a quiet window when no snapshot comes", async () => {
    const { gateway, dispatchEvent } = await connect(() => vi.useFakeTimers());
    try {
      const join = (id: string) =>
        dispatchEvent("VOICE_CHANNEL_STATE_UPDATE", {
          channel_id: "voice-1",
          members: [member(id, id)],
        });
      join("user-2");
      expect(applyVoiceJoinAction).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5000);
      join("user-3");
      expect(applyVoiceJoinAction).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      gateway.disconnectGateway();
    }
  });

  it("takes a leaver out of a card while the tab is hidden", async () => {
    const { gateway, dispatchEvent } = await connect();
    dispatchEvent("VOICE_CHANNEL_STATES", { voice_states: {} });
    dispatchEvent("VOICE_CHANNEL_STATE_UPDATE", {
      channel_id: "voice-1",
      members: [member("user-2", "Ana"), member("user-3", "Ben")],
    });
    expect(applyVoiceJoinAction).toHaveBeenCalledTimes(1);

    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    dispatchEvent("VOICE_CHANNEL_STATE_UPDATE", {
      channel_id: "voice-1",
      members: [member("user-2", "Ana")],
    });
    visibility.mockRestore();
    expect(applyVoiceJoinAction).toHaveBeenCalledTimes(2);
    const [rewrite] = vi.mocked(applyVoiceJoinAction).mock.calls[1]!;
    expect(rewrite).toMatchObject({ kind: "update" });
    gateway.disconnectGateway();
  });

  it("stays quiet during a reconnect replay", async () => {
    const { gateway, dispatchEvent } = await connect();
    dispatchEvent("VOICE_CHANNEL_STATES", { voice_states: {} });
    vi.mocked(areReconnectSoundsSuppressed).mockReturnValue(true);
    dispatchEvent("VOICE_CHANNEL_STATE_UPDATE", {
      channel_id: "voice-1",
      members: [member("user-2", "Ana")],
    });
    expect(applyVoiceJoinAction).not.toHaveBeenCalled();
    gateway.disconnectGateway();
  });
});

describe("chat gateway notification settings", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    mocks.bootstrapChat.mockResolvedValue(undefined);
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  async function connect(state: ChatState) {
    const dispatch = vi.fn();
    const applyNotificationSetting = vi.fn();
    const actions = {
      bootstrapChat: mocks.bootstrapChat,
      loadMessages: mocks.loadMessages,
      applyNotificationSetting,
    } as unknown as ChatRestActions;
    const gateway = createChatGateway(() => state, dispatch, actions);
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    return { gateway, socket, dispatch, applyNotificationSetting };
  }

  it("hands NOTIFICATION_SETTINGS_UPDATE to the store", async () => {
    const setting = {
      target_type: "channel",
      target_id: "channel-2",
      level: "all",
      muted: true,
      muted_until: null,
    };
    const { gateway, socket, applyNotificationSetting } = await connect({
      ...initialState,
      user: { id: "user-1" } as ChatState["user"],
    });
    socket.message({
      op: 19,
      d: { seq: 1, event: "NOTIFICATION_SETTINGS_UPDATE", data: setting },
    });
    expect(applyNotificationSetting).toHaveBeenCalledWith(setting);
    gateway.disconnectGateway();
  });

  it("keeps a muted DM's notification quiet but still lists it", async () => {
    const { areReconnectSoundsSuppressed } =
      await import("@/lib/reconnect-sound-guard");
    const { playNotification } = await import("@/lib/sounds");
    vi.mocked(areReconnectSoundsSuppressed).mockReturnValue(false);
    vi.mocked(playNotification).mockClear();
    const { gateway, socket, dispatch } = await connect({
      ...initialState,
      user: { id: "user-1" } as ChatState["user"],
      notificationSettings: {
        "channel:dm-muted": {
          target_type: "channel",
          target_id: "dm-muted",
          level: null,
          muted: true,
          muted_until: null,
        },
      },
    });
    const notify = (channelId: string, id: string) =>
      socket.message({
        op: 19,
        d: {
          seq: 1,
          event: "NOTIFICATION_CREATE",
          data: {
            id,
            type: "dm",
            channel_id: channelId,
            message_id: `message-${id}`,
            server_id: null,
            is_read: false,
            created_at: "2026-11-14T12:00:00.000Z",
          },
        },
      });

    notify("dm-muted", "n1");
    expect(playNotification).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ADD_NOTIFICATION" }),
    );

    notify("dm-open", "n2");
    expect(playNotification).toHaveBeenCalledTimes(1);

    vi.mocked(areReconnectSoundsSuppressed).mockReturnValue(true);
    gateway.disconnectGateway();
  });
});

describe("chat gateway user id going missing", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
    session.state = "active";
  });

  afterEach(() => {
    session.state = "active";
    vi.useRealTimers();
  });

  async function connected() {
    const fixture = createFixture();
    fixture.gateway.initGateway("user-1");
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeWebSocket.instances.at(-1)!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    return { ...fixture, socket };
  }

  it.each([null, undefined])(
    "keeps the socket when the id becomes %s while the session is active",
    async (missing) => {
      const { gateway, socket } = await connected();

      gateway.setGatewayUserId(missing);
      await vi.advanceTimersByTimeAsync(0);

      expect(socket.readyState).toBe(FakeWebSocket.OPEN);
      expect(FakeWebSocket.instances).toHaveLength(1);
      // The same id coming back is not a new user: no reconnect.
      gateway.setGatewayUserId("user-1");
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.readyState).toBe(FakeWebSocket.OPEN);
      expect(FakeWebSocket.instances).toHaveLength(1);
      gateway.disconnectGateway();
    },
  );

  it("keeps the socket while the session is only unverified", async () => {
    session.state = "unverified";
    const { gateway, socket } = await connected();
    gateway.setGatewayUserId(null);
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    gateway.disconnectGateway();
  });

  it("disconnects when the id goes missing because the session is signed out", async () => {
    const { gateway, socket, dispatch } = await connected();
    session.state = "signed-out";

    gateway.setGatewayUserId(null);

    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SET_CONNECTED",
      connected: false,
    });
    // Nothing retries for a user who is gone.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("still switches to a different user at once", async () => {
    const { gateway, socket } = await connected();
    await signInAs("user-2");
    gateway.setGatewayUserId("user-2");
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    gateway.initGateway("user-2");
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWebSocket.instances).toHaveLength(2);
    gateway.disconnectGateway();
  });
});

describe("chat gateway through an account check", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    mocks.bootstrapChat.mockResolvedValue(undefined);
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function connectedAsUser1() {
    const { gateway } = createFixture();
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    return { gateway, socket };
  }

  /** Another tab's write to the record, as this tab reads it. */
  function writeRecord(
    next: { token: string; userId?: string },
    sameAccount: boolean,
  ) {
    const current = JSON.parse(localStorage.getItem("yap:auth")!) as {
      rev: number;
      epoch?: number;
    };
    const rev = current.rev + 1;
    localStorage.setItem(
      "yap:auth",
      JSON.stringify({
        ...next,
        state: "signed-in",
        rev,
        nonce: crypto.randomUUID(),
        epoch: sameAccount ? (current.epoch ?? current.rev) : rev,
      }),
    );
    readAuthState();
  }

  it("keeps the socket through a new bearer that names the same account", async () => {
    const { gateway, socket } = await connectedAsUser1();

    writeRecord({ token: "token-new", userId: "user-1" }, true);
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    expect(FakeWebSocket.instances).toHaveLength(1);
    gateway.disconnectGateway();
  });

  it("ends the socket at once when a new account generation isn't named", async () => {
    const { gateway, socket } = await connectedAsUser1();

    writeRecord({ token: "token-new" }, false);

    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    gateway.disconnectGateway();
  });

  it("binds an unnamed generation only once it is named as the same account", async () => {
    const { gateway } = await connectedAsUser1();
    writeRecord({ token: "token-new" }, false);

    // A wake or a retry still holds the old account's id.
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(FakeWebSocket.instances).toHaveLength(1);

    writeRecord({ token: "token-new", userId: "user-1" }, true);
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(FakeWebSocket.instances).toHaveLength(2);
    gateway.disconnectGateway();
  });

  it("ends the socket at once when a new generation names another account", async () => {
    const { gateway, socket } = await connectedAsUser1();

    writeRecord({ token: "token-user-2", userId: "user-2" }, false);

    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    gateway.disconnectGateway();
  });
});

// The server sends deletes and id-only updates to every member, including
// ones who could never see the channel.
describe("chat gateway events for a channel this client never had", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  it("only refetches: the open channel and the list stay", async () => {
    const lobby = {
      id: "channel-1",
      server_id: "server-1",
      name: "lobby",
    } as ChatState["channels"][number];
    const { gateway, dispatch, actions, state } = createFixture({
      overrides: { activeServerId: "server-1", channels: [lobby] },
    });
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    dispatch.mockClear();
    vi.mocked(toast.error).mockClear();

    socket.message({
      op: 19,
      d: {
        seq: 1,
        event: "CHANNEL_DELETE",
        data: { id: "hidden", server_id: "server-1" },
      },
    });
    socket.message({
      op: 19,
      d: {
        seq: 2,
        event: "CHANNEL_UPDATE",
        data: { server_id: "server-1", id: "hidden" },
      },
    });

    const remove = { type: "REMOVE_CHANNEL", channelId: "hidden" } as const;
    expect(dispatch.mock.calls).toEqual([[remove]]);
    expect(actions.loadChannels).toHaveBeenCalledExactlyOnceWith("server-1", {
      force: true,
    });
    expect(toast.error).not.toHaveBeenCalled();
    const next = chatReducer(state, remove);
    expect(next.channels).toEqual([lobby]);
    expect(next.activeChannelId).toBe("channel-1");

    gateway.disconnectGateway();
  });
});

// The pinned row can be outside every loaded page: only the event names its
// channel.
describe("chat gateway pins", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.fetchSocketProtocols.mockResolvedValue([]);
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  const pin = (id: string, channel_id: string) =>
    ({
      id,
      channel_id,
      author_id: "other",
      content: id,
      is_pinned: true,
      created_at: "2026-12-01T00:00:00.000Z",
    }) as ChatState["pinnedMessages"][number];

  it.each([
    ["MESSAGE_UNPIN", "another channel", "channel-2"],
    ["MESSAGE_UNPIN", "the open channel", "channel-1"],
    ["MESSAGE_PIN", "another channel", "channel-2"],
    ["MESSAGE_PIN", "the open channel", "channel-1"],
  ])("%s in %s changes only its pins", async (event, _where, channel_id) => {
    const lists = {
      "channel-1": [pin("a", "channel-1"), pin("b", "channel-1")],
      "channel-2": [pin("c", "channel-2"), pin("d", "channel-2")],
    };
    const { gateway, dispatch, state } = createFixture({
      overrides: {
        activeChannelId: "channel-1",
        messages: [],
        messagesByChannelId: {},
        pinnedMessages: lists["channel-1"],
        pinnedMessagesByChannelId: lists,
      },
    });
    gateway.initGateway("user-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ op: 8, d: { heartbeat_interval: 45_000 } });
    socket.message({ op: 2, d: { participant_id: "session-1" } });
    dispatch.mockClear();

    const unpin = event === "MESSAGE_UNPIN";
    const id = unpin ? (channel_id === "channel-1" ? "a" : "c") : "new";
    socket.message({
      op: 19,
      d: {
        seq: 1,
        event,
        data: unpin
          ? { id, channel_id, is_pinned: false }
          : { ...pin(id, channel_id), created_at: "2026-12-02T00:00:00.000Z" },
      },
    });

    const next = dispatch.mock.calls.reduce(
      (current, [action]) => chatReducer(current, action),
      state,
    );
    const ids = (channel: string) =>
      next.pinnedMessagesByChannelId[channel]!.map((message) => message.id);
    const active = channel_id === "channel-1";
    const other = active ? "channel-2" : "channel-1";
    const rest = active ? ["a", "b"] : ["c", "d"];
    expect(ids(channel_id)).toEqual(unpin ? rest.slice(1) : ["new", ...rest]);
    expect(next.pinnedMessagesByChannelId[other]).toBe(lists[other]);
    // The open channel's list is the one on screen.
    expect(next.pinnedMessages).toBe(
      next.pinnedMessagesByChannelId["channel-1"],
    );

    gateway.disconnectGateway();
  });
});

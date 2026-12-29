// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthStateForTests } from "@/lib/auth-state";
import { initialState } from "@/lib/chat-reducer";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { GatewayOp } from "@/lib/gateway-protocol";
import type { Channel } from "@/lib/types";
import {
  isStandbyWarm,
  promoteWarmStandbyOnActivation,
} from "@/lib/voice/standby-registry";
import { recordVoiceServer } from "@/lib/voice/voice-server";
import {
  claimVoiceStandby,
  holdVoiceStandby,
  resetVoiceStandbyForTests,
} from "@/lib/voice/voice-standby";

vi.mock("@/lib/voice/socket-ticket-client", () => ({
  fetchSocketProtocols: vi.fn(async () => []),
  SocketTicketError: class extends Error {},
}));

const sfus = vi.hoisted(() => [] as { disconnect: ReturnType<typeof vi.fn> }[]);
vi.mock("@/lib/sfu-client", () => ({
  SFUClient: class {
    connect = vi.fn();
    disconnect = vi.fn();
    publishTracksIf = vi.fn(async () => true);
    canPromoteEarly = () => true;
    promoteStandbyEarly = vi.fn();
    getMicrophoneTrackName = () => null;
    republishTrack = () => false;
    on = vi.fn(() => () => {});
    constructor() {
      sfus.push(this);
    }
  },
}));
vi.mock("@/lib/voice/standby-audio", () => ({
  createSilentAudioTrack: () => ({
    track: {},
    stream: {},
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  }),
}));
vi.mock("@/lib/app-session-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-session-recovery")>()),
  getAppSessionState: () => "active",
}));

import { useChatStore } from "./chat-store";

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

  constructor() {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  message(message: { op: number; d?: unknown }) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>);
  }
}

const forceDisconnect = vi.fn();
const cleanups: Array<() => void> = [];
let socket: FakeWebSocket;

/**
 * A live voice session, as the voice hook records it: a forced disconnect
 * ends it. No server: a DM call.
 */
function inCall(serverId?: string) {
  const session = { isLive: true };
  const end = () => {
    session.isLive = false;
  };
  window.addEventListener("force-voice-disconnect", end);
  cleanups.push(recordVoiceServer(session, serverId), () =>
    window.removeEventListener("force-voice-disconnect", end),
  );
}

/** Looking at a text channel of `serverId`, subscribed to it. */
function viewing(serverId: "server-a" | "server-b") {
  useChatStore.getState().dispatch({
    type: "SWITCH_SERVER",
    serverId,
    channelId: `${serverId}-text`,
  });
  useChatStore.getState().gateway!.subscribeChannel(`${serverId}-text`);
}

let seq = 0;

function dispatched(event: string, data: unknown) {
  seq += 1;
  socket.message({ op: GatewayOp.Dispatch, d: { seq, event, data } });
}

/** The three events that say this account lost `serverId`. */
const LOSSES = {
  GUILD_MEMBER_REMOVE: (serverId: string) =>
    dispatched("GUILD_MEMBER_REMOVE", {
      user_id: "user-1",
      server_id: serverId,
    }),
  GUILD_DELETE: (serverId: string) =>
    dispatched("GUILD_DELETE", { id: serverId }),
  USER_SERVERS_UPDATE: (serverId: string) =>
    dispatched("USER_SERVERS_UPDATE", {
      action: "remove",
      server_id: serverId,
    }),
};
const EVENTS = Object.keys(LOSSES) as (keyof typeof LOSSES)[];

function sent(op: GatewayOp) {
  return socket.sent
    .map((frame) => JSON.parse(frame) as { op: number; d?: unknown })
    .filter((frame) => frame.op === op);
}

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  await acceptExplicitSignIn("token-user-1", "user-1");
  vi.stubGlobal("WebSocket", FakeWebSocket);
  FakeWebSocket.instances = [];
  useChatStore.setState({
    user: { id: "user-1" } as NonNullable<
      ReturnType<typeof useChatStore.getState>["user"]
    >,
  });
  useChatStore.getState().gateway!.initGateway("user-1");
  await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  socket = FakeWebSocket.instances[0]!;
  socket.readyState = FakeWebSocket.OPEN;
  socket.onopen?.();
  socket.message({ op: GatewayOp.Hello, d: { heartbeat_interval: 45_000 } });
  socket.message({
    op: GatewayOp.Ready,
    d: { participant_id: "session" },
  });
  socket.sent = [];
  window.addEventListener("force-voice-disconnect", forceDisconnect);
});

afterEach(() => {
  window.removeEventListener("force-voice-disconnect", forceDisconnect);
  cleanups.splice(0).forEach((cleanup) => cleanup());
  useChatStore.getState().gateway!.disconnectGateway();
  useChatStore.setState(initialState);
  resetVoiceStandbyForTests();
  sfus.length = 0;
  forceDisconnect.mockClear();
  vi.unstubAllGlobals();
});

describe.each(EVENTS)("losing a server: %s", (event) => {
  const lose = LOSSES[event];

  it("keeps a DM call", () => {
    useChatStore
      .getState()
      .dispatch({ type: "SWITCH_SERVER", serverId: "@me", channelId: "dm" });
    useChatStore.getState().gateway!.subscribeChannel("dm");
    inCall();

    socket.sent = [];
    lose("server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(sent(GatewayOp.VoiceChannelLeave)).toEqual([]);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toEqual([]);
  });

  it("keeps a call in another server while this one is on screen", () => {
    viewing("server-a");
    inCall("server-b");

    socket.sent = [];
    lose("server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(sent(GatewayOp.VoiceChannelLeave)).toEqual([]);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toHaveLength(1);
  });

  it("ends a call there and keeps the other server's channel", () => {
    viewing("server-b");
    inCall("server-a");

    socket.sent = [];
    lose("server-a");

    expect(forceDisconnect).toHaveBeenCalledOnce();
    expect(sent(GatewayOp.VoiceChannelLeave)).toHaveLength(1);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toEqual([]);
    expect(useChatStore.getState().activeChannelId).toBe("server-b-text");
  });

  it("ends a call there and unsubscribes its open channel", () => {
    viewing("server-a");
    inCall("server-a");

    socket.sent = [];
    lose("server-a");

    expect(forceDisconnect).toHaveBeenCalledOnce();
    expect(sent(GatewayOp.VoiceChannelLeave)).toHaveLength(1);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toEqual([
      {
        op: GatewayOp.ChannelUnsubscribe,
        d: { channel_id: "server-a-text" },
      },
    ]);
    expect(useChatStore.getState().activeServerId).toBe("@me");
  });

  it("sends nothing with no call and another server on screen", () => {
    viewing("server-b");

    socket.sent = [];
    lose("server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(socket.sent).toEqual([]);
  });
});

describe("being removed from a server", () => {
  it("changes nothing here when someone else is removed", () => {
    viewing("server-a");
    inCall("server-a");

    socket.sent = [];
    dispatched("GUILD_MEMBER_REMOVE", {
      user_id: "user-2",
      server_id: "server-a",
    });

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(socket.sent).toEqual([]);
    expect(useChatStore.getState().activeChannelId).toBe("server-a-text");
  });
});

describe.each(
  EVENTS.flatMap((first) =>
    EVENTS.filter((second) => second !== first).map(
      (second) => [first, second] as const,
    ),
  ),
)("%s then %s for one server", (first, second) => {
  it("leaves and unsubscribes once", () => {
    viewing("server-a");
    inCall("server-a");
    socket.sent = [];

    LOSSES[first]("server-a");
    LOSSES[second]("server-a");

    expect(forceDisconnect).toHaveBeenCalledOnce();
    expect(sent(GatewayOp.VoiceChannelLeave)).toHaveLength(1);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toHaveLength(1);
  });

  it("leaves what was opened in between", () => {
    viewing("server-a");
    LOSSES[first]("server-a");
    viewing("server-b");
    inCall("server-b");
    socket.sent = [];

    LOSSES[second]("server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(socket.sent).toEqual([]);
    expect(useChatStore.getState().activeChannelId).toBe("server-b-text");
  });
});

/** A warm standby for a voice channel of `serverId`, negotiated. */
async function standbyOn(serverId: string) {
  const channelId = `${serverId}-voice`;
  holdVoiceStandby({
    channelId,
    serverId,
    roomSlug: `voice-${serverId}-${channelId}`,
    userId: "user-1",
    name: "User",
  });
  await vi.waitFor(() => expect(isStandbyWarm(channelId, serverId)).toBe(true));
  return { channelId, serverId, sfu: sfus.at(-1)! };
}

describe.each(EVENTS)("standby when losing a server: %s", (event) => {
  const lose = LOSSES[event];

  it("drops the one there and keeps one elsewhere", async () => {
    const there = await standbyOn("server-a");
    const elsewhere = await standbyOn("server-b");

    lose("server-a");

    expect(there.sfu.disconnect).toHaveBeenCalledOnce();
    expect(isStandbyWarm(there.channelId, "server-a")).toBe(false);
    expect(
      claimVoiceStandby(there.channelId, "server-a", "user-1", false),
    ).toBeNull();
    expect(elsewhere.sfu.disconnect).not.toHaveBeenCalled();
    expect(isStandbyWarm(elsewhere.channelId, "server-b")).toBe(true);
    expect(forceDisconnect).not.toHaveBeenCalled();
  });

  it("drops one a click promoted before its view took it", async () => {
    const there = await standbyOn("server-a");
    expect(
      promoteWarmStandbyOnActivation({
        channelId: there.channelId,
        serverId: "server-a",
        userId: "user-1",
        selfMute: false,
        selfDeaf: false,
      }),
    ).toBe(true);

    lose("server-a");

    expect(there.sfu.disconnect).toHaveBeenCalledOnce();
  });
});

function channel(id: string, serverId: string): Channel {
  return {
    id,
    server_id: serverId,
    name: id,
    channel_type: "voice",
    position: 0,
    created_at: "",
  };
}

/** Someone in a voice channel of each server, and in a DM call. */
function occupied(activeServerId: "server-a" | "server-b") {
  const member = [
    {
      user_id: "user-2",
      name: "Other",
      self_mute: false,
      self_deaf: false,
      self_video: false,
      self_stream: false,
    },
  ];
  useChatStore.setState({
    activeServerId,
    channels: [channel(`${activeServerId}-voice`, activeServerId)],
    channelsByServerId: {
      "server-a": [channel("server-a-voice", "server-a")],
      "server-b": [channel("server-b-voice", "server-b")],
    },
    voiceChannelStates: {
      "server-a-voice": member,
      "server-b-voice": member,
      "dm-call": member,
    },
    voiceChannelStartedAt: {
      "server-a-voice": 1,
      "server-b-voice": 2,
      "dm-call": 3,
    },
  });
}

function shownVoice() {
  const { voiceChannelStates, voiceChannelStartedAt } = useChatStore.getState();
  return {
    members: Object.keys(voiceChannelStates).sort(),
    startedAt: Object.keys(voiceChannelStartedAt).sort(),
  };
}

const KEPT = ["dm-call", "server-b-voice"];

describe.each(EVENTS)("voice members when losing a server: %s", (event) => {
  const lose = LOSSES[event];

  it("keeps the others' when the server on screen is lost", () => {
    occupied("server-a");

    lose("server-a");

    expect(shownVoice()).toEqual({ members: KEPT, startedAt: KEPT });
  });

  it("drops its own when another server is on screen", () => {
    occupied("server-b");

    lose("server-a");

    expect(shownVoice()).toEqual({ members: KEPT, startedAt: KEPT });
  });

  // SET_ACTIVE_SERVER (a server just created) keeps the last server's list
  // until the new one's loads.
  it("keeps the previous server's when the new one's list is not in yet", () => {
    occupied("server-b");
    useChatStore
      .getState()
      .dispatch({ type: "SET_ACTIVE_SERVER", serverId: "server-a" });

    lose("server-a");

    expect(shownVoice()).toEqual({ members: KEPT, startedAt: KEPT });
  });

  it("finds the channels of the server on screen with no cached list", () => {
    occupied("server-a");
    useChatStore.setState({ channelsByServerId: {} });

    lose("server-a");

    expect(shownVoice()).toEqual({ members: KEPT, startedAt: KEPT });
  });
});

describe("someone else joins or leaves a server", () => {
  const BOB = "user-2";
  const joins = (userId = BOB, serverId = "server-a") =>
    dispatched("GUILD_MEMBER_ADD", {
      server_id: serverId,
      user: { id: userId, username: userId, status: "online" },
      roles: [],
    });
  const leaves = (serverId = "server-a") =>
    dispatched("GUILD_MEMBER_REMOVE", { user_id: BOB, server_id: serverId });
  const connected = (...userIds: string[]) =>
    dispatched("PRESENCE_LIST", {
      users: userIds.map((user_id) => ({ user_id, status: "online" })),
    });
  const isOnline = () => useChatStore.getState().onlineUsers.has(BOB);
  const isMember = () =>
    (useChatStore.getState().membersByServerId["server-a"] ?? []).some(
      (member) => member.user.id === BOB,
    );

  it("lists a newcomer who is not connected as offline", () => {
    connected("user-1");
    joins();
    expect(isMember()).toBe(true);
    expect(isOnline()).toBe(false);
  });

  it("keeps a connected newcomer online", () => {
    connected("user-1", BOB);
    joins();
    expect(isMember()).toBe(true);
    expect(isOnline()).toBe(true);
  });

  it("keeps the people of a server I join online", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    connected("user-1", BOB);
    joins("user-1", "server-new");
    expect(isOnline()).toBe(true);
  });

  it("keeps someone who leaves online, and when they join again", () => {
    connected("user-1", BOB);
    joins();
    leaves();
    expect(isMember()).toBe(false);
    // They may be a friend or share another server.
    expect(isOnline()).toBe(true);
    joins();
    expect(isMember()).toBe(true);
    expect(isOnline()).toBe(true);
  });

  it("shows someone who left as offline once they disconnect", () => {
    connected("user-1", BOB);
    leaves();
    dispatched("PRESENCE_UPDATE", {
      user_id: BOB,
      status: "offline",
      platforms: [],
    });
    expect(isOnline()).toBe(false);
  });
});

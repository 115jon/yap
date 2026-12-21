// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthStateForTests } from "@/lib/auth-state";
import { initialState } from "@/lib/chat-reducer";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { GatewayOp } from "@/lib/gateway-protocol";
import { recordVoiceServer } from "@/lib/voice/voice-server";

vi.mock("@/lib/voice/socket-ticket-client", () => ({
  fetchSocketProtocols: vi.fn(async () => []),
  SocketTicketError: class extends Error {},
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

/** A live voice session, as the voice hook records it. No server: a DM call. */
function inCall(serverId?: string) {
  cleanups.push(recordVoiceServer({ isLive: true }, serverId));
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

function remove(userId: string, serverId: string) {
  socket.sent = [];
  socket.message({
    op: GatewayOp.Dispatch,
    d: {
      seq: 1,
      event: "GUILD_MEMBER_REMOVE",
      data: { user_id: userId, server_id: serverId },
    },
  });
}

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
  window.addEventListener("force-voice-disconnect", forceDisconnect);
});

afterEach(() => {
  window.removeEventListener("force-voice-disconnect", forceDisconnect);
  cleanups.splice(0).forEach((cleanup) => cleanup());
  useChatStore.getState().gateway!.disconnectGateway();
  useChatStore.setState(initialState);
  forceDisconnect.mockClear();
  vi.unstubAllGlobals();
});

describe("being removed from a server", () => {
  it("keeps a DM call", () => {
    useChatStore
      .getState()
      .dispatch({ type: "SWITCH_SERVER", serverId: "@me", channelId: "dm" });
    useChatStore.getState().gateway!.subscribeChannel("dm");
    inCall();

    remove("user-1", "server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(sent(GatewayOp.VoiceChannelLeave)).toEqual([]);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toEqual([]);
  });

  it("keeps a call in another server while this one is on screen", () => {
    viewing("server-a");
    inCall("server-b");

    remove("user-1", "server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(sent(GatewayOp.VoiceChannelLeave)).toEqual([]);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toHaveLength(1);
  });

  it("ends a call there and keeps the other server's channel", () => {
    viewing("server-b");
    inCall("server-a");

    remove("user-1", "server-a");

    expect(forceDisconnect).toHaveBeenCalledOnce();
    expect(sent(GatewayOp.VoiceChannelLeave)).toHaveLength(1);
    expect(sent(GatewayOp.ChannelUnsubscribe)).toEqual([]);
    expect(useChatStore.getState().activeChannelId).toBe("server-b-text");
  });

  it("ends a call there and unsubscribes its open channel", () => {
    viewing("server-a");
    inCall("server-a");

    remove("user-1", "server-a");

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

    remove("user-1", "server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(socket.sent).toEqual([]);
  });

  it("changes nothing here when someone else is removed", () => {
    viewing("server-a");
    inCall("server-a");

    remove("user-2", "server-a");

    expect(forceDisconnect).not.toHaveBeenCalled();
    expect(socket.sent).toEqual([]);
    expect(useChatStore.getState().activeChannelId).toBe("server-a-text");
  });
});

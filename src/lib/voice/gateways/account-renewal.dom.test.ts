// @vitest-environment jsdom

/**
 * A call's room and voice sockets through the account's own writes: the real
 * gateways and the real auth record, over a fake WebSocket. A new bearer that
 * names the same account keeps the account generation, so a call goes on
 * untouched; a generation nobody has named ends it.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GatewayOp } from "@/lib/gateway-protocol";

const mocks = vi.hoisted(() => ({
  fetchSocketProtocols: vi.fn(),
  takeRoomSocketTicket: vi.fn(),
  takeVoiceSocketTicket: vi.fn(),
  beginCallAdmission: vi.fn(),
}));

vi.mock("@/lib/voice/socket-ticket-client", () => ({
  fetchSocketProtocols: mocks.fetchSocketProtocols,
}));
vi.mock("@/lib/voice/voice-admission-client", () => ({
  beginCallAdmission: mocks.beginCallAdmission,
  takeRoomSocketTicket: mocks.takeRoomSocketTicket,
  takeVoiceSocketTicket: mocks.takeVoiceSocketTicket,
}));

import {
  accountSignal,
  readAuthState,
  resetAuthStateForTests,
  transition,
} from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { RoomGateway } from "./room-gateway";
import { VoiceGateway } from "./voice-gateway";

class TestWebSocket {
  static instances: TestWebSocket[] = [];
  static closes = 0;
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = TestWebSocket.CONNECTING;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  sent: string[] = [];

  constructor(
    readonly url: string,
    readonly protocols?: string[],
  ) {
    TestWebSocket.instances.push(this);
  }

  close(): void {
    TestWebSocket.closes++;
    this.readyState = TestWebSocket.CLOSED;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = TestWebSocket.OPEN;
    this.onopen?.({} as Event);
    this.onmessage?.({
      data: JSON.stringify({
        op: GatewayOp.Hello,
        d: { heartbeat_interval: 45_000 },
      }),
    } as MessageEvent);
  }
}

const protocols = ["ralph.realtime.v1", "ralph.ticket.test"];
const HOUR = 60 * 60 * 1000;

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  TestWebSocket.instances = [];
  TestWebSocket.closes = 0;
  mocks.fetchSocketProtocols.mockResolvedValue(protocols);
  mocks.takeRoomSocketTicket.mockResolvedValue({ protocols });
  mocks.takeVoiceSocketTicket.mockResolvedValue(protocols);
  vi.stubGlobal("WebSocket", TestWebSocket);
  expect(await acceptExplicitSignIn("tok_a", "user-a")).toBe(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The room and voice sockets of a call, both open. */
async function inACall() {
  const room = new RoomGateway();
  room.connectRoom({
    name: "User A",
    userId: "user-a",
    roomSlug: "voice-server-channel",
    wsUrlGenerator: (path) => `ws://meet.test${path}`,
  });
  await vi.waitFor(() => expect(TestWebSocket.instances).toHaveLength(1));
  TestWebSocket.instances[0]!.open();

  const voice = new VoiceGateway();
  voice.connectVoice(
    "participant-1",
    "voice-token",
    "voice-server-channel",
    (path) => `ws://meet.test${path}`,
    { channelId: "channel", serverId: "server" },
  );
  await vi.waitFor(() => expect(TestWebSocket.instances).toHaveLength(2));
  TestWebSocket.instances[1]!.open();

  const sockets = [...TestWebSocket.instances];
  const owner = accountSignal();
  return {
    sockets,
    owner,
    end: () => {
      room.disconnect();
      voice.disconnect();
    },
  };
}

/** Let any reconnect the write set off reach the socket. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

it("keeps a call's sockets through a renewed bearer for the same account", async () => {
  const call = await inACall();

  const renewed = await transition(readAuthState()!.rev, {
    state: "signed-in",
    token: "tok_a2",
    userId: "user-a",
    expiresAt: Date.now() + HOUR,
  });
  expect(renewed.ok).toBe(true);
  await settle();

  expect(call.owner.aborted).toBe(false);
  expect(TestWebSocket.closes).toBe(0);
  expect(TestWebSocket.instances).toEqual(call.sockets);
  for (const socket of call.sockets)
    expect(socket.readyState).toBe(TestWebSocket.OPEN);
  call.end();
});

it("keeps a call's sockets when the same account signs in again", async () => {
  const call = await inACall();

  expect(await acceptExplicitSignIn("tok_a3", "user-a")).toBe(true);
  await settle();

  expect(call.owner.aborted).toBe(false);
  expect(TestWebSocket.closes).toBe(0);
  expect(TestWebSocket.instances).toEqual(call.sockets);
  call.end();
});

it("ends a call's sockets at once when a new account generation isn't named", async () => {
  const call = await inACall();

  // Another tab on an older build takes over a bearer it can't name.
  const current = readAuthState()!;
  localStorage.setItem(
    "yap:auth",
    JSON.stringify({
      state: "signed-in",
      token: "tok_c",
      rev: current.rev + 1,
      nonce: crypto.randomUUID(),
      epoch: current.rev + 1,
    }),
  );
  readAuthState();
  await settle();

  expect(call.owner.aborted).toBe(true);
  for (const socket of call.sockets)
    expect(socket.readyState).toBe(TestWebSocket.CLOSED);
  expect(TestWebSocket.instances).toEqual(call.sockets);
  call.end();
});

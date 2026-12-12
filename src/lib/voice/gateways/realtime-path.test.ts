import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayCloseCode } from "@/lib/gateway-protocol";
import {
  GATEWAY_FALLBACK_MS,
  resetRealtimePathForTests,
} from "@/lib/realtime-path";

const mocks = vi.hoisted(() => ({
  fetchSocketProtocols: vi.fn(),
  takeRoomSocketTicket: vi.fn(),
  beginCallAdmission: vi.fn(),
}));

vi.mock("@/lib/voice/socket-ticket-client", () => ({
  fetchSocketProtocols: mocks.fetchSocketProtocols,
}));
vi.mock("@/lib/voice/voice-admission-client", () => ({
  beginCallAdmission: mocks.beginCallAdmission,
  takeRoomSocketTicket: mocks.takeRoomSocketTicket,
}));

import { RoomGateway } from "./room-gateway";

class TestWebSocket {
  static instances: TestWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = TestWebSocket.CONNECTING;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols?: string[],
  ) {
    TestWebSocket.instances.push(this);
  }

  close(): void {
    this.readyState = TestWebSocket.CLOSED;
  }

  send(): void {}

  open(): void {
    this.readyState = TestWebSocket.OPEN;
    this.onopen?.({} as Event);
  }

  /** A browser's failed upgrade: an error, then a 1006 close, never open. */
  failUpgrade(): void {
    this.readyState = TestWebSocket.CLOSED;
    this.onerror?.({} as Event);
    this.onclose?.({ code: 1006, reason: "" } as CloseEvent);
  }

  closeWith(code: number, reason = ""): void {
    this.readyState = TestWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

const wsUrlGenerator = (path: string) => `ws://meet.test${path}`;

function connectGlobal(gateway: RoomGateway) {
  gateway.connectRoom({
    name: "Global",
    roomSlug: "global-gateway",
    wsUrlGenerator,
  });
}

function connectRoom(gateway: RoomGateway) {
  gateway.connectRoom({
    name: "Room",
    roomSlug: "voice-a",
    wsUrlGenerator,
  });
}

function urls() {
  return TestWebSocket.instances.map((socket) => socket.url);
}

describe("realtime socket path", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    resetRealtimePathForTests();
    TestWebSocket.instances = [];
    let tickets = 0;
    mocks.fetchSocketProtocols.mockReset();
    mocks.takeRoomSocketTicket.mockReset();
    mocks.fetchSocketProtocols.mockImplementation(async () => [
      "ralph.realtime.v1",
      `ralph.ticket.global-${++tickets}`,
    ]);
    mocks.takeRoomSocketTicket.mockImplementation(async () => ({
      protocols: ["ralph.realtime.v1", `ralph.ticket.room-${++tickets}`],
    }));
    vi.stubGlobal("WebSocket", TestWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("connects through the gateway path first", async () => {
    const gateway = new RoomGateway();
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()).toEqual(["ws://meet.test/api/rt/gateway"]);
    gateway.disconnect();

    connectRoom(gateway);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()[1]).toBe("ws://meet.test/api/rt/channels/voice-a/ws?v=1");
    gateway.disconnect();
  });

  it("falls back to the main path with a fresh ticket after a transport failure", async () => {
    const gateway = new RoomGateway();
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    const first = TestWebSocket.instances[0]!;
    expect(first.url).toBe("ws://meet.test/api/rt/gateway");

    first.failUpgrade();
    // At once: no backoff wait.
    await vi.advanceTimersByTimeAsync(0);

    expect(urls()).toEqual([
      "ws://meet.test/api/rt/gateway",
      "ws://meet.test/api/gateway",
    ]);
    expect(mocks.fetchSocketProtocols).toHaveBeenCalledTimes(2);
    const [firstTicket, secondTicket] = TestWebSocket.instances.map(
      (socket) => socket.protocols,
    );
    expect(secondTicket).not.toEqual(firstTicket);

    // The main path then works like any other connection.
    TestWebSocket.instances[1]!.open();
    gateway.disconnect();
  });

  it("falls back for a room socket too, and keeps every kind on the main path", async () => {
    const gateway = new RoomGateway();
    connectRoom(gateway);
    await vi.advanceTimersByTimeAsync(0);
    TestWebSocket.instances[0]!.failUpgrade();
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()).toEqual([
      "ws://meet.test/api/rt/channels/voice-a/ws?v=1",
      "ws://meet.test/api/channels/voice-a/ws?v=1",
    ]);
    expect(mocks.takeRoomSocketTicket).toHaveBeenCalledTimes(2);
    gateway.disconnect();

    // The chat socket (another kind) now uses the main path as well.
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()[2]).toBe("ws://meet.test/api/gateway");
    gateway.disconnect();
  });

  it("does not fall back when the server refuses admission after open", async () => {
    const gateway = new RoomGateway();
    const rejected = vi.fn();
    gateway.on("admission-rejected", rejected);
    connectRoom(gateway);
    await vi.advanceTimersByTimeAsync(0);
    const socket = TestWebSocket.instances[0]!;
    socket.open();
    socket.closeWith(GatewayCloseCode.AdmissionRejected, "Not admitted");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(rejected).toHaveBeenCalledOnce();
    expect(urls()).toEqual(["ws://meet.test/api/rt/channels/voice-a/ws?v=1"]);
    expect(mocks.takeRoomSocketTicket).toHaveBeenCalledOnce();
    gateway.disconnect();
  });

  it("does not fall back on an application close code, even before open", async () => {
    const gateway = new RoomGateway();
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    TestWebSocket.instances[0]!.closeWith(GatewayCloseCode.AdmissionRejected);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(urls()).toEqual(["ws://meet.test/api/rt/gateway"]);
    gateway.disconnect();
  });

  it("does not fall back when the ticket is refused (no socket is opened)", async () => {
    mocks.fetchSocketProtocols.mockRejectedValue(
      Object.assign(new Error("refused"), { status: 401 }),
    );
    const gateway = new RoomGateway();
    gateway.on("error", () => {});
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    expect(TestWebSocket.instances).toHaveLength(0);

    // Resolves again: the retry still asks for the gateway path.
    mocks.fetchSocketProtocols.mockResolvedValue(["ralph.realtime.v1"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(urls()[0]).toBe("ws://meet.test/api/rt/gateway");
    gateway.disconnect();
  });

  it("does not fall back when an open gateway socket drops", async () => {
    const gateway = new RoomGateway();
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    const socket = TestWebSocket.instances[0]!;
    socket.open();
    socket.closeWith(1006);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(urls().every((url) => url.includes("/api/rt/"))).toBe(true);
    gateway.disconnect();
  });

  it("tries the gateway again after the backoff when the main path fails too", async () => {
    const gateway = new RoomGateway();
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    TestWebSocket.instances[0]!.failUpgrade();
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()).toEqual([
      "ws://meet.test/api/rt/gateway",
      "ws://meet.test/api/gateway",
    ]);

    // The main path fails before open as well (offline): no second
    // immediate retry, and the window is closed.
    TestWebSocket.instances[1]!.failUpgrade();
    await vi.advanceTimersByTimeAsync(0);
    expect(TestWebSocket.instances).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(urls()[2]).toBe("ws://meet.test/api/rt/gateway");
    gateway.disconnect();
  });

  it("stays on the main path for 5 minutes, then tries the gateway again", async () => {
    const gateway = new RoomGateway();
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    TestWebSocket.instances[0]!.failUpgrade();
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()[1]).toBe("ws://meet.test/api/gateway");
    gateway.disconnect();

    await vi.advanceTimersByTimeAsync(GATEWAY_FALLBACK_MS - 1_000);
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()[2]).toBe("ws://meet.test/api/gateway");
    gateway.disconnect();

    await vi.advanceTimersByTimeAsync(2_000);
    connectGlobal(gateway);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()[3]).toBe("ws://meet.test/api/rt/gateway");
    gateway.disconnect();
  });
});

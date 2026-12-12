import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";
import { TIME_ZONE_HEADER } from "@/lib/request-time-zone";
import {
  buildSocketTicketProtocols,
  issueSocketTicket,
  type SocketTicketAudience,
} from "@/lib/voice/socket-ticket";
import {
  isAllowedRealtimeOrigin,
  requireAuthenticatedWebSocket,
  requireWebSocket,
} from "@/server/realtime-admission";

const SECRET = "test-ticket-secret";
const ORIGIN = "https://yap.test";

function upgrade(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    headers: { Upgrade: "websocket", Origin: ORIGIN, ...headers },
  });
}

async function ticketFor(
  audience: SocketTicketAudience,
  roomSlug: string,
  expiresAt = Date.now() + 60_000,
): Promise<string> {
  return issueSocketTicket(
    {
      accessMode: "authenticated",
      audience,
      expiresAt,
      nonce: "nonce-0123456789",
      roomSlug,
      subject: "user-test",
    },
    SECRET,
  );
}

async function protocolsFor(
  audience: SocketTicketAudience,
  roomSlug: string,
): Promise<string> {
  return buildSocketTicketProtocols(await ticketFor(audience, roomSlug)).join(
    ", ",
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("requireWebSocket", () => {
  it("answers a request without an upgrade with 426", async () => {
    const response = requireWebSocket(new Request(`${ORIGIN}/api/gateway`));
    expect(response?.status).toBe(426);
    await expect(response?.text()).resolves.toBe("Expected WebSocket upgrade");
  });

  it("answers a non-websocket upgrade with 426 and lets websocket through", () => {
    const h2c = new Request(`${ORIGIN}/api/gateway`, {
      headers: { Upgrade: "h2c" },
    });
    expect(requireWebSocket(h2c)?.status).toBe(426);
    expect(requireWebSocket(upgrade("/api/gateway"))).toBeNull();
  });
});

describe("isAllowedRealtimeOrigin", () => {
  it("allows the request's own origin and the configured ones", () => {
    const env = {
      REALTIME_ALLOWED_ORIGINS: " http://localhost:5173 , https://app.test ",
    };
    for (const origin of [
      ORIGIN,
      "http://localhost:5173",
      "https://app.test",
    ]) {
      expect(
        isAllowedRealtimeOrigin(upgrade("/", { Origin: origin }), env),
      ).toBe(true);
    }
  });

  it("refuses a missing or unlisted origin", () => {
    const missing = new Request(ORIGIN, { headers: { Upgrade: "websocket" } });
    expect(isAllowedRealtimeOrigin(missing, {})).toBe(false);
    expect(
      isAllowedRealtimeOrigin(
        upgrade("/", { Origin: "https://evil.test" }),
        {},
      ),
    ).toBe(false);
  });
});

describe("requireAuthenticatedWebSocket", () => {
  const env = { REALTIME_TICKET_SECRET: SECRET };

  it("answers a plain request with 426 before anything else", async () => {
    const result = await requireAuthenticatedWebSocket(
      new Request(`${ORIGIN}/api/gateway`),
      env,
      "global",
      "global-gateway",
    );
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(426);
  });

  it("answers an unlisted origin with 403, naming the kind of room only", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const result = await requireAuthenticatedWebSocket(
      upgrade("/api/channels/dm-call-u1-u2/ws", {
        Origin: "https://evil.test",
      }),
      env,
      "room",
      "dm-call-u1-u2",
    );
    expect((result as Response).status).toBe(403);
    await expect((result as Response).text()).resolves.toBe(
      "Realtime origin is not allowed",
    );
    const fields = warn.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(fields.room_kind).toBe("dm-call");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("dm-call-u1-u2");
  });

  it("answers a missing origin with 403", async () => {
    const request = new Request(`${ORIGIN}/api/gateway`, {
      headers: { Upgrade: "websocket" },
    });
    const result = await requireAuthenticatedWebSocket(
      request,
      env,
      "global",
      "global-gateway",
    );
    expect((result as Response).status).toBe(403);
  });

  it("answers 401 when no ticket secret is configured", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    const result = await requireAuthenticatedWebSocket(
      upgrade("/api/gateway", {
        "Sec-WebSocket-Protocol": await protocolsFor(
          "global",
          "global-gateway",
        ),
      }),
      {},
      "global",
      "global-gateway",
    );
    expect((result as Response).status).toBe(401);
    await expect((result as Response).text()).resolves.toBe(
      "Realtime admission is not configured",
    );
  });

  it.each([
    ["missing protocols", undefined],
    ["a protocol that is not ours", "chat"],
    ["a realtime protocol without a ticket", "ralph.realtime.v1"],
  ])("answers 401 for %s", async (_name, protocol) => {
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    const result = await requireAuthenticatedWebSocket(
      upgrade(
        "/api/gateway",
        protocol ? { "Sec-WebSocket-Protocol": protocol } : {},
      ),
      env,
      "global",
      "global-gateway",
    );
    expect((result as Response).status).toBe(401);
    await expect((result as Response).text()).resolves.toBe(
      "Missing realtime capability",
    );
  });

  it("answers 401 for a ticket with a bad signature, another room or audience, or expired", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    const forged = buildSocketTicketProtocols(
      `${await ticketFor("room", "c1")}x`,
    ).join(", ");
    const expired = buildSocketTicketProtocols(
      await ticketFor("room", "c1", Date.now() - 1),
    ).join(", ");
    const cases: [string, "room" | "voice", string, string][] = [
      ["forged", "room", "c1", forged],
      ["expired", "room", "c1", expired],
      ["other room", "room", "c2", await protocolsFor("room", "c1")],
      ["other audience", "voice", "c1", await protocolsFor("room", "c1")],
    ];
    for (const [, audience, roomSlug, protocol] of cases) {
      const result = await requireAuthenticatedWebSocket(
        upgrade(`/api/channels/${roomSlug}/ws`, {
          "Sec-WebSocket-Protocol": protocol,
        }),
        env,
        audience,
        roomSlug,
      );
      expect((result as Response).status).toBe(401);
      await expect((result as Response).text()).resolves.toBe(
        "Invalid realtime capability",
      );
    }
  });

  it("hands on the request with admission headers and the realtime protocol", async () => {
    const request = upgrade("/api/channels/c1/ws?v=1", {
      "Sec-WebSocket-Protocol": await protocolsFor("room", "c1"),
      "x-ralph-realtime-subject": "someone-else",
      [TIME_ZONE_HEADER]: "Pacific/Auckland",
    });
    Object.defineProperty(request, "cf", {
      value: { timezone: "America/Chicago" },
    });

    const result = await requireAuthenticatedWebSocket(
      request,
      env,
      "room",
      "c1",
    );
    if (result instanceof Response) throw new Error("expected admission");

    const headers = result.request.headers;
    expect(result.request.url).toBe(request.url);
    expect(headers.get("Sec-WebSocket-Protocol")).toBe("ralph.realtime.v1");
    expect(headers.get("x-ralph-realtime-subject")).toBe("user-test");
    expect(headers.get("x-ralph-realtime-audience")).toBe("room");
    expect(headers.get("x-ralph-realtime-room-slug")).toBe("c1");
    // Cloudflare's zone, never the one the client sent.
    expect(headers.get(TIME_ZONE_HEADER)).toBe("America/Chicago");
  });

  it("sets no time zone without one from Cloudflare", async () => {
    const result = await requireAuthenticatedWebSocket(
      upgrade("/api/channels/c1/voice", {
        "Sec-WebSocket-Protocol": await protocolsFor("voice", "c1"),
        [TIME_ZONE_HEADER]: "Pacific/Auckland",
      }),
      env,
      "voice",
      "c1",
    );
    if (result instanceof Response) throw new Error("expected admission");
    expect(result.request.headers.get(TIME_ZONE_HEADER)).toBeNull();
  });
});

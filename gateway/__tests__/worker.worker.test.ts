import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import {
  buildSocketTicketProtocols,
  issueSocketTicket,
  type SocketTicketAudience,
} from "../../src/lib/voice/socket-ticket";
import { UPGRADE_FORWARD_HEADER } from "../../realtime/connect-timing";
import gateway, { type GatewayEnv } from "../worker";

const ORIGIN = "https://yap.test";
const SECRET = "gateway-test-secret";

interface Forwarded {
  namespace: "MEETING_ROOM" | "VOICE_ROOM";
  name: string;
  request: Request;
}

interface RecordingEnv {
  env: GatewayEnv;
  forwarded: Forwarded[];
}

/** Namespaces that record what the gateway hands them instead of upgrading. */
function recordingEnv(): RecordingEnv {
  const forwarded: Forwarded[] = [];
  const namespace = (label: Forwarded["namespace"]) =>
    ({
      idFromName: (name: string) => name as unknown as DurableObjectId,
      get: (id: unknown) => ({
        fetch: async (request: Request) => {
          forwarded.push({ namespace: label, name: String(id), request });
          return new Response("recorded", { status: 200 });
        },
      }),
    }) as unknown as DurableObjectNamespace;
  return {
    forwarded,
    env: {
      MEETING_ROOM: namespace("MEETING_ROOM"),
      VOICE_ROOM: namespace("VOICE_ROOM"),
      REALTIME_TICKET_SECRET: SECRET,
    },
  };
}

function realEnv(): GatewayEnv {
  return {
    MEETING_ROOM: env.MEETING_ROOM,
    VOICE_ROOM: env.VOICE_ROOM,
    REALTIME_TICKET_SECRET: SECRET,
  };
}

async function protocols(
  audience: SocketTicketAudience,
  roomSlug: string,
): Promise<string> {
  const ticket = await issueSocketTicket(
    {
      accessMode: "authenticated",
      audience,
      expiresAt: Date.now() + 60_000,
      nonce: crypto.randomUUID(),
      roomSlug,
      subject: "user-test",
    },
    SECRET,
  );
  return buildSocketTicketProtocols(ticket).join(", ");
}

async function upgrade(
  path: string,
  audience: SocketTicketAudience,
  roomSlug: string,
  headers: Record<string, string> = {},
): Promise<Request> {
  return new Request(`${ORIGIN}${path}`, {
    headers: {
      Upgrade: "websocket",
      Origin: ORIGIN,
      "Sec-WebSocket-Protocol": await protocols(audience, roomSlug),
      ...headers,
    },
  });
}

function closeSocket(response: Response) {
  const socket = response.webSocket;
  if (!socket) return;
  socket.accept();
  socket.close(1000, "test done");
}

describe("gateway routing", () => {
  it.each<{
    path: string;
    audience: SocketTicketAudience;
    roomSlug: string;
    namespace: Forwarded["namespace"];
    objectPath: string;
  }>([
    {
      path: "/api/rt/gateway?v=1",
      audience: "global",
      roomSlug: "global-gateway",
      namespace: "MEETING_ROOM",
      objectPath: "/api/gateway",
    },
    {
      path: "/api/rt/channels/chan-1/ws?v=1",
      audience: "room",
      roomSlug: "chan-1",
      namespace: "MEETING_ROOM",
      objectPath: "/api/channels/chan-1/ws",
    },
    {
      path: "/api/rt/channels/chan-1/voice?v=1",
      audience: "voice",
      roomSlug: "chan-1",
      namespace: "VOICE_ROOM",
      objectPath: "/api/channels/chan-1/voice",
    },
  ])(
    "sends $path to $namespace $roomSlug as $objectPath",
    async ({ path, audience, roomSlug, namespace, objectPath }) => {
      const { env: recording, forwarded } = recordingEnv();
      const request = await upgrade(path, audience, roomSlug, {
        // A client's own copy of the Worker-set header must not survive.
        [UPGRADE_FORWARD_HEADER]: "verify=0;sent=1;isolate=warm",
      });

      const response = await gateway.fetch(request, recording);

      expect(response.status).toBe(200);
      expect(forwarded).toHaveLength(1);
      const [call] = forwarded;
      expect(call.namespace).toBe(namespace);
      expect(call.name).toBe(roomSlug);
      const url = new URL(call.request.url);
      expect(url.origin).toBe(ORIGIN);
      expect(url.pathname).toBe(objectPath);
      expect(url.search).toBe("?v=1");
      expect(call.request.headers.get("Upgrade")).toBe("websocket");
      expect(call.request.headers.get("x-ralph-realtime-subject")).toBe(
        "user-test",
      );
      expect(call.request.headers.get("Sec-WebSocket-Protocol")).toBe(
        "ralph.realtime.v1",
      );
      expect(call.request.headers.get(UPGRADE_FORWARD_HEADER)).toMatch(
        /^verify=[\d.]+;sent=\d+;isolate=(cold|warm)$/,
      );
      expect(call.request.headers.get(UPGRADE_FORWARD_HEADER)).not.toContain(
        "sent=1;",
      );
    },
  );

  it.each([
    "/",
    "/api/gateway",
    "/api/channels/chan-1/ws",
    "/api/rt",
    "/api/rt/",
    "/api/rt/other",
    "/api/rt/gateway/extra",
    "/api/rt/channels/chan-1",
    "/api/rt/channels/chan-1/other",
    "/api/rt/channels/chan-1/ws/extra",
    "/api/rt/channels//ws",
    "/api/rt/channels/a/b/ws",
  ])("answers %s with 404 and touches no object", async (path) => {
    const { env: recording, forwarded } = recordingEnv();
    const request = await upgrade(path, "room", "chan-1");

    const response = await gateway.fetch(request, recording);

    expect(response.status).toBe(404);
    expect(forwarded).toEqual([]);
  });
});

describe("gateway channel ids", () => {
  // The app Worker takes the room id raw from the path (custom-server-entry
  // test "takes the room id raw"); the gateway does the same. A ticket cannot
  // name an encoded id, so one is refused (401) before any object is touched.
  it.each(["ws", "voice"] as const)(
    "takes the %s room id raw: %%41 is not A",
    async (kind) => {
      const { env: recording, forwarded } = recordingEnv();
      const audience = kind === "ws" ? "room" : "voice";
      const request = await upgrade(
        `/api/rt/channels/%41/${kind}`,
        audience,
        "A",
      );

      expect((await gateway.fetch(request, recording)).status).toBe(401);
      expect(forwarded).toEqual([]);
    },
  );

  it("passes the raw id to the object name and the ticket check", async () => {
    const { env: recording, forwarded } = recordingEnv();
    const slug = "Room_1-b";
    const response = await gateway.fetch(
      await upgrade(`/api/rt/channels/${slug}/ws`, "room", slug),
      recording,
    );
    expect(response.status).toBe(200);
    expect(forwarded.map((call) => call.name)).toEqual([slug]);
  });
});

describe("gateway admission", () => {
  it.each(["/api/rt/gateway", "/api/rt/channels/chan-1/ws"])(
    "answers a plain request to %s with 426",
    async (path) => {
      const { env: recording, forwarded } = recordingEnv();
      const response = await gateway.fetch(
        new Request(`${ORIGIN}${path}`),
        recording,
      );
      expect(response.status).toBe(426);
      expect(await response.text()).toBe("Expected WebSocket upgrade");
      expect(forwarded).toEqual([]);
    },
  );

  it("answers an unlisted origin with 403", async () => {
    const { env: recording, forwarded } = recordingEnv();
    const request = await upgrade(
      "/api/rt/channels/chan-1/ws",
      "room",
      "chan-1",
      { Origin: "https://evil.test" },
    );
    expect((await gateway.fetch(request, recording)).status).toBe(403);
    expect(forwarded).toEqual([]);
  });

  it("answers a missing or wrong-room ticket with 401", async () => {
    const { env: recording, forwarded } = recordingEnv();
    const missing = new Request(`${ORIGIN}/api/rt/gateway`, {
      headers: { Upgrade: "websocket", Origin: ORIGIN },
    });
    const otherRoom = await upgrade(
      "/api/rt/channels/chan-1/ws",
      "room",
      "chan-2",
    );
    const otherAudience = await upgrade(
      "/api/rt/channels/chan-1/voice",
      "room",
      "chan-1",
    );
    for (const request of [missing, otherRoom, otherAudience]) {
      expect((await gateway.fetch(request, recording)).status).toBe(401);
    }
    expect(forwarded).toEqual([]);
  });
});

describe("gateway early data", () => {
  it.each([
    "/api/rt/gateway",
    "/api/rt/channels/chan-1/ws",
    "/api/rt/channels/chan-1/voice",
  ])("answers early data on %s with 425", async (path) => {
    const { env: recording, forwarded } = recordingEnv();
    const request = await upgrade(path, "room", "chan-1", {
      "Early-Data": "1",
    });
    const response = await gateway.fetch(request, recording);
    expect(response.status).toBe(425);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(forwarded).toEqual([]);
  });

  it("answers an early plain GET of a socket path with 425, not 426", async () => {
    const { env: recording } = recordingEnv();
    const response = await gateway.fetch(
      new Request(`${ORIGIN}/api/rt/gateway`, {
        headers: { "Early-Data": "1" },
      }),
      recording,
    );
    expect(response.status).toBe(425);
  });

  it("answers an early request to an unknown path with 404", async () => {
    const { env: recording } = recordingEnv();
    const response = await gateway.fetch(
      new Request(`${ORIGIN}/api/rt/other`, {
        headers: { "Early-Data": "1" },
      }),
      recording,
    );
    expect(response.status).toBe(404);
  });
});

describe("gateway upgrades into the app Worker's objects", () => {
  it.each<{
    path: string;
    audience: SocketTicketAudience;
    roomSlug: () => string;
  }>([
    {
      path: "/api/rt/gateway",
      audience: "global",
      roomSlug: () => "global-gateway",
    },
    {
      path: "/api/rt/channels/{slug}/ws",
      audience: "room",
      roomSlug: () => crypto.randomUUID(),
    },
    {
      path: "/api/rt/channels/{slug}/voice",
      audience: "voice",
      roomSlug: () => crypto.randomUUID(),
    },
  ])(
    "answers 101 for $path with the same timing entries as the app Worker",
    async ({ path, audience, roomSlug }) => {
      const slug = roomSlug();
      const request = await upgrade(
        `${path.replace("{slug}", slug)}?v=1`,
        audience,
        slug,
      );

      const response = await gateway.fetch(request, realEnv());

      expect(response.status).toBe(101);
      const timing = response.headers.get("Server-Timing") ?? "";
      expect(timing).toMatch(/do;dur=\d+(\.\d+)?/);
      expect(timing).toMatch(/isolate;desc="(cold|warm)"/);
      closeSocket(response);
    },
  );

  it("labels the isolate warm on an upgrade after the first request it served", async () => {
    // Whatever ran before in this isolate, the first fetch here has counted.
    const slug = crypto.randomUUID();
    const first = await gateway.fetch(
      await upgrade(`/api/rt/channels/${slug}/ws`, "room", slug),
      realEnv(),
    );
    const second = await gateway.fetch(
      await upgrade(`/api/rt/channels/${slug}/ws`, "room", slug),
      realEnv(),
    );

    expect(first.status).toBe(101);
    expect(second.status).toBe(101);
    // `isolate` is the Worker's; the object's entry has its own name.
    expect(second.headers.get("Server-Timing")).toMatch(
      /^doBoot;dur=[^,]+, do;dur=[^,]+, isolate;desc="warm"$/,
    );
    closeSocket(first);
    closeSocket(second);
  });

  it("spends the ticket once", async () => {
    const slug = crypto.randomUUID();
    const first = await upgrade(`/api/rt/channels/${slug}/ws`, "room", slug);
    const open = await gateway.fetch(new Request(first), realEnv());
    expect(open.status).toBe(101);
    const replay = await gateway.fetch(first, realEnv());
    expect(replay.status).toBe(401);
    closeSocket(open);
  });
});

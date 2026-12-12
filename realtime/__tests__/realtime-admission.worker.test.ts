import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { noteIsolateRequest } from "../../src/server/isolate";
import { forwardUpgrade, startUpgrade } from "../../src/server/socket-upgrade";
import type { IsolateLabel } from "../connect-timing";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
  type RealtimeAdmissionContext,
} from "../realtime-admission";

type Audience = "room" | "voice";

async function admission(
  audience: Audience,
  roomSlug: string,
  expiresAt = Date.now() + 60_000,
): Promise<RealtimeAdmissionContext> {
  return createRealtimeAdmissionContext({
    accessMode: "authenticated",
    audience,
    expiresAt,
    nonce: crypto.randomUUID(),
    roomSlug,
    subject: "user-test",
  });
}

/** The upgrade the worker forwards to the object that accepts the socket. */
function upgrade(audience: Audience, context: RealtimeAdmissionContext) {
  const namespace = audience === "room" ? env.MEETING_ROOM : env.VOICE_ROOM;
  const path = audience === "room" ? "ws" : "voice";
  return namespace
    .get(namespace.idFromName(context.roomSlug))
    .fetch(`https://internal/api/channels/${context.roomSlug}/${path}?v=1`, {
      headers: appendRealtimeAdmissionHeaders(
        new Headers({ Upgrade: "websocket" }),
        context,
      ),
    });
}

function closeSockets(responses: Response[]) {
  for (const response of responses) {
    const socket = response.webSocket;
    if (!socket) continue;
    socket.accept();
    socket.close(1000, "test done");
  }
}

describe.each<Audience>(["room", "voice"])(
  "%s socket replay protection",
  (audience) => {
    it("accepts a ticket once when concurrent upgrades race with it", async () => {
      const context = await admission(audience, crypto.randomUUID());

      const responses = await Promise.all([
        upgrade(audience, context),
        upgrade(audience, context),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([
        101, 401,
      ]);
      closeSockets(responses);
    });

    it("refuses a ticket that was already used", async () => {
      const context = await admission(audience, crypto.randomUUID());

      const first = await upgrade(audience, context);
      expect(first.status).toBe(101);
      const replay = await upgrade(audience, context);
      expect(replay.status).toBe(401);
      closeSockets([first, replay]);
    });

    it("refuses an expired ticket", async () => {
      const context = await admission(
        audience,
        crypto.randomUUID(),
        Date.now() - 1,
      );

      const response = await upgrade(audience, context);
      expect(response.status).toBe(401);
    });
  },
);

describe("ticket audiences", () => {
  it("keeps a room ticket and a voice ticket for the same room independent", async () => {
    const roomSlug = crypto.randomUUID();
    const room = await upgrade("room", await admission("room", roomSlug));
    const voice = await upgrade("voice", await admission("voice", roomSlug));
    expect([room.status, voice.status]).toEqual([101, 101]);
    closeSockets([room, voice]);
  });

  it("does not let a room ticket open a voice socket", async () => {
    // The upgrade goes to the voice room, but the ticket names the room socket.
    const response = await upgrade(
      "voice",
      await admission("room", crypto.randomUUID()),
    );
    expect(response.status).toBe(401);
  });
});

describe("room socket upgrade timing", () => {
  it("stamps the 101 with the object's boot: cold once, warm after", async () => {
    const roomSlug = crypto.randomUUID();
    const first = await upgrade("room", await admission("room", roomSlug));
    const second = await upgrade("room", await admission("room", roomSlug));

    expect(first.status).toBe(101);
    expect(first.headers.get("Server-Timing")).toMatch(
      /^doBoot;dur=\d+(\.\d+)?;desc="cold"$/,
    );
    expect(second.status).toBe(101);
    expect(second.headers.get("Server-Timing")).toBe(
      'doBoot;dur=0;desc="warm"',
    );
    closeSockets([first, second]);
  });
});

/** The first frame the server sends on an upgraded socket. */
function firstFrame(response: Response): Promise<{
  op: number;
  d: Record<string, unknown>;
}> {
  const socket = response.webSocket;
  if (!socket) throw new Error("no socket on the upgrade response");
  return new Promise((resolve) => {
    socket.addEventListener(
      "message",
      (event) => resolve(JSON.parse(String(event.data))),
      { once: true },
    );
    socket.accept();
  });
}

describe.each<Audience>(["room", "voice"])(
  "%s connect timing in Hello",
  (audience) => {
    it("tells the client how the connect went, and keeps the rest of Hello", async () => {
      const context = await admission(audience, crypto.randomUUID());
      const response = await upgrade(audience, context);

      expect(response.status).toBe(101);
      const hello = await firstFrame(response);
      expect(hello.op).toBe(8);
      expect(hello.d).toMatchObject({
        heartbeat_interval: expect.any(Number),
        gateway_version: 1,
        timing: {
          accept_ms: expect.any(Number),
          admit_ms: expect.any(Number),
        },
      });
      // Nothing from a Worker that did not hand the upgrade over.
      expect(hello.d.timing).not.toHaveProperty("verify_ms");
      response.webSocket?.close(1000, "test done");
    });
  },
);

describe("socket upgrade through the Worker's hand-off", () => {
  function handOff(
    audience: Audience,
    context: RealtimeAdmissionContext,
    isolate?: IsolateLabel,
  ) {
    const namespace = audience === "room" ? env.MEETING_ROOM : env.VOICE_ROOM;
    const path = audience === "room" ? "ws" : "voice";
    const stub = namespace.get(namespace.idFromName(context.roomSlug));
    const start = startUpgrade(isolate);
    const request = new Request(
      `https://internal/api/channels/${context.roomSlug}/${path}?v=1`,
      {
        headers: appendRealtimeAdmissionHeaders(
          new Headers({ Upgrade: "websocket" }),
          context,
        ),
      },
    );
    return forwardUpgrade(stub, request, start, {
      audience,
      roomSlug: context.roomSlug,
    });
  }

  it("hands the object the Worker's numbers for Hello", async () => {
    const context = await admission("room", crypto.randomUUID());
    const response = await handOff("room", context);

    expect(response.status).toBe(101);
    const hello = await firstFrame(response);
    expect(hello.d.timing).toMatchObject({
      verify_ms: expect.any(Number),
      worker_isolate: expect.stringMatching(/^(cold|warm)$/),
      transit_ms: expect.any(Number),
      boot: "cold",
      boot_ms: expect.any(Number),
    });
    response.webSocket?.close(1000, "test done");
  });

  it("stamps the 101 with the object's entries, then do and isolate", async () => {
    const context = await admission("room", crypto.randomUUID());
    const response = await handOff("room", context);

    expect(response.status).toBe(101);
    expect(response.headers.get("Server-Timing")).toMatch(
      /^doBoot;dur=\d+(\.\d+)?;desc="cold", do;dur=\d+(\.\d+)?, isolate;desc="(cold|warm)"$/,
    );
    closeSockets([response]);
  });

  it("labels the Worker's isolate warm once it has served a request", async () => {
    // The Worker entry counts each invocation; the second one finds it warm.
    noteIsolateRequest();
    const isolate = noteIsolateRequest();
    expect(isolate).toBe("warm");

    const context = await admission("room", crypto.randomUUID());
    const response = await handOff("room", context, isolate);

    expect(response.status).toBe(101);
    // The object's entry carries its own name; only the Worker's is `isolate`.
    expect(response.headers.get("Server-Timing")).toMatch(
      /^doBoot;dur=[^,]+, do;dur=[^,]+, isolate;desc="warm"$/,
    );
    const hello = await firstFrame(response);
    expect(hello.d.timing).toMatchObject({ worker_isolate: "warm" });
    expect(hello.d.timing).not.toHaveProperty("isolate");
    response.webSocket?.close(1000, "test done");
  });

  it("passes a refusal through without a timing header", async () => {
    const context = await admission("room", crypto.randomUUID());
    const spent = await handOff("room", context);
    closeSockets([spent]);
    const replay = await handOff("room", context);

    expect(replay.status).toBe(401);
    expect(replay.headers.get("Server-Timing")).toBeNull();
  });
});

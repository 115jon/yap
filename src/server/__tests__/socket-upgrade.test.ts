import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseUpgradeForward,
  UPGRADE_FORWARD_HEADER,
} from "../../../realtime/connect-timing";
import { logger } from "@/lib/logger";
import { forwardUpgrade, startUpgrade } from "@/server/socket-upgrade";

function upgradeRequest(): Request {
  return new Request("https://yap.test/api/channels/c1/ws?v=1", {
    headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "p" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("forwardUpgrade", () => {
  it("tells the object what the Worker measured, over a header the client cannot set", async () => {
    let seen: Request | undefined;
    const request = new Request("https://yap.test/api/channels/c1/ws?v=1", {
      headers: {
        Upgrade: "websocket",
        [UPGRADE_FORWARD_HEADER]: "verify=1;sent=1;isolate=warm",
      },
    });

    await forwardUpgrade(
      {
        fetch: async (forwarded) => {
          seen = forwarded;
          return new Response("Unauthorized", { status: 401 });
        },
      },
      request,
      { receivedAt: performance.now() - 25, isolate: "cold" },
      { audience: "room", roomSlug: "c1" },
    );

    const forward = parseUpgradeForward(
      seen?.headers.get(UPGRADE_FORWARD_HEADER) ?? null,
    );
    // The Worker's own reading, not the one the client sent.
    expect(forward?.isolate).toBe("cold");
    expect(forward?.verifyMs).toBeGreaterThanOrEqual(25);
    expect(forward?.sentAt).toBeGreaterThan(1_000);
    expect(seen?.headers.get("Upgrade")).toBe("websocket");
  });

  it("takes the label it is given, not the isolate's state now", () => {
    expect(startUpgrade("warm").isolate).toBe("warm");
    expect(startUpgrade("cold").isolate).toBe("cold");
  });

  it("logs one line for the upgrade with the Worker's durations", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});

    const response = await forwardUpgrade(
      {
        fetch: async () =>
          new Response("Unauthorized", {
            status: 401,
            headers: { "Server-Timing": 'doBoot;dur=0;desc="warm"' },
          }),
      },
      upgradeRequest(),
      { receivedAt: performance.now() - 10, isolate: "warm" },
      { audience: "voice", roomSlug: "c1" },
    );

    expect(response.status).toBe(401);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("realtime.upgrade", {
      audience: "voice",
      room_kind: "channel",
      status: 401,
      isolate: "warm",
      verify_ms: expect.any(Number),
      do_ms: expect.any(Number),
      total_ms: expect.any(Number),
      object_timing: 'doBoot;dur=0;desc="warm"',
    });
    const [, fields] = info.mock.calls[0] ?? [];
    expect(fields?.verify_ms).toBeGreaterThanOrEqual(10);
  });

  it("returns a refusal as the object sent it, without timing entries", async () => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    const refusal = new Response("Unauthorized", { status: 401 });

    const response = await forwardUpgrade(
      { fetch: async () => refusal },
      upgradeRequest(),
      startUpgrade(),
      { audience: "room", roomSlug: "c1" },
    );

    expect(response).toBe(refusal);
    expect(response.headers.get("Server-Timing")).toBeNull();
  });

  it("never logs the room's slug, which names the users in a DM call", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const slug = "dm-call-user-aaaa-user-bbbb";

    await forwardUpgrade(
      { fetch: async () => new Response("Unauthorized", { status: 401 }) },
      upgradeRequest(),
      startUpgrade(),
      { audience: "voice", roomSlug: slug },
    );

    const [, fields] = info.mock.calls[0] ?? [];
    expect(fields?.room_kind).toBe("dm-call");
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/aaaa|bbbb|dm-call-/);
  });
});

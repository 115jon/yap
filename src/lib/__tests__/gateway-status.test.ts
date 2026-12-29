import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("cloudflare:workers", () => ({
  env: {
    MEETING_ROOM: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: mocks.fetch }),
    },
  },
}));

import { setGatewayStatus } from "../api-helpers";

describe("setGatewayStatus", () => {
  beforeEach(() => {
    mocks.fetch.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("returns the status that holds on the gateway", async () => {
    mocks.fetch.mockResolvedValue(Response.json({ status: "dnd" }));

    expect(await setGatewayStatus("user-1", "online")).toBe("dnd");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({
      target_user_id: "user-1",
      event: "PRESENCE_UPDATE",
      data: { user_id: "user-1", status: "online" },
    });
  });

  it("tries once more when the first call does not arrive", async () => {
    mocks.fetch
      .mockRejectedValueOnce(new Error("reset"))
      .mockResolvedValueOnce(Response.json({ status: "offline" }));

    expect(await setGatewayStatus("user-1", "offline")).toBe("offline");
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("returns null and logs each failure when both calls fail", async () => {
    mocks.fetch
      .mockRejectedValueOnce(new Error("reset"))
      .mockResolvedValueOnce(new Response("no", { status: 500 }));

    expect(await setGatewayStatus("user-1", "offline")).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});

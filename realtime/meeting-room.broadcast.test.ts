import { describe, expect, it, vi } from "vitest";

import { MeetingRoom } from "./meeting-room";

vi.mock("cloudflare:workers", () => ({
  env: {},
  DurableObject: class {},
}));

// Drive the gateway's fan-out code without opening real sockets or starting
// the Durable Object's storage and alarm lifecycle.
function gateway(fields: object) {
  return Object.assign(Object.create(MeetingRoom.prototype), fields) as {
    buildPresenceListPayload(viewerId: string): unknown;
  };
}

describe("gateway presence lists", () => {
  it("groups sessions in one pass and keeps platform, status and audience order", () => {
    const sessions = new Map(
      [
        { user_id: "a", platform: "web" },
        { user_id: "b", status: "idle", platform: "mobile" },
        { user_id: "a", status: "online", platform: "desktop" },
        { user_id: "a", status: "dnd", platform: "web" },
        { user_id: "a", status: "idle", platform: "mobile", standby: true },
        { user_id: "hidden", status: "offline", platform: "desktop" },
        { user_id: "self", status: "offline", platform: "invalid" },
        { user_id: "unknown", platform: "mobile" },
        { user_id: "standby", status: "online", standby: true },
        { status: "online" },
      ].map((session, index) => [index, session] as const),
    );
    const scans = vi.spyOn(sessions, Symbol.iterator);
    const forPresenceList = vi.fn(() => ({
      activities: new Map([["b", { name: "game" }]]),
      catchUp: true,
    }));
    const room = gateway({ sessions, gameActivity: { forPresenceList } });
    expect(room.buildPresenceListPayload("self")).toEqual({
      payload: {
        user_ids: ["a", "b"],
        users: [
          {
            user_id: "a",
            status: "online",
            platforms: ["web", "desktop"],
            game_activity: null,
          },
          {
            user_id: "b",
            status: "idle",
            platforms: ["mobile"],
            game_activity: { name: "game" },
          },
          {
            user_id: "self",
            status: "offline",
            platforms: [],
            game_activity: null,
          },
        ],
      },
      catchUp: true,
    });
    expect(forPresenceList).toHaveBeenCalledWith("self", ["a", "b", "self"]);
    expect(scans).toHaveBeenCalledTimes(1);
  });
});

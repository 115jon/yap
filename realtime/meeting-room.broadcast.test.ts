import { describe, expect, it, vi } from "vitest";

import { MeetingRoom } from "./meeting-room";
import { DeliveryOrder } from "./meeting-room/second-read";

vi.mock("cloudflare:workers", () => ({
  env: {},
  DurableObject: class {},
}));

// Drive the gateway's fan-out code without opening real sockets or starting
// the Durable Object's storage and alarm lifecycle.
function gateway(fields: object) {
  return Object.assign(Object.create(MeetingRoom.prototype), fields) as {
    buildPresenceListPayload(viewerId: string): unknown;
    broadcastToServerMembers(
      serverId: string,
      msg: unknown,
      excludeWs?: unknown,
    ): Promise<void>;
    fetch(request: Request): Promise<Response>;
    makeReplayEntry(
      session: { outbound_seq: number },
      msg: unknown,
    ): { seq: number };
    trimReplayBuffer(entries: unknown[]): unknown[];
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

it("delivers once per socket in order across overlapping server, channel and resume subscriptions", async () => {
  const session = (id: string, user = id) => ({
    id,
    user_id: user,
    subscribed_servers: ["s"],
    subscribed_channels: ["c"],
  });
  const sessions = new Map([
    ["phone", session("phone", "a")],
    ["desktop", session("desktop", "a")],
    ["resuming", session("resuming")],
    ["channel", session("channel")],
    ["excluded", session("excluded")],
    ["denied", session("denied")],
    ["left", session("left")],
    ["anonymous", session("anonymous", "")],
  ]);
  const server = new Set([
    "phone",
    "desktop",
    "excluded",
    "denied",
    "left",
    "anonymous",
  ]);
  const channel = new Set([
    "phone",
    "desktop",
    "channel",
    "resuming",
    "excluded",
    "denied",
  ]);
  const delivered: string[] = [];
  const members = new Set(["a", "resuming", "channel", "denied", "held"]);
  const room = gateway({
    sessions,
    serverSubscriptions: new Map([["s", server]]),
    channelSubscriptions: new Map([["c", channel]]),
    resumingSockets: new Set(["phone", "resuming"]),
    resumableSessions: new Map([
      ["phone", session("phone", "a")],
      ["held", session("held")],
    ]),
    deliveryOrder: new DeliveryOrder(),
    resolveServerMembership: async (_: string, ids: string[]) =>
      new Map(ids.map((id) => [id, members.has(id)])),
    resolveServerChannelAccess: async () =>
      new Map(
        [...members].map((user) => [
          user,
          { kind: user === "denied" ? "denied" : "allowed" },
        ]),
      ),
    sendReplayable: (ws: string) => delivered.push(ws),
    queueResumable: (held: { id: string }) => delivered.push(held.id),
    persist: vi.fn(),
  });
  await room.broadcastToServerMembers(
    "s",
    {
      op: 19,
      d: { event: "MESSAGE_CREATE", data: { channel_id: "c" } },
    },
    "excluded",
  );
  expect(delivered).toEqual([
    "phone",
    "desktop",
    "resuming",
    "channel",
    "held",
  ]);
  expect(server.has("left")).toBe(false);
  expect(server.has("anonymous")).toBe(false);
});

describe("gateway replay accounting", () => {
  function replayRoom() {
    const dispatch = vi.fn(async (_serverId: string, _message: unknown) => {});
    const room = gateway({
      restReplayMessages: new WeakSet(),
      replayBytes: new WeakMap(),
      broadcastToServerMembers: dispatch,
      flushDirtyStorage: vi.fn(),
    });
    const post = async (event: string, content: string) => {
      const response = await room.fetch(
        new Request("https://internal/broadcast", {
          method: "POST",
          body: JSON.stringify({
            server_id: "s",
            event,
            data: { channel_id: "c", content },
          }),
        }),
      );
      expect(response.status).toBe(200);
      return dispatch.mock.lastCall?.[1];
    };
    return { room, post };
  }

  it("measures detached REST entries once, keeping the count, byte cap and sequence", async () => {
    const { room, post } = replayRoom();
    const create = await post("MESSAGE_CREATE", "👋".repeat(40000));
    const typing = await post("TYPING_START", "");
    const session = { outbound_seq: 8 };
    const first = room.makeReplayEntry(session, create);
    const middle = room.makeReplayEntry(session, typing);
    const last = room.makeReplayEntry(session, create);
    expect(room.trimReplayBuffer([first, middle, last])).toEqual([
      middle,
      last,
    ]);
    const entries = Array.from({ length: 101 }, () =>
      room.makeReplayEntry(session, typing),
    );
    expect(room.trimReplayBuffer(entries)).toEqual(entries.slice(1));
    expect(entries.at(-1)?.seq).toBe(112);
    expect(Object.keys(first).sort()).toEqual(["msg", "scope", "seq"]);

    const stringify = vi.spyOn(JSON, "stringify");
    try {
      room.trimReplayBuffer([first, middle, last]);
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
  });

  it("remeasures shared voice state and restored entries whose contents may change", async () => {
    const { room, post } = replayRoom();
    const member = { stream_preview_url: "" };
    const session = { outbound_seq: 0 };
    const voice = room.makeReplayEntry(session, {
      op: 0,
      d: { event: "VOICE_CHANNEL_STATE_UPDATE", data: { members: [member] } },
    });
    const message = room.makeReplayEntry(
      session,
      await post("MESSAGE_CREATE", "x".repeat(100000)),
    );
    const restored = structuredClone(message);
    expect(room.trimReplayBuffer([voice, restored])).toEqual([voice, restored]);
    member.stream_preview_url = "x".repeat(160000);
    expect(room.trimReplayBuffer([voice, restored])).toEqual([restored]);
    expect(room.trimReplayBuffer([restored, message])).toEqual([
      restored,
      message,
    ]);
    Object.assign(restored, { msg: { data: "x".repeat(160000) } });
    expect(room.trimReplayBuffer([restored, message])).toEqual([message]);
  });
});

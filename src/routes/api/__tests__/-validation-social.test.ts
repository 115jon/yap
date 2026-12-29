import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getDB: vi.fn(),
  getEnv: vi.fn(),
  executeBroadcast: vi.fn(),
  broadcastToUser: vi.fn(),
  sendFriendRequest: vi.fn(),
  acceptFriendRequest: vi.fn(),
  blockUser: vi.fn(),
  removeRelationship: vi.fn(),
  updatePresence: vi.fn(),
  setGatewayStatus: vi.fn(),
  listNotifications: vi.fn(),
  markNotificationsRead: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  apiError: (error: string, status = 400, code?: string) =>
    Response.json({ error, code }, { status }),
  apiSuccess: (data: unknown, status = 200) => Response.json(data, { status }),
  broadcastToUser: mocks.broadcastToUser,
  getDB: mocks.getDB,
  getEnv: mocks.getEnv,
  requireAuth: mocks.requireAuth,
  setGatewayStatus: mocks.setGatewayStatus,
}));

vi.mock("@/services/service-helpers", () => ({
  executeBroadcast: mocks.executeBroadcast,
}));

vi.mock("@/services/social.service", () => ({
  acceptFriendRequest: mocks.acceptFriendRequest,
  blockUser: mocks.blockUser,
  removeRelationship: mocks.removeRelationship,
  sendFriendRequest: mocks.sendFriendRequest,
}));

vi.mock("@/services/presence.service", () => ({
  updatePresence: mocks.updatePresence,
}));

vi.mock("@/services/notification.service", () => ({
  listNotifications: mocks.listNotifications,
  markNotificationsRead: mocks.markNotificationsRead,
}));

import {
  DELETE as deleteFriend,
  POST as postFriend,
  PUT as putFriend,
} from "../friends";
import { PATCH as patchNotifications } from "../notifications";
import { POST as postPresence } from "../presence";

type SocialHandler = (args: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response>;

function jsonRequest(body: unknown): Request {
  return new Request("https://meet.test/api/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function invalidJsonRequest(): Request {
  return new Request("https://meet.test/api/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not json",
  });
}

const handlers: Record<string, SocialHandler> = {
  friendPost: (args) => postFriend(args),
  friendPut: (args) => putFriend(args),
  friendDelete: (args) => deleteFriend(args),
  presence: (args) => postPresence(args),
  notifications: (args) => patchNotifications(args),
};

describe("social request body validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ userId: "user-1" });
    mocks.getDB.mockReturnValue({});
    mocks.getEnv.mockReturnValue({});
    mocks.executeBroadcast.mockResolvedValue(undefined);
    mocks.sendFriendRequest.mockResolvedValue({
      user: {},
      type: 1,
      broadcasts: [],
    });
    mocks.acceptFriendRequest.mockResolvedValue({ type: 0, broadcasts: [] });
    mocks.blockUser.mockResolvedValue({ type: 1, broadcasts: [] });
    mocks.removeRelationship.mockResolvedValue({ broadcasts: [] });
    mocks.setGatewayStatus.mockImplementation(
      async (_userId: string, status: string) => status,
    );
    mocks.updatePresence.mockResolvedValue({
      status: "online",
      custom_status: null,
      broadcasts: [
        {
          type: "server",
          target: "server-1",
          event: "PRESENCE_UPDATE",
          data: {},
        },
      ],
    });
    mocks.markNotificationsRead.mockResolvedValue(undefined);
  });

  it("broadcasts after a successful presence write", async () => {
    const response = await postPresence({
      request: jsonRequest({ status: "idle", custom_status: "Away" }),
      params: {},
    });

    expect(response.status).toBe(200);
    expect(mocks.executeBroadcast).toHaveBeenCalled();
  });

  it("applies the status before other broadcasts, changed or not", async () => {
    const order: string[] = [];
    mocks.setGatewayStatus.mockImplementation(
      async (_userId: string, status: string) => {
        order.push(`gateway ${status}`);
        return status;
      },
    );
    mocks.executeBroadcast.mockImplementation(async () => {
      order.push("server");
    });
    const post = () =>
      postPresence({ request: jsonRequest({ status: "online" }), params: {} });

    await post();
    expect(order).toEqual(["gateway online", "server"]);

    mocks.updatePresence.mockResolvedValueOnce({
      status: "online",
      custom_status: null,
      broadcasts: [],
    });
    await post();
    expect(order).toEqual(["gateway online", "server", "gateway online"]);
  });

  it("answers with the newer status when one replaced it", async () => {
    mocks.setGatewayStatus.mockResolvedValueOnce("offline");

    const response = await postPresence({
      request: jsonRequest({ status: "online" }),
      params: {},
    });

    expect(await response.json()).toMatchObject({ status: "offline" });
    expect(mocks.executeBroadcast).not.toHaveBeenCalled();
  });

  it("answers 503 when the gateway did not take the status", async () => {
    mocks.setGatewayStatus.mockResolvedValueOnce(null);

    const response = await postPresence({
      request: jsonRequest({ status: "online" }),
      params: {},
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "STATUS_NOT_APPLIED" });
  });

  it("does not broadcast when the presence write fails", async () => {
    mocks.updatePresence.mockRejectedValueOnce(new Error("D1 unavailable"));

    await expect(
      postPresence({
        request: jsonRequest({ status: "idle" }),
        params: {},
      }),
    ).rejects.toThrow("D1 unavailable");

    expect(mocks.executeBroadcast).not.toHaveBeenCalled();
  });

  it.each([
    ["friendPost", { username: 123 }],
    ["friendPut", { target_user_id: "user-2", action: 123 }],
    ["friendDelete", { target_user_id: 123 }],
    ["presence", { status: 123 }],
    ["notifications", { ids: ["notification-1", 123] }],
  ])(
    "rejects a structurally invalid %s body with INVALID_BODY",
    async (name, body) => {
      const response = await handlers[name]({
        request: jsonRequest(body),
        params: {},
      });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: "INVALID_BODY",
      });
    },
  );

  it.each(Object.keys(handlers))(
    "rejects malformed JSON for %s with INVALID_JSON",
    async (name) => {
      const response = await handlers[name]({
        request: invalidJsonRequest(),
        params: {},
      });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: "INVALID_JSON",
      });
    },
  );

  it.each([
    ["friendPost", { username: "friend" }],
    ["friendPut", { target_user_id: "user-2", action: "accept" }],
    ["friendDelete", { target_user_id: "user-2" }],
    ["presence", { status: "online", custom_status: null }],
    ["notifications", { ids: ["notification-1"] }],
  ])("accepts a representative valid %s structure", async (name, body) => {
    const response = await handlers[name]({
      request: jsonRequest(body),
      params: {},
    });

    expect(response.status).not.toBe(400);
  });
});

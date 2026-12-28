import { expect, it, vi } from "vitest";
import { PATCH } from "../channels/$id/read-state";

const broadcast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-helpers", async (original) => ({
  ...(await original<typeof import("@/lib/api-helpers")>()),
  requireAuth: async () => ({ userId: "reader" }),
  getDB: () => ({}),
  broadcastToUser: broadcast,
}));
vi.mock("@/lib/require-channel-access", () => ({
  requireChannelAccess: async () => ({}),
}));
vi.mock("@/services/message.service", () => ({
  markChannelUnreadFromMessage: async () => ({
    channel_id: "dm",
    last_read_at: "2026-12-20T11:59:59.999Z",
  }),
}));

it("marks only the PATCH broadcast as an explicit unread", async () => {
  const response = await PATCH({
    request: new Request("https://meet.test/api/channels/dm/read-state", {
      method: "PATCH",
      body: JSON.stringify({ message_id: "m1" }),
    }),
    params: { id: "dm" },
  });
  const mark = { channel_id: "dm", last_read_at: "2026-12-20T11:59:59.999Z" };
  expect(await response.json()).toEqual(mark);
  expect(broadcast).toHaveBeenCalledExactlyOnceWith(
    "reader",
    "READ_STATE_UPDATE",
    { ...mark, mark_unread: true },
  );
});

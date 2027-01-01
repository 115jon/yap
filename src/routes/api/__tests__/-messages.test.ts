import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  accountGateRefusal: vi.fn(),
  apiError: vi.fn((message: string, status: number) =>
    Response.json({ error: message }, { status }),
  ),
  apiSuccess: vi.fn((data: unknown, status = 200) =>
    Response.json(data, { status }),
  ),
  broadcastToChannel: vi.fn(),
  broadcastToServerMembers: vi.fn(),
  broadcastToUser: vi.fn(),
  getDMRecipients: vi.fn(),
  dmContactRefusal: vi.fn(),
  waitUntil: vi.fn(),
  getBucket: vi.fn(),
  getDB: vi.fn(),
  getEnv: vi.fn(() => ({})),
  genId: vi.fn(),
  getUserChannelPermissions: vi.fn(),
  hasPermission: vi.fn(),
  requireAuth: vi.fn(),
  requireChannelAccess: vi.fn(),
  recordR2CleanupFailure: vi.fn(),
  retryR2Cleanup: vi.fn(),
  listMessages: vi.fn(),
  refreshMessageEmbeds: vi.fn(),
  recordMessagePostprocessingJob: vi.fn(),
  scheduleMessagePostprocessing: vi.fn(),
  scheduleR2Cleanup: vi.fn(),
  scheduleSearchIndex: vi.fn(),
  scheduleMessageSent: vi.fn(),
  unusableAttachments: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: mocks.waitUntil }));

vi.mock("@/services/dm-permission.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/dm-permission.service")
  >()),
  dmContactRefusal: mocks.dmContactRefusal,
}));

vi.mock("@/services/stats.service", () => ({
  scheduleMessageSent: mocks.scheduleMessageSent,
}));

vi.mock("@/lib/api-helpers", () => ({
  accountGateRefusal: mocks.accountGateRefusal,
  apiError: mocks.apiError,
  apiSuccess: mocks.apiSuccess,
  broadcastToChannel: mocks.broadcastToChannel,
  broadcastToServerMembers: mocks.broadcastToServerMembers,
  broadcastToUser: mocks.broadcastToUser,
  genId: mocks.genId,
  getBucket: mocks.getBucket,
  getDB: mocks.getDB,
  getEnv: mocks.getEnv,
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/require-channel-access", () => ({
  requireChannelAccess: mocks.requireChannelAccess,
}));

vi.mock("@/lib/require-permission", () => ({
  getUserChannelPermissions: mocks.getUserChannelPermissions,
}));

vi.mock("@/lib/permissions", () => ({
  PERMISSIONS: { MANAGE_MESSAGES: 1024, SEND_MESSAGES: 512 },
  hasPermission: mocks.hasPermission,
}));

vi.mock("@/services/r2-cleanup.service", () => ({
  recordR2CleanupFailure: mocks.recordR2CleanupFailure,
  retryR2Cleanup: mocks.retryR2Cleanup,
}));

vi.mock("@/lib/background-tasks", () => ({
  recordMessagePostprocessingJob: mocks.recordMessagePostprocessingJob,
  scheduleMessagePostprocessing: mocks.scheduleMessagePostprocessing,
  scheduleR2Cleanup: mocks.scheduleR2Cleanup,
  scheduleSearchIndex: mocks.scheduleSearchIndex,
}));

vi.mock("@/services/message.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/message.service")>();
  return {
    ...actual,
    createMessage: vi.fn(),
    deleteMessage: vi.fn(),
    editMessage: vi.fn(),
    generateMessageNotifications: vi.fn(),
    getDMRecipients: mocks.getDMRecipients,
    listMessages: mocks.listMessages,
    // The batched read is not under test here: the page comes from listMessages.
    readHistoryPage: async () => null,
    refreshMessageEmbeds: mocks.refreshMessageEmbeds,
    unusableAttachments: mocks.unusableAttachments,
  };
});

import { DELETE, GET, PATCH, POST } from "../channels/$id/messages";

/** Awaits everything the route handed to waitUntil. */
async function settleWaitUntil() {
  await Promise.all(mocks.waitUntil.mock.calls.map(([promise]) => promise));
}

const sentMessage = {
  id: "message-1",
  channel_id: "channel-1",
  author_id: "user-1",
  author: {
    id: "user-1",
    username: "author",
    display_name: null,
    avatar_url: null,
  },
  content: "hello",
  reply_to_id: null,
  is_pinned: false,
  created_at: "2026-07-22T00:00:00.000Z",
  updated_at: null,
  attachments: [],
  reactions: [],
  reply_count: 0,
  content_revision: 1,
};

function sendMessage(body: Record<string, unknown> = { content: "hello" }) {
  return POST({
    request: new Request("https://meet.test/api/channels/channel-1/messages", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    params: { id: "channel-1" },
  });
}

describe("message send round trips", () => {
  afterEach(async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockReset();
  });

  beforeEach(async () => {
    mocks.broadcastToServerMembers.mockReset();
    mocks.broadcastToChannel.mockReset();
    mocks.broadcastToUser.mockReset();
    mocks.getDMRecipients.mockReset();
    mocks.getUserChannelPermissions.mockReset();
    mocks.hasPermission.mockReset();
    mocks.hasPermission.mockReturnValue(true);
    mocks.scheduleMessagePostprocessing.mockReset();
    mocks.scheduleSearchIndex.mockReset();
    mocks.waitUntil.mockReset();
    mocks.requireAuth.mockResolvedValue({ userId: "user-1" });
    mocks.getDB.mockReturnValue({});
    mocks.genId.mockReturnValue("message-1");
    mocks.dmContactRefusal.mockResolvedValue(null);
    mocks.accountGateRefusal.mockReset();
    mocks.accountGateRefusal.mockResolvedValue(null);
    mocks.requireChannelAccess.mockReset();
    mocks.requireChannelAccess.mockResolvedValue({
      serverId: "server-1",
      permissions: 3000,
    });
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue({
      message: sentMessage,
      serverId: "server-1",
    });
  });

  it("stores the message with one guarded insert and runs no access query first", async () => {
    const { createMessage } = await import("@/services/message.service");

    const response = await sendMessage();

    expect(response.status).toBe(201);
    expect(createMessage).toHaveBeenCalledOnce();
    expect(createMessage).toHaveBeenCalledWith(
      {},
      "channel-1",
      "user-1",
      "message-1",
      expect.objectContaining({ content: "hello" }),
      { guarded: true },
    );
    // The permission and account checks are in the INSERT: nothing else read
    // them, and auth left the account gate to it.
    expect(mocks.requireAuth).toHaveBeenCalledWith(undefined, {
      deferAccountGate: true,
    });
    expect(mocks.accountGateRefusal).not.toHaveBeenCalled();
    expect(mocks.requireChannelAccess).not.toHaveBeenCalled();
    expect(mocks.hasPermission).not.toHaveBeenCalled();
    expect(mocks.dmContactRefusal).not.toHaveBeenCalled();
    expect(mocks.getUserChannelPermissions).not.toHaveBeenCalled();
  });

  it("names a refused send: a suspended account", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue(null);
    mocks.accountGateRefusal.mockResolvedValue(
      Response.json({ error: "suspended" }, { status: 403 }),
    );

    const response = await sendMessage();

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "suspended" });
    expect(mocks.accountGateRefusal).toHaveBeenCalledWith("user-1");
    expect(mocks.requireChannelAccess).not.toHaveBeenCalled();
  });

  it("names a refused send: no access to the channel", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue(null);
    mocks.requireChannelAccess.mockResolvedValue(
      Response.json(
        { error: "Channel not found or access denied" },
        { status: 403 },
      ),
    );

    const response = await sendMessage();

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Channel not found or access denied",
    });
    expect(createMessage).toHaveBeenCalledOnce();
    expect(mocks.broadcastToServerMembers).not.toHaveBeenCalled();
  });

  it("names a refused send: computed permissions lack SEND_MESSAGES", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue(null);
    mocks.hasPermission.mockReturnValue(false);

    const response = await sendMessage();

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "You do not have permission to send messages in this channel",
    });
    // Judged on the permissions the access check computed, once.
    expect(mocks.hasPermission).toHaveBeenCalledWith(3000, 512);
    expect(mocks.getUserChannelPermissions).not.toHaveBeenCalled();
    expect(mocks.broadcastToServerMembers).not.toHaveBeenCalled();
  });

  it("names a refused send: a 1:1 DM closed by a block or setting", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue(null);
    mocks.requireChannelAccess.mockResolvedValue({
      serverId: null,
      permissions: null,
    });
    mocks.dmContactRefusal.mockResolvedValue({
      kind: "not_accepting",
      recipient: { id: "user-2", name: "Sam" },
    });

    const response = await sendMessage();

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: expect.stringContaining("Sam"),
    });
    expect(mocks.broadcastToUser).not.toHaveBeenCalled();
  });

  it("sends on the JS rules' word if the guard alone refused", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ message: sentMessage, serverId: "server-1" });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await sendMessage();

    expect(response.status).toBe(201);
    expect(vi.mocked(createMessage).mock.calls[0]?.[5]).toEqual({
      guarded: true,
    });
    expect(vi.mocked(createMessage).mock.calls[1]?.[5]).toBeUndefined();
  });

  describe("a send refused because of a file", () => {
    const withFiles = { content: "hello", attachment_ids: ["good", "bad"] };
    const refusal = {
      error: "A file could not be attached. Add it again and resend.",
      code: "ATTACHMENT_UNAVAILABLE",
      attachment_ids: ["bad"],
    };

    beforeEach(() => {
      mocks.unusableAttachments.mockReset();
      mocks.broadcastToServerMembers.mockClear();
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("names the file", async () => {
      const { createMessage } = await import("@/services/message.service");
      vi.mocked(createMessage).mockResolvedValue(null);
      mocks.unusableAttachments.mockResolvedValue(["bad"]);

      const response = await sendMessage(withFiles);

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(refusal);
      expect(mocks.unusableAttachments).toHaveBeenCalledExactlyOnceWith(
        {},
        "channel-1",
        "user-1",
        ["good", "bad"],
      );
      expect(mocks.broadcastToServerMembers).not.toHaveBeenCalled();
    });

    it("does not refuse a repeat whose files are on its own first message", async () => {
      const { createMessage } = await import("@/services/message.service");
      vi.mocked(createMessage)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          message: sentMessage,
          serverId: "server-1",
          duplicate: true,
        });
      mocks.unusableAttachments.mockResolvedValue(["good", "bad"]);

      const response = await sendMessage({ ...withFiles, nonce: "n-1" });

      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ id: "message-1" });
    });

    it("keeps the 403 of a caller who may not send", async () => {
      const { createMessage } = await import("@/services/message.service");
      vi.mocked(createMessage).mockResolvedValue(null);
      mocks.hasPermission.mockReturnValue(false);
      mocks.unusableAttachments.mockResolvedValue(["bad"]);

      const response = await sendMessage(withFiles);

      expect(response.status).toBe(403);
      expect(mocks.unusableAttachments).not.toHaveBeenCalled();
    });

    it("asks about files only when there are any", async () => {
      const { createMessage } = await import("@/services/message.service");
      vi.mocked(createMessage).mockResolvedValue(null);

      expect((await sendMessage()).status).toBe(409);
      expect(mocks.unusableAttachments).not.toHaveBeenCalled();
    });
  });

  it("puts a 403 ahead of a 400 for a caller who may not send", async () => {
    const { createMessage } = await import("@/services/message.service");
    mocks.hasPermission.mockReturnValue(false);

    const response = await POST({
      request: new Request(
        "https://meet.test/api/channels/channel-1/messages",
        { method: "POST", body: JSON.stringify({ content: "   " }) },
      ),
      params: { id: "channel-1" },
    });

    expect(response.status).toBe(403);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("answers an empty message from a caller who may send with 400, before storing", async () => {
    const { createMessage } = await import("@/services/message.service");

    const response = await POST({
      request: new Request(
        "https://meet.test/api/channels/channel-1/messages",
        { method: "POST", body: JSON.stringify({ content: "   " }) },
      ),
      params: { id: "channel-1" },
    });

    expect(response.status).toBe(400);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("rejects a nonce over 100 characters with 400, before storing", async () => {
    const { createMessage } = await import("@/services/message.service");
    const post = (nonce: string) =>
      POST({
        request: new Request(
          "https://meet.test/api/channels/channel-1/messages",
          { method: "POST", body: JSON.stringify({ content: "hi", nonce }) },
        ),
        params: { id: "channel-1" },
      });

    expect((await post("n".repeat(101))).status).toBe(400);
    expect(createMessage).not.toHaveBeenCalled();
    expect((await post("n".repeat(100))).status).toBe(201);
    expect(createMessage).toHaveBeenCalledOnce();
  });

  it("answers a repeated nonce with the stored message and no second fan-out, job or count", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue({
      message: sentMessage,
      serverId: "server-1",
      duplicate: true,
    });

    mocks.scheduleMessageSent.mockReset();

    const response = await sendMessage();
    await settleWaitUntil();

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ id: "message-1" });
    expect(mocks.broadcastToServerMembers).not.toHaveBeenCalled();
    expect(mocks.broadcastToChannel).not.toHaveBeenCalled();
    expect(mocks.broadcastToUser).not.toHaveBeenCalled();
    expect(mocks.scheduleMessagePostprocessing).not.toHaveBeenCalled();
    expect(mocks.scheduleMessageSent).not.toHaveBeenCalled();
  });

  it("fans a repeated nonce out again while the stored message is under a minute old, still without a job or count", async () => {
    const { createMessage } = await import("@/services/message.service");
    const fresh = {
      ...sentMessage,
      created_at: new Date(Date.now() - 5_000).toISOString(),
    };
    vi.mocked(createMessage).mockResolvedValue({
      message: fresh,
      serverId: "server-1",
      duplicate: true,
    });
    mocks.scheduleMessageSent.mockReset();

    const response = await sendMessage();
    await settleWaitUntil();

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ id: "message-1" });
    expect(mocks.broadcastToServerMembers).toHaveBeenCalledOnce();
    expect(mocks.broadcastToServerMembers).toHaveBeenCalledWith(
      "server-1",
      "MESSAGE_CREATE",
      fresh,
    );
    expect(mocks.scheduleMessagePostprocessing).not.toHaveBeenCalled();
    expect(mocks.scheduleMessageSent).not.toHaveBeenCalled();
  });

  it("answers a repeated nonce from a sender the guard now refuses with the refusal, not the old message", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue(null);
    mocks.hasPermission.mockReturnValue(false);

    const response = await sendMessage();

    expect(response.status).toBe(403);
    expect(createMessage).toHaveBeenCalledOnce();
    expect(mocks.broadcastToServerMembers).not.toHaveBeenCalled();
  });

  it("honours a repeated nonce on the unguarded retry only after the JS checks passed", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValueOnce(null).mockResolvedValueOnce({
      message: sentMessage,
      serverId: "server-1",
      duplicate: true,
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await sendMessage();

    expect(response.status).toBe(201);
    // The refusal check ran before the unguarded call.
    expect(mocks.requireChannelAccess).toHaveBeenCalledOnce();
    expect(createMessage).toHaveBeenCalledTimes(2);
    expect(mocks.broadcastToServerMembers).not.toHaveBeenCalled();
  });

  it("answers before the gateway has taken the broadcast, then schedules postprocessing after it", async () => {
    let release: () => void = () => {};
    mocks.broadcastToServerMembers.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const response = await sendMessage();

    // The response is out while the broadcast is still in flight.
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ id: "message-1" });
    expect(mocks.broadcastToServerMembers).toHaveBeenCalledWith(
      "server-1",
      "MESSAGE_CREATE",
      sentMessage,
    );
    expect(mocks.scheduleMessagePostprocessing).not.toHaveBeenCalled();

    release();
    await settleWaitUntil();
    expect(mocks.scheduleMessagePostprocessing).toHaveBeenCalledOnce();
  });

  it("still schedules postprocessing when the broadcast fails", async () => {
    mocks.broadcastToServerMembers.mockRejectedValue(new Error("gateway down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await sendMessage();
    await settleWaitUntil();

    expect(response.status).toBe(201);
    expect(mocks.scheduleMessagePostprocessing).toHaveBeenCalledOnce();
  });

  it("fans a DM out to the recipients together, not one after another", async () => {
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue({
      message: sentMessage,
      serverId: null,
    });
    mocks.getDMRecipients.mockResolvedValue(["user-2", "user-3"]);
    const releases: Array<() => void> = [];
    mocks.broadcastToUser.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );

    const response = await sendMessage();
    expect(response.status).toBe(201);
    // Let the fan-out reach the recipients.
    await vi.waitFor(() =>
      expect(mocks.broadcastToUser).toHaveBeenCalledTimes(2),
    );
    // Both were sent while the first was still unanswered.
    expect(mocks.broadcastToUser.mock.calls.map(([id]) => id)).toEqual([
      "user-2",
      "user-3",
    ]);
    expect(mocks.broadcastToChannel).toHaveBeenCalledWith(
      "channel-1",
      "MESSAGE_CREATE",
      sentMessage,
    );
    expect(mocks.scheduleMessagePostprocessing).not.toHaveBeenCalled();

    for (const release of releases) release();
    await settleWaitUntil();
    expect(mocks.scheduleMessagePostprocessing).toHaveBeenCalledOnce();
  });
});

describe("message history GET limit", () => {
  beforeEach(() => {
    mocks.apiError.mockClear();
    mocks.apiSuccess.mockClear();
    mocks.broadcastToServerMembers.mockReset();
    mocks.broadcastToChannel.mockReset();
    mocks.getBucket.mockReset();
    mocks.getDB.mockReset();
    mocks.getEnv.mockReset();
    mocks.getEnv.mockReturnValue({});
    mocks.genId.mockReset();
    mocks.genId.mockReturnValue("message-1");
    mocks.getUserChannelPermissions.mockReset();
    mocks.hasPermission.mockReset();
    mocks.requireAuth.mockReset();
    mocks.requireChannelAccess.mockReset();
    mocks.recordR2CleanupFailure.mockReset();
    mocks.retryR2Cleanup.mockReset();
    mocks.listMessages.mockReset();
    mocks.refreshMessageEmbeds.mockReset();
    mocks.scheduleMessagePostprocessing.mockReset();
    mocks.scheduleR2Cleanup.mockReset();
    mocks.broadcastToUser.mockReset();
    mocks.getDMRecipients.mockReset();
    mocks.dmContactRefusal.mockReset();
    mocks.dmContactRefusal.mockResolvedValue(null);
    mocks.waitUntil.mockReset();
    mocks.requireAuth.mockResolvedValue({ userId: "user-1" });
    mocks.requireChannelAccess.mockResolvedValue({
      serverId: "server-1",
      permissions: 1024,
    });
    mocks.getDB.mockReturnValue({});
    mocks.getUserChannelPermissions.mockResolvedValue(1024);
    mocks.hasPermission.mockReturnValue(true);
    mocks.retryR2Cleanup.mockResolvedValue(undefined);
    mocks.listMessages.mockResolvedValue({
      messages: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
      mode: "latest",
    });
  });

  it("enqueues postprocessing after REST message creation without resolving embeds inline", async () => {
    const order: string[] = [];
    mocks.scheduleMessagePostprocessing.mockImplementation(() => {
      order.push("schedule");
    });
    mocks.broadcastToServerMembers.mockImplementation(async () => {
      order.push("broadcast");
    });
    const { createMessage } = await import("@/services/message.service");
    vi.mocked(createMessage).mockResolvedValue({
      serverId: "server-1",
      message: {
        id: "message-1",
        channel_id: "channel-1",
        author_id: "user-1",
        author: {
          id: "user-1",
          username: "author",
          display_name: null,
          avatar_url: null,
        },
        content: "https://example.test",
        reply_to_id: null,
        is_pinned: false,
        created_at: "2026-07-22T00:00:00.000Z",
        updated_at: null,
        attachments: [],
        reactions: [],
        reply_count: 0,
        content_revision: 1,
      },
    });

    const response = await POST({
      request: new Request(
        "https://meet.test/api/channels/channel-1/messages",
        {
          method: "POST",
          body: JSON.stringify({ content: "https://example.test" }),
        },
      ),
      params: { id: "channel-1" },
    });

    expect(response.status).toBe(201);
    // The broadcast and the postprocessing run after the response, in
    // that order, inside waitUntil.
    await settleWaitUntil();
    expect(
      mocks.scheduleMessagePostprocessing.mock.calls[0]?.slice(0, 2),
    ).toEqual([
      {},
      {
        messageId: "message-1",
        channelId: "channel-1",
        revision: 1,
        notify: true,
      },
    ]);
    expect(vi.mocked(createMessage)).toHaveBeenCalledOnce();
    expect(mocks.scheduleSearchIndex).toHaveBeenCalledWith(
      {},
      "message-1",
      mocks.waitUntil,
    );
    expect(order).toEqual(["broadcast", "schedule"]);
    // The sender's message count, off the critical path; no offset sent,
    // so Night owl reads UTC.
    expect(mocks.scheduleMessageSent).toHaveBeenCalledWith(
      mocks.waitUntil,
      {},
      "user-1",
      new Date("2026-07-22T00:00:00.000Z"),
      null,
    );
  });

  it("enqueues the next content revision after a REST edit", async () => {
    const order: string[] = [];
    mocks.scheduleMessagePostprocessing.mockImplementation(() => {
      order.push("schedule");
    });
    mocks.broadcastToServerMembers.mockImplementation(async () => {
      order.push("broadcast");
    });
    const { editMessage } = await import("@/services/message.service");
    vi.mocked(editMessage).mockResolvedValue({
      id: "message-1",
      channel_id: "channel-1",
      content: "edited",
      updated_at: "2026-07-22T00:01:00.000Z",
      content_revision: 2,
    });

    const response = await PATCH({
      request: new Request(
        "https://meet.test/api/channels/channel-1/messages",
        {
          method: "PATCH",
          body: JSON.stringify({ message_id: "message-1", content: "edited" }),
        },
      ),
      params: { id: "channel-1" },
    });

    expect(response.status).toBe(200);
    expect(
      mocks.scheduleMessagePostprocessing.mock.calls[0]?.slice(0, 2),
    ).toEqual([
      {},
      {
        messageId: "message-1",
        channelId: "channel-1",
        revision: 2,
        notify: false,
      },
    ]);
    expect(mocks.scheduleSearchIndex).toHaveBeenCalledWith(
      {},
      "message-1",
      mocks.waitUntil,
    );
    expect(order).toEqual(["broadcast", "schedule"]);
  });

  it.each([
    ["-10", 1],
    ["not-a-number", 50],
    ["101", 100],
  ])("passes a safe limit for %s", async (rawLimit, expectedLimit) => {
    const response = await GET({
      request: new Request(
        `https://meet.test/api/channels/channel-1/messages?limit=${rawLimit}`,
      ),
      params: { id: "channel-1" },
    });

    expect(response.status).toBe(200);
    expect(mocks.listMessages).toHaveBeenCalledWith(
      {},
      "channel-1",
      "user-1",
      expect.objectContaining({ limit: expectedLimit }),
    );
  });

  it("refreshes embed metadata without entering the message edit path", async () => {
    const embeds = [{ url: "https://cdn.test/video.mp4" }];
    mocks.refreshMessageEmbeds.mockResolvedValue([
      {
        id: "message-1",
        channel_id: "channel-1",
        content_revision: 3,
        embeds,
      },
    ]);

    const response = await PATCH({
      request: new Request(
        "https://meet.test/api/channels/channel-1/messages",
        {
          method: "PATCH",
          body: JSON.stringify({
            refresh_embeds: true,
            message_ids: ["message-1"],
          }),
        },
      ),
      params: { id: "channel-1" },
    });

    expect(response.status).toBe(200);
    expect(mocks.refreshMessageEmbeds).toHaveBeenCalledWith({}, "channel-1", [
      "message-1",
    ]);
    expect(mocks.broadcastToServerMembers).toHaveBeenCalledWith(
      "server-1",
      "MESSAGE_UPDATE",
      {
        id: "message-1",
        channel_id: "channel-1",
        content_revision: 3,
        embeds,
      },
    );
  });

  it("captures message attachment keys when R2 deletion fails", async () => {
    const fileKey = "attachments/channel-1/attachment-1/file.txt";
    const { deleteMessage } = await import("@/services/message.service");
    vi.mocked(deleteMessage).mockResolvedValue([fileKey]);
    const bucket = {
      delete: vi.fn().mockRejectedValue(new Error("R2 unavailable")),
    };
    mocks.getBucket.mockReturnValue(bucket);

    const response = await DELETE({
      request: new Request(
        "https://meet.test/api/channels/channel-1/messages",
        {
          method: "DELETE",
          body: JSON.stringify({ message_id: "message-1" }),
        },
      ),
      params: { id: "channel-1" },
    });

    expect(response.status).toBe(200);
    expect(mocks.scheduleSearchIndex).toHaveBeenCalledWith(
      {},
      "message-1",
      mocks.waitUntil,
    );
    expect(bucket.delete).toHaveBeenCalledWith(fileKey);
    expect(mocks.recordR2CleanupFailure).toHaveBeenCalledWith(
      {},
      fileKey,
      expect.any(Error),
    );
    expect(mocks.scheduleR2Cleanup).toHaveBeenCalledWith(
      {},
      fileKey,
      mocks.waitUntil,
    );
    expect(mocks.retryR2Cleanup).not.toHaveBeenCalled();
  });

  it("schedules cleanup even when recording the outbox row fails", async () => {
    const fileKey = "attachments/channel-1/attachment-2/file.txt";
    const { deleteMessage } = await import("@/services/message.service");
    vi.mocked(deleteMessage).mockResolvedValue([fileKey]);
    mocks.getBucket.mockReturnValue({
      delete: vi.fn().mockRejectedValue(new Error("R2 unavailable")),
    });
    mocks.recordR2CleanupFailure.mockRejectedValue(new Error("D1 unavailable"));

    await DELETE({
      request: new Request(
        "https://meet.test/api/channels/channel-1/messages",
        {
          method: "DELETE",
          body: JSON.stringify({ message_id: "message-1" }),
        },
      ),
      params: { id: "channel-1" },
    });

    expect(mocks.scheduleR2Cleanup).toHaveBeenCalledWith(
      {},
      fileKey,
      mocks.waitUntil,
    );
  });

  describe("request bodies", () => {
    const url = "https://meet.test/api/channels/channel-1/messages";
    const send = (
      handler: typeof PATCH | typeof DELETE,
      method: "PATCH" | "DELETE",
      body: BodyInit,
    ) =>
      handler({
        request: new Request(url, { method, body }),
        params: { id: "channel-1" },
      });

    it("rejects a non-array message_ids instead of reading its length", async () => {
      const response = await send(
        PATCH,
        "PATCH",
        JSON.stringify({ refresh_embeds: true, message_ids: "message-1" }),
      );

      expect(response.status).toBe(400);
      expect(mocks.refreshMessageEmbeds).not.toHaveBeenCalled();
    });

    it("rejects an edit body that is not an object", async () => {
      expect((await send(PATCH, "PATCH", "null")).status).toBe(400);
      expect((await send(PATCH, "PATCH", "not json")).status).toBe(400);
    });

    it("rejects wrong-typed edit fields", async () => {
      const response = await send(
        PATCH,
        "PATCH",
        JSON.stringify({ message_id: "message-1", content: 42 }),
      );

      expect(response.status).toBe(400);
    });

    it("keeps the specific error for an edit without a message id", async () => {
      const response = await send(
        PATCH,
        "PATCH",
        JSON.stringify({ content: "hello" }),
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "message_id required" });
    });

    it("rejects a delete body that is not an object or has a non-string id", async () => {
      expect((await send(DELETE, "DELETE", "null")).status).toBe(400);
      expect((await send(DELETE, "DELETE", "{")).status).toBe(400);
      expect(
        (await send(DELETE, "DELETE", JSON.stringify({ message_id: 7 })))
          .status,
      ).toBe(400);
    });
  });

  // The limit is enforced by the route, so these go through the real POST and
  // PATCH handlers; the service is stubbed to see whether it was reached.
  describe("message length limit", () => {
    const url = "https://meet.test/api/channels/channel-1/messages";
    const MAX = 4000;

    const created = {
      serverId: "server-1",
      message: {
        id: "message-1",
        channel_id: "channel-1",
        author_id: "user-1",
        content_revision: 1,
      },
    };
    const edited = {
      id: "message-1",
      channel_id: "channel-1",
      content: "",
      updated_at: "2026-07-22T00:01:00.000Z",
      content_revision: 2,
    };

    beforeEach(async () => {
      const { createMessage, editMessage } =
        await import("@/services/message.service");
      vi.mocked(createMessage).mockReset();
      vi.mocked(createMessage).mockResolvedValue(created as never);
      vi.mocked(editMessage).mockReset();
      vi.mocked(editMessage).mockResolvedValue(edited as never);
    });

    const post = (content: string) =>
      POST({
        request: new Request(url, {
          method: "POST",
          body: JSON.stringify({ content }),
        }),
        params: { id: "channel-1" },
      });

    const patch = (content: string) =>
      PATCH({
        request: new Request(url, {
          method: "PATCH",
          body: JSON.stringify({ message_id: "message-1", content }),
        }),
        params: { id: "channel-1" },
      });

    it("rejects a new message of 4001 characters before it reaches the service", async () => {
      const { createMessage } = await import("@/services/message.service");

      const response = await post("x".repeat(MAX + 1));

      expect(response.status).toBe(400);
      expect(createMessage).not.toHaveBeenCalled();
      expect(mocks.broadcastToServerMembers).not.toHaveBeenCalled();
    });

    it("accepts a new message of exactly 4000 characters", async () => {
      const { createMessage } = await import("@/services/message.service");
      const content = "x".repeat(MAX);

      const response = await post(content);

      expect(response.status).toBe(201);
      expect(createMessage).toHaveBeenCalledWith(
        {},
        "channel-1",
        "user-1",
        "message-1",
        expect.objectContaining({ content }),
        { guarded: true },
      );
    });

    it("rejects an edit to 4001 characters before it reaches the service", async () => {
      const { editMessage } = await import("@/services/message.service");

      const response = await patch("x".repeat(MAX + 1));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "Message content is too long",
      });
      expect(editMessage).not.toHaveBeenCalled();
    });

    it("accepts an edit to exactly 4000 characters", async () => {
      const { editMessage } = await import("@/services/message.service");
      const content = "x".repeat(MAX);

      const response = await patch(content);

      expect(response.status).toBe(200);
      expect(editMessage).toHaveBeenCalledWith(
        {},
        "channel-1",
        "user-1",
        "message-1",
        content,
      );
    });
  });

  describe("embed removal", () => {
    const stored = [
      {
        id: "e1",
        url: "https://news.example/a",
        type: "link",
        fields: [],
        thumbnail: { url: "https://cdn.example/a.png" },
      },
      {
        id: "e2",
        url: "https://news.example/b",
        type: "link",
        fields: [],
      },
    ];

    function fakeDb() {
      const writes: unknown[][] = [];
      const db = {
        prepare: (sql: string) => ({
          bind: (...args: unknown[]) => ({
            first: async () => {
              if (sql.includes("SELECT")) {
                return {
                  author_id: "user-1",
                  content_revision: 1,
                  embeds: JSON.stringify(stored),
                };
              }
              writes.push(args);
              return { content_revision: 2 };
            },
          }),
        }),
      };
      mocks.getDB.mockReturnValue(db);
      return writes;
    }

    function patchEmbeds(embeds: unknown[]) {
      return PATCH({
        request: new Request(
          "https://meet.test/api/channels/channel-1/messages",
          {
            method: "PATCH",
            body: JSON.stringify({ message_id: "message-1", embeds }),
          },
        ),
        params: { id: "channel-1" },
      });
    }

    it("removes every preview", async () => {
      const writes = fakeDb();
      const response = await patchEmbeds([]);
      expect(response.status).toBe(200);
      expect(writes[0]?.[0]).toBe("[]");
      expect(mocks.scheduleSearchIndex).toHaveBeenCalledWith(
        {},
        "message-1",
        mocks.waitUntil,
      );
    });

    it("keeps the stored copy of a preview the client still shows", async () => {
      const writes = fakeDb();
      // The client's copy carries a different (forged) picture.
      const response = await patchEmbeds([
        {
          ...stored[0],
          thumbnail: { url: "/\t/evil.example/a.png" },
        },
      ]);
      expect(response.status).toBe(200);
      expect(JSON.parse(writes[0]?.[0] as string)).toEqual([stored[0]]);
    });

    it("refuses an embed the message does not have", async () => {
      const writes = fakeDb();
      const response = await patchEmbeds([
        {
          id: "e9",
          url: "https://attacker.example/",
          type: "image",
          fields: [],
          thumbnail: { url: "https://tracker.example/pixel.png" },
        },
      ]);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "Embeds can only be removed",
      });
      expect(writes).toEqual([]);
    });
  });
});

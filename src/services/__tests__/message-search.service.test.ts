import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockD1 } from "@/lib/__tests__/mock-d1";
import type { MessageSearchQuery } from "@/lib/message-search";
import { searchMessages } from "../message-search.service";

const NOW = "2026-10-22T14:32:00.000Z";

function query(
  overrides: Partial<MessageSearchQuery> = {},
): MessageSearchQuery {
  return {
    text: "",
    authorIds: [],
    mentionIds: [],
    channelIds: [],
    has: [],
    before: null,
    after: null,
    pinned: null,
    sort: "newest",
    limit: 25,
    offset: 0,
    ...overrides,
  };
}

const scope = { serverId: "s-1", channelIds: ["c-1", "c-2"] };

describe("searchMessages", () => {
  let db: ReturnType<typeof createMockD1>;

  beforeEach(() => {
    db = createMockD1();
  });

  it("returns formatted results with author, attachments and embed counts", async () => {
    db.mockQuery("FROM messages m", {
      results: [
        {
          id: "m1",
          channel_id: "c-1",
          author_id: "u1",
          content: "hello world",
          created_at: NOW,
          updated_at: null,
          is_pinned: 1,
          embeds: '[{"url":"https://x"}]',
          author_username: "ada",
          author_display_name: "Ada",
          author_avatar_url: "/api/avatars/u1.webp",
          author_avatar_display: null,
          author_display_name_style: null,
          channel_name: "general",
        },
      ],
    });
    db.mockQuery(/SELECT COUNT/, { total: 30 });
    db.mockQuery("FROM attachments", {
      results: [
        {
          id: "a1",
          message_id: "m1",
          filename: "shot.png",
          content_type: "image/png",
          size_bytes: 1200,
        },
      ],
    });

    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "hello" }),
    );

    expect(result.total).toBe(30);
    expect(result.has_more).toBe(true);
    expect(result.messages[0]).toMatchObject({
      id: "m1",
      channel_name: "general",
      is_pinned: true,
      embed_count: 1,
      author: { username: "ada", display_name: "Ada" },
      attachments: [{ id: "a1", content_type: "image/png" }],
    });
  });

  it("returns nothing without touching D1 when no channel is visible", async () => {
    const result = await searchMessages(
      db as never,
      { serverId: "s-1", channelIds: [] },
      query({ text: "hello" }),
    );
    expect(result.messages).toEqual([]);
    expect(db.calls).toHaveLength(0);
  });

  it("intersects in: with the visible channels", async () => {
    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "hi", channelIds: ["c-hidden"] }),
    );
    expect(result.total).toBe(0);
    expect(db.calls).toHaveLength(0);

    await searchMessages(
      db as never,
      scope,
      query({ text: "hi", channelIds: ["c-2", "c-hidden"] }),
    );
    // The page query (with limit and offset) and the count query both see only
    // the visible channel, never the hidden one.
    const visibleOnly = ["s-1", JSON.stringify(["c-2"]), "hi"];
    db.assertCalledWith("FROM messages m", [...visibleOnly, 25, 0]);
    db.assertCalledWith("FROM messages m", visibleOnly);
  });

  it("binds every term, author, mention, pinned and date filter", async () => {
    await searchMessages(
      db as never,
      scope,
      query({
        text: 'token "design system"',
        authorIds: ["u1"],
        mentionIds: ["u2"],
        pinned: true,
        after: "2026-10-01T00:00:00.000Z",
        before: "2026-10-10T00:00:00.000Z",
      }),
    );
    const [call] = db.getCalls("ORDER BY");
    expect(call!.bindings).toEqual([
      "s-1",
      JSON.stringify(["c-1", "c-2"]),
      "token",
      "design system",
      JSON.stringify(["u1"]),
      JSON.stringify(["u2"]),
      1,
      "2026-10-01T00:00:00.000Z",
      "2026-10-10T00:00:00.000Z",
      25,
      0,
    ]);
    expect(call!.sql).toContain("m.author_id IN");
    expect(call!.sql).toContain("'@' || lower(mu.username)");
    expect(call!.sql).toContain("m.is_pinned = ?");
    expect(call!.sql).toContain("julianday(m.created_at) >= julianday(?)");
  });

  it("adds a clause per has: value", async () => {
    await searchMessages(
      db as never,
      scope,
      query({ has: ["link", "image", "embed"] }),
    );
    const [call] = db.getCalls("ORDER BY");
    expect(call!.sql).toContain("instr(m.content, 'https://')");
    expect(call!.sql).toContain("a.content_type LIKE 'image/%'");
    expect(call!.sql).toContain("m.embeds NOT IN ('', '[]')");
  });

  it("orders oldest first and by relevance when asked", async () => {
    await searchMessages(db as never, scope, query({ sort: "oldest" }));
    expect(db.getCalls("ORDER BY")[0]!.sql).toContain("m.created_at ASC");

    db.reset();
    await searchMessages(
      db as never,
      scope,
      query({ text: "token scale", sort: "relevant" }),
    );
    const call = db.getCalls("ORDER BY")[0]!;
    expect(call.sql).toContain("length(m.content) ASC");
    expect(call.bindings.slice(-4)).toEqual(["token scale", "token", 25, 0]);
  });

  it("drops the server constraint for DM scope", async () => {
    await searchMessages(
      db as never,
      { serverId: null, channelIds: ["dm-1"] },
      query({ text: "lunch" }),
    );
    const call = db.getCalls("ORDER BY")[0]!;
    expect(call.sql).not.toContain("c.server_id = ?");
    expect(call.bindings[0]).toBe(JSON.stringify(["dm-1"]));
  });
});

describe("searchMessages with a text candidate source", () => {
  let db: ReturnType<typeof createMockD1>;

  beforeEach(() => {
    db = createMockD1();
  });

  it("replaces the per-term match with the candidate ids and keeps their order", async () => {
    const textCandidates = vi.fn(async () => ["m9", "m2", "m5"]);

    await searchMessages(
      db as never,
      scope,
      query({ text: "token scale", sort: "relevant" }),
      { textCandidates },
    );

    expect(textCandidates).toHaveBeenCalledWith(["c-1", "c-2"], "token scale");
    const call = db.getCalls("ORDER BY")[0]!;
    expect(call.sql).not.toContain("instr(lower(m.content)");
    expect(call.sql).toContain("m.id IN (SELECT value FROM json_each(?))");
    expect(call.sql).toContain(
      "(SELECT key FROM json_each(?) WHERE value = m.id)",
    );
    expect(call.sql).toContain("m.created_at DESC");
    const ids = JSON.stringify(["m9", "m2", "m5"]);
    expect(call.bindings).toEqual([
      "s-1",
      JSON.stringify(["c-1", "c-2"]),
      ids,
      ids,
      25,
      0,
    ]);
    // The count sees the same candidates.
    db.assertCalledWith("SELECT COUNT", [
      "s-1",
      JSON.stringify(["c-1", "c-2"]),
      ids,
    ]);
  });

  it("keeps other sorts and filters when candidates are used", async () => {
    await searchMessages(
      db as never,
      scope,
      query({ text: "token", sort: "oldest", authorIds: ["u1"], pinned: true }),
      { textCandidates: async () => ["m1"] },
    );
    const call = db.getCalls("ORDER BY")[0]!;
    expect(call.sql).toContain("ORDER BY m.created_at ASC, m.id ASC");
    expect(call.sql).toContain("m.author_id IN");
    expect(call.sql).toContain("m.is_pinned = ?");
    expect(call.sql).not.toContain("json_each(?) WHERE value = m.id");
  });

  it("returns nothing, without reading D1, for an empty candidate list", async () => {
    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "nothing like this" }),
      { textCandidates: async () => [] },
    );
    expect(result).toMatchObject({ messages: [], total: 0, has_more: false });
    expect(db.calls).toHaveLength(0);
  });

  it("does not ask for candidates when there are no terms", async () => {
    const textCandidates = vi.fn(async () => ["m1"]);
    await searchMessages(db as never, scope, query({ text: "" }), {
      textCandidates,
    });
    expect(textCandidates).not.toHaveBeenCalled();
    expect(db.getCalls("ORDER BY")[0]!.sql).not.toContain(
      "m.id IN (SELECT value FROM json_each(?))",
    );
  });

  it("runs the original D1 match when the source has no answer", async () => {
    await searchMessages(
      db as never,
      scope,
      query({ text: "token scale", sort: "relevant" }),
      { textCandidates: async () => null },
    );
    const withNull = db.getCalls("ORDER BY")[0]!;

    db.reset();
    await searchMessages(
      db as never,
      scope,
      query({ text: "token scale", sort: "relevant" }),
    );
    const original = db.getCalls("ORDER BY")[0]!;

    expect(withNull.sql).toBe(original.sql);
    expect(withNull.bindings).toEqual(original.bindings);
    expect(original.sql).toContain("instr(lower(m.content), lower(?)) > 0");
  });

  it("falls back to D1, logging, when the source throws", async () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await searchMessages(db as never, scope, query({ text: "token" }), {
      textCandidates: async () => {
        throw new Error("pg down");
      },
    });

    expect(error).toHaveBeenCalled();
    const call = db.getCalls("ORDER BY")[0]!;
    expect(call.sql).toContain("instr(lower(m.content), lower(?)) > 0");
    expect(call.bindings).toContain("token");
    error.mockRestore();
  });
});

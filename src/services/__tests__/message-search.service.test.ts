import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockD1 } from "@/lib/__tests__/mock-d1";
import type { MessageSearchQuery } from "@/lib/message-search";
import {
  type TextSearchPage,
  type TextSearchRequest,
  searchMessages,
} from "../message-search.service";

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
          attachments_json: JSON.stringify([
            {
              id: "a1",
              filename: "shot.png",
              content_type: "image/png",
              size_bytes: 1200,
            },
            { id: "a2", filename: null, content_type: null, size_bytes: null },
          ]),
        },
        { ...hydrationRow("m2", 0), attachments_json: "[]" },
      ],
    });
    db.mockQuery(/SELECT COUNT/, { results: [{ total: 30 }] });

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
    });
    // Oldest first; a missing filename reads "file", a missing size 0.
    expect(result.messages[0]?.attachments).toEqual([
      {
        id: "a1",
        filename: "shot.png",
        content_type: "image/png",
        size_bytes: 1200,
      },
      { id: "a2", filename: "file", content_type: null, size_bytes: 0 },
    ]);
    expect(result.messages[1]?.attachments).toEqual([]);
  });

  it("reads the page, the total and the attachments in one round trip", async () => {
    await searchMessages(db as never, scope, query({ text: "hello" }));
    expect(db.batches).toEqual([2]);
    // No query outside the batch, and none for attachments of its own.
    expect(db.calls).toHaveLength(2);
    expect(db.calls.every((call) => call.method === "run")).toBe(true);
    expect(db.getCalls("FROM attachments")).toHaveLength(1);
    expect(db.getCalls("json_group_array")[0]!.sql).toContain(
      "ORDER BY created_at ASC",
    );
    expect(db.getCalls("SELECT COUNT")[0]!.sql).not.toContain("attachments");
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

function hydrationRow(id: string, revision: number | null, over = {}) {
  return {
    id,
    channel_id: "c-1",
    author_id: "u1",
    content: `message ${id}`,
    created_at: NOW,
    updated_at: null,
    is_pinned: 0,
    embeds: null,
    content_revision: revision,
    author_username: "ada",
    author_display_name: null,
    author_avatar_url: null,
    author_avatar_display: null,
    author_display_name_style: null,
    channel_name: "general",
    ...over,
  };
}

const HYDRATE = "m.id IN (SELECT value FROM json_each(?))";

describe("searchMessages with a text search source", () => {
  let db: ReturnType<typeof createMockD1>;

  beforeEach(() => {
    db = createMockD1();
  });

  const source = (page: TextSearchPage | null) =>
    vi.fn(async (_request: TextSearchRequest) => page);

  const hydration = () => db.calls.filter((call) => call.sql.includes(HYDRATE));

  it("sends the whole text query to the source and hydrates only its page", async () => {
    db.mockQuery(HYDRATE, {
      results: [hydrationRow("m2", 0), hydrationRow("m9", 4)],
    });
    const textSearch = source({
      hits: [
        { id: "m9", revision: 4 },
        { id: "m2", revision: 0 },
      ],
      total: 60,
    });

    const result = await searchMessages(
      db as never,
      scope,
      query({
        text: "token scale",
        sort: "relevant",
        authorIds: ["u1"],
        after: "2026-10-01T00:00:00.000Z",
        before: "2026-11-01T00:00:00.000Z",
        limit: 2,
        offset: 10,
      }),
      { textSearch },
    );

    expect(textSearch).toHaveBeenCalledWith({
      channelIds: ["c-1", "c-2"],
      text: "token scale",
      authorIds: ["u1"],
      after: "2026-10-01T00:00:00.000Z",
      before: "2026-11-01T00:00:00.000Z",
      sort: "relevant",
      limit: 2,
      offset: 10,
    });
    // Source order, not D1's.
    expect(result.messages.map((m) => m.id)).toEqual(["m9", "m2"]);
    expect(result.total).toBe(60);
    expect(result.limit).toBe(2);
    expect(result.offset).toBe(10);
    // 10 + 2 < 60
    expect(result.has_more).toBe(true);
    // One read of the page, scoped to the server and channels; no count, no
    // ORDER BY or LIMIT of its own, no filters the source already applied.
    const [read] = hydration();
    expect(hydration()).toHaveLength(1);
    expect(read?.sql).toContain("c.server_id = ?");
    expect(read?.sql).toContain(
      "m.channel_id IN (SELECT value FROM json_each(?))",
    );
    expect(read?.sql).not.toMatch(/ORDER BY m\./);
    expect(read?.sql).not.toContain("LIMIT");
    expect(read?.sql).not.toContain("instr(lower(m.content)");
    expect(read?.bindings).toEqual([
      "s-1",
      JSON.stringify(["c-1", "c-2"]),
      JSON.stringify(["m9", "m2"]),
    ]);
    expect(db.calls.some((call) => call.sql.includes("COUNT"))).toBe(false);
    // The hydration is the only D1 query: no batch, no attachments query.
    expect(db.calls).toHaveLength(1);
    expect(db.batches).toEqual([]);
  });

  it("drops a hit whose revision differs: an edited message is not found by its old text", async () => {
    db.mockQuery(HYDRATE, {
      results: [
        hydrationRow("m1", 2), // edited since the index matched revision 1
        hydrationRow("m2", 5), // current
        hydrationRow("m3", null), // revision null counts as 0
      ],
    });

    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "token" }),
      {
        textSearch: source({
          hits: [
            { id: "m1", revision: 1 },
            { id: "m2", revision: 5 },
            { id: "m3", revision: 0 },
          ],
          total: 3,
        }),
      },
    );

    expect(result.messages.map((m) => m.id)).toEqual(["m2", "m3"]);
    // The total is the source's; has_more counts the source's rows.
    expect(result.total).toBe(3);
    expect(result.has_more).toBe(false);
  });

  it("keeps has_more true when stale hits are dropped from the page", async () => {
    // Every hit on the page is stale, but the source holds more matches.
    db.mockQuery(HYDRATE, { results: [hydrationRow("m1", 2)] });

    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "token" }),
      {
        textSearch: source({
          hits: [
            { id: "m1", revision: 1 },
            { id: "m2", revision: 0 },
          ],
          total: 40,
        }),
      },
    );

    expect(result.messages).toEqual([]);
    expect(result.has_more).toBe(true);
  });

  it("drops a hit whose message is gone or outside the scope", async () => {
    db.mockQuery(HYDRATE, { results: [hydrationRow("m2", 0)] });
    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "token" }),
      {
        textSearch: source({
          hits: [
            { id: "gone", revision: 0 },
            { id: "m2", revision: 0 },
          ],
          total: 2,
        }),
      },
    );
    expect(result.messages.map((m) => m.id)).toEqual(["m2"]);
  });

  it("computes has_more from the offset, the source's rows and its total", async () => {
    db.mockQuery(HYDRATE, { results: [hydrationRow("m1", 0)] });
    const page = (offset: number, total: number) =>
      searchMessages(db as never, scope, query({ text: "token", offset }), {
        textSearch: source({ hits: [{ id: "m1", revision: 0 }], total }),
      });
    expect((await page(0, 1)).has_more).toBe(false);
    expect((await page(0, 2)).has_more).toBe(true);
    expect((await page(24, 26)).has_more).toBe(true);
    expect((await page(25, 26)).has_more).toBe(false);
  });

  it("returns the source's total for an empty page without reading D1", async () => {
    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "nothing like this" }),
      { textSearch: source({ hits: [], total: 0 }) },
    );
    expect(result).toMatchObject({ messages: [], total: 0, has_more: false });
    expect(db.calls).toHaveLength(0);
  });

  it("reads the attachments of the hydrated page in the same query", async () => {
    db.mockQuery(HYDRATE, {
      results: [
        hydrationRow("m1", 1, {
          attachments_json: JSON.stringify([
            {
              id: "a1",
              filename: "x.png",
              content_type: "image/png",
              size_bytes: 3,
            },
          ]),
        }),
      ],
    });
    const result = await searchMessages(
      db as never,
      scope,
      query({ text: "token" }),
      { textSearch: source({ hits: [{ id: "m1", revision: 1 }], total: 1 }) },
    );
    expect(result.messages[0]?.attachments).toEqual([
      { id: "a1", filename: "x.png", content_type: "image/png", size_bytes: 3 },
    ]);
    expect(db.calls).toHaveLength(1);
    expect(db.getCalls("json_group_array")).toHaveLength(1);
  });

  describe("queries the source cannot answer", () => {
    const cases: [string, Partial<MessageSearchQuery>][] = [
      ["a mention", { mentionIds: ["u2"] }],
      ["has:", { has: ["image"] }],
      ["has: link", { has: ["link"] }],
      ["pinned:true", { pinned: true }],
      ["pinned:false", { pinned: false }],
    ];

    it.each(cases)(
      "runs %s through the D1 instr path with no source call",
      async (_name, over) => {
        const textSearch = source({
          hits: [{ id: "m1", revision: 0 }],
          total: 1,
        });
        await searchMessages(
          db as never,
          scope,
          query({ text: "token", ...over }),
          { textSearch },
        );
        expect(textSearch).not.toHaveBeenCalled();
        const call = db.getCalls("ORDER BY")[0]!;
        expect(call.sql).toContain("instr(lower(m.content), lower(?)) > 0");
        expect(call.bindings).toContain("token");
        expect(db.calls.some((c) => c.sql.includes("COUNT"))).toBe(true);
      },
    );

    it("does not ask for a query with no text terms", async () => {
      const textSearch = source({ hits: [], total: 0 });
      await searchMessages(db as never, scope, query({ text: "" }), {
        textSearch,
      });
      expect(textSearch).not.toHaveBeenCalled();
      expect(db.getCalls("ORDER BY")[0]!.sql).not.toContain("instr(lower");
    });

    it("lets every sort through to the source", async () => {
      for (const sort of ["relevant", "newest", "oldest"] as const) {
        const textSearch = source({ hits: [], total: 0 });
        await searchMessages(
          db as never,
          scope,
          query({ text: "token", sort }),
          { textSearch },
        );
        expect(textSearch.mock.calls[0]?.[0].sort).toBe(sort);
      }
    });
  });

  it("runs the original D1 match when the source has no answer", async () => {
    await searchMessages(
      db as never,
      scope,
      query({ text: "token scale", sort: "relevant" }),
      { textSearch: source(null) },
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
      textSearch: async () => {
        throw new Error("pg down");
      },
    });

    expect(error).toHaveBeenCalled();
    const call = db.getCalls("ORDER BY")[0]!;
    expect(call.sql).toContain("instr(lower(m.content), lower(?)) > 0");
    expect(call.bindings).toContain("token");
    error.mockRestore();
  });

  it("falls back to D1 when hydrating the page fails", async () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const failing = createMockD1();
    const real = failing.prepare.bind(failing);
    let first = true;
    failing.prepare = ((sql: string) => {
      if (first && sql.includes(HYDRATE)) {
        first = false;
        throw new Error("d1 down");
      }
      return real(sql);
    }) as typeof failing.prepare;

    await searchMessages(failing as never, scope, query({ text: "token" }), {
      textSearch: source({ hits: [{ id: "m1", revision: 0 }], total: 1 }),
    });
    expect(failing.getCalls("ORDER BY")[0]!.sql).toContain(
      "instr(lower(m.content), lower(?)) > 0",
    );
    error.mockRestore();
  });
});

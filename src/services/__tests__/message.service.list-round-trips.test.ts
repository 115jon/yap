import { describe, expect, it } from "vitest";

import schema from "../../../d1_schema.sql?raw";
import { createMockD1 } from "../../lib/__tests__/mock-d1";
import { openSqliteD1 } from "../../test/sqlite-d1";
import { listMessages, readHistoryPage } from "../message.service";

// History reads the page's rows and everything that hangs off them (the
// reactions, the attachments and the reply previews) in ONE batch of five
// statements. The "around" page reads both of its sides in one batch, then
// the extras in another.

const CHANNEL_ID = "channel_456";
const USER_ID = "user_abc";
const NOW = "2026-02-28T00:00:00.000Z";

function row(id: string, replyTo: string | null = null) {
  return {
    id,
    channel_id: CHANNEL_ID,
    author_id: USER_ID,
    content: `content ${id}`,
    reply_to_id: replyTo,
    is_pinned: 0,
    created_at: NOW,
    updated_at: null,
    author_username: "alice",
    author_display_name: null,
    author_avatar_url: null,
    author_avatar_display: null,
    reply_count: 0,
  };
}

// Only the statement that reads the rows has the reply count.
const LATEST = "(SELECT COUNT(*) FROM messages r";

describe("history cursor seeks", () => {
  it.each(["before", "after"] as const)(
    "seeks by time and ID in every %s page query",
    async (direction) => {
      const { sqlite } = openSqliteD1(schema);
      const db = createMockD1();
      await listMessages(db as never, CHANNEL_ID, USER_ID, {
        [direction]: `${NOW}|m3`,
      });
      expect(db.calls).toHaveLength(5);
      for (const { sql, bindings } of db.calls) {
        const plan = sqlite
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...bindings);
        expect(plan).toContainEqual(
          expect.objectContaining({
            detail: expect.stringMatching(
              /idx_messages_history_cursor .*created_at,id/,
            ),
          }),
        );
      }
    },
  );

  it("keeps ties ordered across pages and includes the anchor exactly once", async () => {
    const { db, sqlite } = openSqliteD1(schema);
    sqlite.exec(`
      INSERT INTO users (id, username) VALUES ('u', 'alice');
      INSERT INTO channels (id, name) VALUES ('c', 'chat'), ('other', 'other');
      INSERT INTO messages (id, channel_id, author_id, content, created_at) VALUES
        ('z', 'c', 'u', 'older', '2026-02-27'),
        ('m1', 'c', 'u', 'one', '${NOW}'),
        ('m2', 'c', 'u', 'two', '${NOW}'),
        ('m3', 'c', 'u', 'three', '${NOW}'),
        ('a', 'c', 'u', 'newer', '2026-03-01'),
        ('m4', 'other', 'u', 'elsewhere', '${NOW}');
      INSERT INTO message_reactions (message_id, user_id, emoji) VALUES ('m1', 'u', '👍');
    `);
    const cursor = `${NOW}|m2`;
    const older = await listMessages(db, "c", "u", {
      before: cursor,
      limit: 1,
    });
    const newer = await listMessages(db, "c", "u", { after: cursor, limit: 1 });
    expect(older.messages.map((m) => m.id)).toEqual(["m1"]);
    expect(older.messages[0]?.reactions).toMatchObject([{ emoji: "👍" }]);
    expect(older.hasMoreBefore).toBe(true);
    expect(newer.messages.map((m) => m.id)).toEqual(["m3"]);
    expect(newer.hasMoreAfter).toBe(true);
    const around = await listMessages(db, "c", "u", { around: "m2" });
    expect(around.messages.map((m) => m.id)).toEqual([
      "z",
      "m1",
      "m2",
      "m3",
      "a",
    ]);
    await expect(
      listMessages(db, "c", "u", { around: "m4" }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("listMessages round trips", () => {
  it("reads the rows, reactions, attachments and reply previews in one batch", async () => {
    const db = createMockD1();
    db.mockQuery(LATEST, { results: [row("m1"), row("m2", "parent")] });
    db.mockQuery("FROM message_reactions", {
      results: [{ message_id: "m1", emoji: "👍", user_id: USER_ID }],
    });
    db.mockQuery("FROM attachments\n       WHERE message_id IN (SELECT id", {
      results: [
        {
          id: "att1",
          message_id: "m2",
          filename: "a.png",
          file_key: "attachments/a.png",
          content_type: "image/png",
          size_bytes: 3,
          is_nsfw: 0,
        },
      ],
    });
    db.mockQuery("WHERE m.id IN", {
      results: [
        {
          id: "parent",
          content: "the parent",
          author_id: "user_parent",
          author_username: "bob",
          author_display_name: null,
          author_avatar_url: null,
          author_avatar_display: null,
        },
      ],
    });
    db.mockQuery("GROUP BY message_id", {
      results: [{ message_id: "parent", attachment_count: 2 }],
    });

    const result = await listMessages(db as never, CHANNEL_ID, USER_ID);

    // One round trip, five statements.
    expect(db.batches).toEqual([5]);
    expect(db.calls).toHaveLength(5);

    expect(result.messages).toHaveLength(2);
    expect(result.mode).toBe("latest");
    const first = result.messages.find((message) => message.id === "m1");
    const second = result.messages.find((message) => message.id === "m2");
    expect(first?.reactions).toEqual([
      { emoji: "👍", count: 1, me: true, users: [USER_ID] },
    ]);
    expect(second?.attachments).toHaveLength(1);
    expect(second?.reply_to).toMatchObject({
      id: "parent",
      content: "the parent",
      attachment_count: 2,
    });
  });

  it("returns the page oldest first and says whether older rows exist", async () => {
    const db = createMockD1();
    // limit 2: three rows came back, newest first.
    db.mockQuery(LATEST, { results: [row("m3"), row("m2"), row("m1")] });

    const result = await listMessages(db as never, CHANNEL_ID, USER_ID, {
      limit: 2,
    });

    expect(result.messages.map((message) => message.id)).toEqual(["m2", "m3"]);
    expect(result.hasMoreBefore).toBe(true);
    expect(result.hasMoreAfter).toBe(false);
  });

  it("reads every statement through the same window of the channel", async () => {
    const db = createMockD1();

    await listMessages(db as never, CHANNEL_ID, USER_ID, { limit: 20 });

    expect(db.calls.map((call) => call.bindings)).toEqual([
      [CHANNEL_ID, 21],
      [CHANNEL_ID, 21],
      [CHANNEL_ID, 21],
      [CHANNEL_ID, 21],
      [CHANNEL_ID, 21],
    ]);
  });

  it("reads a page before a cursor, newest first, and the one after it, oldest first", async () => {
    const before = createMockD1();
    before.mockQuery(LATEST, { results: [row("m2"), row("m1")] });
    const older = await listMessages(before as never, CHANNEL_ID, USER_ID, {
      before: "2026-02-27T00:00:00.000Z|m9",
      limit: 1,
    });
    expect(before.calls[0]?.bindings).toEqual([
      CHANNEL_ID,
      "2026-02-27T00:00:00.000Z",
      "m9",
      2,
    ]);
    expect(older.mode).toBe("before");
    expect(older.messages.map((message) => message.id)).toEqual(["m2"]);
    expect(older.hasMoreBefore).toBe(true);

    const after = createMockD1();
    after.mockQuery(LATEST, { results: [row("m1"), row("m2")] });
    const newer = await listMessages(after as never, CHANNEL_ID, USER_ID, {
      after: "2026-02-27T00:00:00.000Z",
      limit: 1,
    });
    expect(after.calls[0]?.bindings).toEqual([
      CHANNEL_ID,
      "2026-02-27T00:00:00.000Z",
      2,
    ]);
    expect(newer.mode).toBe("after");
    expect(newer.messages.map((message) => message.id)).toEqual(["m1"]);
    expect(newer.hasMoreAfter).toBe(true);
    expect(newer.hasMoreBefore).toBe(false);
  });

  it("answers an empty page from the same single batch", async () => {
    const db = createMockD1();
    db.mockQuery(LATEST, { results: [] });

    const result = await listMessages(db as never, CHANNEL_ID, USER_ID);

    expect(result.messages).toEqual([]);
    expect(db.batches).toEqual([5]);
  });

  it("reads both sides of an anchor in one batch", async () => {
    const db = createMockD1();
    db.mockQuery("m.id) <= (SELECT created_at, id FROM messages", {
      results: [row("m2"), row("m1")],
    });
    db.mockQuery("m.id) > (SELECT created_at, id FROM messages", {
      results: [row("m3")],
    });

    const result = await listMessages(db as never, CHANNEL_ID, USER_ID, {
      around: "m2",
    });

    // Sides, then the page's extras: two round trips in all.
    expect(db.batches).toEqual([2, 2]);
    expect(result.mode).toBe("around");
    expect(result.messages.map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
  });

  it("answers 404 when the anchor is not in the channel", async () => {
    const db = createMockD1();

    await expect(
      listMessages(db as never, CHANNEL_ID, USER_ID, { around: "missing" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(db.batches).toEqual([2]);
  });
});

describe("readHistoryPage", () => {
  function memberDb() {
    const db = createMockD1();
    db.mockQuery("FROM channels WHERE id = ? LIMIT 1", {
      results: [{ id: CHANNEL_ID, server_id: null, channel_type: "dm" }],
    });
    db.mockQuery("FROM dm_recipients", { results: [{ present: 1 }] });
    db.mockQuery(LATEST, { results: [row("m1")] });
    return db;
  }

  it("checks access and reads the page in one batch of nine", async () => {
    const db = memberDb();

    const read = await readHistoryPage(db as never, USER_ID, CHANNEL_ID);

    expect(db.batches).toEqual([9]);
    expect(read?.access).toMatchObject({ channelId: CHANNEL_ID });
    expect(read?.page?.messages.map((message) => message.id)).toEqual(["m1"]);
  });

  it("hands back no page when the access check refuses", async () => {
    const db = createMockD1();
    db.mockQuery("FROM channels WHERE id = ? LIMIT 1", {
      results: [{ id: CHANNEL_ID, server_id: null, channel_type: "dm" }],
    });
    // Not a recipient of the DM.
    db.mockQuery("FROM dm_recipients", { results: [] });
    db.mockQuery(LATEST, { results: [row("secret")] });

    const read = await readHistoryPage(db as never, USER_ID, CHANNEL_ID);

    expect(read).toEqual({ access: null, page: null });
  });

  it("leaves an around page to the caller", async () => {
    const db = memberDb();

    const read = await readHistoryPage(db as never, USER_ID, CHANNEL_ID, {
      around: "m1",
    });

    expect(read).toBeNull();
    expect(db.batches).toEqual([]);
  });

  function failingWith(message: string) {
    const db = memberDb();
    let batches = 0;
    return {
      prepare: db.prepare.bind(db),
      batch: async () => {
        batches += 1;
        throw new Error(message);
      },
      batchesTried: () => batches,
    };
  }

  it("leaves a batch that failed on the schema to the caller", async () => {
    const failing = failingWith("D1_ERROR: no such column: is_nsfw");

    expect(
      await readHistoryPage(failing as never, USER_ID, CHANNEL_ID),
    ).toBeNull();
    expect(failing.batchesTried()).toBe(1);
  });

  it("lets any other failure of the batch through", async () => {
    const failing = failingWith("D1_ERROR: network connection lost");

    await expect(
      readHistoryPage(failing as never, USER_ID, CHANNEL_ID),
    ).rejects.toThrow("network connection lost");
  });
});

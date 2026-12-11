import { describe, expect, it } from "vitest";

import { createMockD1 } from "../../lib/__tests__/mock-d1";
import { listMessages } from "../message.service";

// History reads the page's rows, then everything that hangs off them (the
// reactions, the attachments and the reply previews) in ONE batch. The
// "around" page also reads both of its sides in one batch.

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

const LATEST = "WHERE m.channel_id = ? ORDER BY m.created_at DESC, m.id DESC";

describe("listMessages round trips", () => {
  it("reads the rows, then reactions, attachments and reply previews in one batch", async () => {
    const db = createMockD1();
    db.mockQuery(LATEST, { results: [row("m1"), row("m2", "parent")] });
    db.mockQuery("FROM message_reactions", {
      results: [{ message_id: "m1", emoji: "👍", user_id: USER_ID }],
    });
    db.mockQuery(
      "FROM attachments\n       WHERE message_id IN (?,?)\n       ORDER",
      {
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
      },
    );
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

    // One query for the rows, one batch of four for the rest.
    expect(db.batches).toEqual([4]);
    expect(db.calls).toHaveLength(5);

    expect(result.messages).toHaveLength(2);
    // The page is returned oldest first: the rows came newest first.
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

  it("batches only reactions and attachments when nothing is a reply", async () => {
    const db = createMockD1();
    db.mockQuery(LATEST, { results: [row("m1")] });

    await listMessages(db as never, CHANNEL_ID, USER_ID);

    expect(db.batches).toEqual([2]);
  });

  it("asks for each replied-to message once", async () => {
    const db = createMockD1();
    db.mockQuery(LATEST, {
      results: [row("m1", "parent"), row("m2", "parent")],
    });

    await listMessages(db as never, CHANNEL_ID, USER_ID);

    const preview = db.getCalls("WHERE m.id IN")[0];
    expect(preview?.bindings).toEqual(["parent"]);
  });

  it("makes no batch for an empty page", async () => {
    const db = createMockD1();
    db.mockQuery(LATEST, { results: [] });

    const result = await listMessages(db as never, CHANNEL_ID, USER_ID);

    expect(result.messages).toEqual([]);
    expect(db.batches).toEqual([]);
    expect(db.calls).toHaveLength(1);
  });

  it("reads both sides of an anchor in one batch", async () => {
    const db = createMockD1();
    db.mockQuery("m.id <= (SELECT id FROM anchor)", {
      results: [row("m2"), row("m1")],
    });
    db.mockQuery("m.id > (SELECT id FROM anchor)", { results: [row("m3")] });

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

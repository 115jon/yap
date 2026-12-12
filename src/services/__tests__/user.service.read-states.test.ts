import { describe, expect, it } from "vitest";

import { createMockD1 } from "@/lib/__tests__/mock-d1";
import { PERMISSIONS } from "@/lib/permissions";
import { fetchReadStates } from "../user.service";

// The read states and the newest message of each channel come in ONE batch,
// together with what says which channels the user can read: the trees of
// their servers (roles and overrides) and their DMs. The newest message is
// one seek per channel the user reads (a subquery on the channel's own index
// entry), never a pass over every message.

const USER_ID = "user-1";
const SERVER = "srv-1";
const EVERYONE = "srv-1-everyone";

const channelRow = (id: string, position: number) => ({
  id,
  server_id: SERVER,
  name: id,
  channel_type: "text",
  category_id: "cat-1",
  position,
});

const AT = "2026-01-02T00:00:00.000Z";

/**
 * A user in one server with three text channels: `open`, `locked` (hidden
 * from @everyone by a role override) and `muted-out` (hidden from the user
 * alone by a user override), and one DM. Every channel has a read state and
 * a newest message, as do a channel of a server the user is not in.
 */
function scriptedDb() {
  const db = createMockD1();
  const channels = ["open", "locked", "muted-out", "dm-1", "foreign"];
  db.mockQuery("FROM read_states", {
    results: channels.map((channel_id) => ({
      channel_id,
      last_read_at: "2026-01-01T00:00:00.000Z",
    })),
  });
  db.mockQuery("MAX(m.created_at)", {
    results: channels.map((channel_id) => ({
      channel_id,
      last_message_at: AT,
    })),
  });
  db.mockQuery("SELECT server_id FROM server_members", {
    results: [{ server_id: SERVER }],
  });
  db.mockQuery("SELECT cat.* FROM server_members", {
    results: [{ id: "cat-1", server_id: SERVER, name: "cat", rank: 0 }],
  });
  db.mockQuery("SELECT ch.* FROM server_members", {
    results: [
      channelRow("open", 0),
      channelRow("locked", 1),
      channelRow("muted-out", 2),
    ],
  });
  db.mockQuery("SELECT sm.server_id AS server_id, r.id", {
    results: [
      {
        server_id: SERVER,
        id: EVERYONE,
        permissions: PERMISSIONS.VIEW_CHANNELS,
        position: 0,
        is_default: 1,
      },
    ],
  });
  db.mockQuery("SELECT c.server_id AS server_id, co.channel_id", {
    results: [
      {
        server_id: SERVER,
        channel_id: "locked",
        target_id: EVERYONE,
        target_type: "role",
        allow: 0,
        deny: PERMISSIONS.VIEW_CHANNELS,
      },
      {
        server_id: SERVER,
        channel_id: "muted-out",
        target_id: USER_ID,
        target_type: "user",
        allow: 0,
        deny: PERMISSIONS.VIEW_CHANNELS,
      },
    ],
  });
  db.mockQuery("SELECT channel_id FROM dm_recipients", {
    results: [{ channel_id: "dm-1" }],
  });
  return db;
}

describe("fetchReadStates", () => {
  it("reads both lists, and what the user can read, in one batch", async () => {
    const db = scriptedDb();

    const result = await fetchReadStates(db as never, USER_ID);

    expect(db.batches).toEqual([8]);
    expect(result).toEqual({
      read_states: [
        { channel_id: "open", last_read_at: "2026-01-01T00:00:00.000Z" },
        { channel_id: "dm-1", last_read_at: "2026-01-01T00:00:00.000Z" },
      ],
      last_messages: [
        { channel_id: "open", last_message_at: AT },
        { channel_id: "dm-1", last_message_at: AT },
      ],
    });
  });

  it("leaves out channels hidden by a role override or a user override", async () => {
    const db = scriptedDb();

    const result = await fetchReadStates(db as never, USER_ID);

    for (const hidden of ["locked", "muted-out", "foreign"]) {
      expect(
        result.read_states.map((row) => row.channel_id),
        hidden,
      ).not.toContain(hidden);
      expect(
        result.last_messages.map((row) => row.channel_id),
        hidden,
      ).not.toContain(hidden);
    }
  });

  it("leaves out channels with no message", async () => {
    const db = scriptedDb();
    db.mockQuery("MAX(m.created_at)", {
      results: [
        { channel_id: "open", last_message_at: null },
        { channel_id: "dm-1", last_message_at: AT },
      ],
    });

    const result = await fetchReadStates(db as never, USER_ID);

    expect(result.last_messages).toEqual([
      { channel_id: "dm-1", last_message_at: AT },
    ]);
  });

  it("asks only for channels of the user's servers and DMs", async () => {
    const db = scriptedDb();

    await fetchReadStates(db as never, USER_ID);

    const [states, latest] = db.calls;
    expect(states?.bindings).toEqual([USER_ID, USER_ID, USER_ID]);
    expect(latest?.bindings).toEqual([USER_ID, USER_ID]);
    expect(latest?.sql).not.toMatch(/GROUP BY/);
    expect(latest?.sql.match(/MAX\(/g)).toHaveLength(1);
    expect(latest?.sql).toMatch(
      /SELECT MAX\(m\.created_at\) FROM messages m WHERE m\.channel_id = ch\.channel_id/,
    );
  });
});

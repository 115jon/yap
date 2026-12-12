import { describe, expect, it } from "vitest";

import { createMockD1 } from "@/lib/__tests__/mock-d1";
import { fetchReadStates } from "../user.service";

// The read states and the newest message of each channel come in ONE batch.
// The newest message is one seek per channel the user reads (a subquery on
// the channel's own index entry), never a pass over every message.

const USER_ID = "user-1";

describe("fetchReadStates", () => {
  it("reads both lists in one batch", async () => {
    const db = createMockD1();
    db.mockQuery("FROM read_states", {
      results: [{ channel_id: "c1", last_read_at: "2026-01-01T00:00:00.000Z" }],
    });
    db.mockQuery("MAX(m.created_at)", {
      results: [
        { channel_id: "c1", last_message_at: "2026-01-02T00:00:00.000Z" },
      ],
    });

    const result = await fetchReadStates(db as never, USER_ID);

    expect(db.batches).toEqual([2]);
    expect(result).toEqual({
      read_states: [
        { channel_id: "c1", last_read_at: "2026-01-01T00:00:00.000Z" },
      ],
      last_messages: [
        { channel_id: "c1", last_message_at: "2026-01-02T00:00:00.000Z" },
      ],
    });
  });

  it("leaves out channels with no message", async () => {
    const db = createMockD1();
    db.mockQuery("MAX(m.created_at)", {
      results: [
        { channel_id: "empty", last_message_at: null },
        { channel_id: "c1", last_message_at: "2026-01-02T00:00:00.000Z" },
      ],
    });

    const result = await fetchReadStates(db as never, USER_ID);

    expect(result.last_messages).toEqual([
      { channel_id: "c1", last_message_at: "2026-01-02T00:00:00.000Z" },
    ]);
  });

  it("asks only for channels of the user's servers and DMs", async () => {
    const db = createMockD1();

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

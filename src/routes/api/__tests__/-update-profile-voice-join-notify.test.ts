import { beforeEach, describe, expect, it, vi } from "vitest";

// "Voice channel joins" (users.voice_join_notify) through PATCH
// /api/update-profile: validated, written as 0/1, returned as a boolean, and
// told only to the user's own sessions (never to their servers).

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getDB: vi.fn(),
  broadcastToUser: vi.fn(),
  broadcastToUserServers: vi.fn(),
  statements: [] as Array<{ sql: string; binds: unknown[] }>,
  voiceJoinNotify: 1 as number,
}));

vi.mock("@/lib/api-helpers", () => ({
  apiError: (error: string, status = 400) =>
    Response.json({ error }, { status }),
  apiSuccess: (data: unknown) => Response.json(data),
  broadcastToUser: mocks.broadcastToUser,
  broadcastToUserServers: mocks.broadcastToUserServers,
  getDB: mocks.getDB,
  requireAuth: mocks.requireAuth,
}));

import { PATCH } from "../update-profile";

function fakeDb() {
  return {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          mocks.statements.push({ sql, binds });
          if (
            sql.startsWith("UPDATE users SET") &&
            sql.includes("voice_join_notify = ?")
          ) {
            mocks.voiceJoinNotify = binds[0] as number;
          }
          return {
            run: async () => ({ meta: { changes: 1 } }),
            first: async () =>
              sql.includes("FROM users WHERE id = ?")
                ? {
                    id: "user-1",
                    username: "player",
                    display_name: null,
                    voice_join_notify: mocks.voiceJoinNotify,
                    media_content_filter: "high",
                    theme_sync_enabled: 0,
                    updated_at: "2026-12-11T00:00:00.000Z",
                  }
                : null,
            all: async () => ({ results: [{ server_id: "server-1" }] }),
          };
        },
      };
    },
  };
}

function patch(body: unknown) {
  return PATCH({
    request: new Request("https://yap.test/api/update-profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}

describe("PATCH /api/update-profile voiceJoinNotify", () => {
  beforeEach(() => {
    mocks.statements.length = 0;
    mocks.voiceJoinNotify = 1;
    mocks.broadcastToUser.mockReset();
    mocks.broadcastToUserServers.mockReset();
    mocks.requireAuth.mockResolvedValue({ userId: "user-1" });
    mocks.getDB.mockReturnValue(fakeDb());
  });

  it("turns the notice off, returns it, and tells only the user's sessions", async () => {
    const response = await patch({ voiceJoinNotify: false });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: Record<string, unknown> };
    expect(body.user.voice_join_notify).toBe(false);

    const update = mocks.statements.find((s) =>
      s.sql.startsWith("UPDATE users SET"),
    );
    expect(update?.sql).toContain("voice_join_notify = ?");
    expect(update?.binds[0]).toBe(0);

    expect(mocks.broadcastToUser).toHaveBeenCalledWith(
      "user-1",
      "USER_PROFILE_UPDATE",
      expect.objectContaining({ user_id: "user-1", voice_join_notify: false }),
    );
    for (const call of mocks.broadcastToUserServers.mock.calls) {
      expect(call[2]).not.toHaveProperty("voice_join_notify");
    }
  });

  it("turns it back on", async () => {
    mocks.voiceJoinNotify = 0;
    const response = await patch({ voiceJoinNotify: true });
    const body = (await response.json()) as { user: Record<string, unknown> };
    expect(body.user.voice_join_notify).toBe(true);
  });

  it("rejects a value that is not a boolean", async () => {
    const response = await patch({ voiceJoinNotify: "no" });
    expect(response.status).toBe(400);
    expect(mocks.statements).toEqual([]);
  });

  it("leaves the flag alone when it is not sent", async () => {
    await patch({ bio: "hi" });
    const update = mocks.statements.find((s) =>
      s.sql.startsWith("UPDATE users SET"),
    );
    expect(update?.sql).not.toContain("voice_join_notify");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// Who hears a PATCH /api/update-profile: the user's servers when something
// they show changed, otherwise only the user's own sessions.

const mocks = vi.hoisted(() => ({
  broadcastToUser: vi.fn(),
  broadcastToUserServers: vi.fn(),
  row: {} as Record<string, unknown>,
}));

vi.mock("@/lib/api-helpers", () => ({
  apiError: (error: string, status = 400) =>
    Response.json({ error }, { status }),
  apiSuccess: (data: unknown) => Response.json(data),
  broadcastToUser: mocks.broadcastToUser,
  broadcastToUserServers: mocks.broadcastToUserServers,
  getDB: () => ({
    prepare: (sql: string) => ({
      bind: (...binds: unknown[]) => ({
        run: async () => {
          const set = sql.match(/^UPDATE users SET (.*) WHERE id = \?$/)?.[1];
          for (const [index, part] of (set?.split(", ") ?? []).entries()) {
            mocks.row[part.split(" = ")[0]] = binds[index];
          }
          return { meta: { changes: 1 } };
        },
        first: async () =>
          sql.includes("pronouns FROM users WHERE id = ?")
            ? { ...mocks.row }
            : null,
      }),
    }),
  }),
  requireAuth: async () => ({ userId: "user-1" }),
}));

import { PATCH } from "../update-profile";

const patch = (body: unknown) =>
  PATCH({
    request: new Request("https://yap.test/api/update-profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });

beforeEach(() => {
  mocks.broadcastToUser.mockClear();
  mocks.broadcastToUserServers.mockClear();
  mocks.row = {
    id: "user-1",
    username: "player",
    display_name: "Player",
    bio: "hi",
    share_activity: 1,
    voice_join_notify: 1,
    media_content_filter: "high",
    theme_sync_enabled: 0,
  };
});

describe("PATCH /api/update-profile audience", () => {
  it.each([
    { shareActivity: false },
    { voiceJoinNotify: false },
    { dmPermission: "nobody" },
    { bio: "hi", voiceJoinNotify: false },
    { bio: "hi" },
  ])("tells only the user's own sessions about %j", async (body) => {
    expect((await patch(body)).status).toBe(200);
    expect(mocks.broadcastToUserServers).not.toHaveBeenCalled();
    expect(mocks.broadcastToUser).toHaveBeenCalledWith(
      "user-1",
      "USER_PROFILE_UPDATE",
      expect.objectContaining({ username: "player", bio: "hi" }),
    );
  });

  it.each([{ bio: "new" }, { bio: "new", shareActivity: false }])(
    "tells the user's servers about %j",
    async (body) => {
      expect((await patch(body)).status).toBe(200);
      expect(mocks.broadcastToUserServers).toHaveBeenCalledExactlyOnceWith(
        "user-1",
        "USER_PROFILE_UPDATE",
        expect.objectContaining({ user_id: "user-1", bio: "new" }),
      );
    },
  );
});

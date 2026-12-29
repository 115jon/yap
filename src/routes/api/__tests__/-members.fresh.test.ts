import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiError: vi.fn((message: string, status: number) =>
    Response.json({ error: message }, { status }),
  ),
  apiSuccess: vi.fn((data: unknown) => Response.json(data)),
  getDB: vi.fn(),
  listServerMembers: vi.fn(),
  requireAuth: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  apiError: mocks.apiError,
  apiSuccess: mocks.apiSuccess,
  getDB: mocks.getDB,
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/services/server.service", () => ({
  listServerMembers: mocks.listServerMembers,
}));

import { GET } from "../servers/$id/members";

function createDb(isMember: boolean) {
  return {
    prepare: vi.fn(() => ({
      bind: vi.fn(() => ({
        first: vi.fn().mockResolvedValue(isMember ? { ok: 1 } : null),
      })),
    })),
  };
}

function request() {
  return GET({
    request: new Request("https://meet.test/api/servers/server-1/members"),
    params: { id: "server-1" },
  });
}

describe("GET /api/servers/:id/members", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ userId: "viewer-1" });
  });

  it("answers the member list as D1 holds it now, with no cached copy", async () => {
    mocks.getDB.mockReturnValue(createDb(true));
    mocks.listServerMembers.mockResolvedValue([
      {
        joined_at: "now",
        roles: [],
        user: { id: "member-1", status: "idle", custom_status: "fresh" },
      },
    ]);

    const response = await request();

    await expect(response.json()).resolves.toMatchObject({
      0: { user: { status: "idle", custom_status: "fresh" } },
    });
    // A member with no stored status reads as online.
    expect(mocks.listServerMembers).toHaveBeenCalledWith(
      expect.anything(),
      "server-1",
      "viewer-1",
      { defaultStatus: "online" },
    );
  });

  it("refuses a caller who is not a member", async () => {
    mocks.getDB.mockReturnValue(createDb(false));

    const response = await request();

    expect(response.status).toBe(403);
    expect(mocks.listServerMembers).not.toHaveBeenCalled();
  });
});

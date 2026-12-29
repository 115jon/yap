import { beforeEach, describe, expect, it } from "vitest";
import { createMockD1 } from "../../lib/__tests__/mock-d1";
import { asShownToOthers } from "../../lib/shown-status";
import { listServerMembers } from "../server.service";
import {
  acceptFriendRequest,
  blockUser,
  getOrCreateDM,
  listDMs,
  listRelationships,
  sendFriendRequest,
} from "../social.service";

// The status other people read from a stored users row.

const ME = "me";
const OTHER = "other";
const row = (id: string, status: string | null = "offline") => ({
  id,
  username: id,
  status,
  custom_status: "text",
});

let db: ReturnType<typeof createMockD1>;

/** Answers `SELECT … FROM users WHERE id = ?` with the row asked for. */
function storeUsers() {
  db.mockQuery("FROM users WHERE username", row(OTHER));
  const prepare = db.prepare.bind(db);
  (db as any).prepare = (sql: string) => {
    if (!/custom_status(, dm_permission)? FROM users WHERE id = \?/.test(sql))
      return prepare(sql);
    return { bind: (id: string) => ({ first: async () => row(id) }) };
  };
}

/** Every status in `value`, with the id beside it. */
function statuses(value: unknown): [unknown, unknown][] {
  if (!value || typeof value !== "object") return [];
  const own = value as Record<string, unknown>;
  return [
    ...("status" in own ? [[own.id, own.status] as [unknown, unknown]] : []),
    ...Object.values(own).flatMap(statuses),
  ];
}

beforeEach(() => {
  db = createMockD1();
});

describe("asShownToOthers", () => {
  it.each([
    ["offline", "online"],
    ["online", "online"],
    ["idle", "idle"],
    ["dnd", "dnd"],
    [null, null],
  ])("reads %s as %s and keeps the rest", (stored, shown) => {
    expect(asShownToOthers(row(OTHER, stored))).toEqual(row(OTHER, shown));
  });

  it("leaves a deleted account and a missing row alone", () => {
    const deleted = { username: "deleted_user_0a1b2c3d", status: "offline" };
    expect(asShownToOthers(deleted)).toEqual(deleted);
    expect(asShownToOthers(null)).toBeNull();
  });
});

describe("answers and events about another person", () => {
  it("friends list", async () => {
    db.mockQuery("FROM relationships r", {
      results: [{ ...row(OTHER), target_user_id: OTHER, type: 0 }],
    });
    expect(statuses(await listRelationships(db as any, ME))).toEqual([
      [OTHER, "online"],
    ]);
  });

  it("DM list", async () => {
    db.mockQuery("FROM dm_recipients me", {
      results: [{ id: "dm", other_user_id: OTHER, other_status: "offline" }],
    });
    expect(statuses(await listDMs(db as any, ME))).toEqual([[OTHER, "online"]]);
  });

  it.each([
    ["friend request", () => sendFriendRequest(db as any, ME, OTHER)],
    ["new DM", () => getOrCreateDM(db as any, ME, OTHER)],
    ["block", () => blockUser(db as any, ME, OTHER)],
  ])("%s", async (_name, act) => {
    storeUsers();
    const found = statuses(await act());
    expect(found.length).toBeGreaterThan(0);
    for (const [, status] of found) expect(status).toBe("online");
  });

  it("accepted friend request, both ways", async () => {
    db.mockQuery("FROM relationships WHERE user_id", { type: 2 });
    db.mockQuery("UPDATE relationships SET type = 0", { meta: { changes: 1 } });
    storeUsers();
    expect(statuses(await acceptFriendRequest(db as any, ME, OTHER))).toEqual([
      [OTHER, "online"],
      [ME, "online"],
    ]);
  });

  it("member list, with the viewer's own row as stored", async () => {
    db.mockQuery("FROM server_members sm", {
      results: [ME, OTHER].map((id) => ({ ...row(id), user_id: id })),
    });
    expect(statuses(await listServerMembers(db as any, "server", ME))).toEqual([
      [ME, "offline"],
      [OTHER, "online"],
    ]);
  });
});

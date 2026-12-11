// The reads behind /api/servers, /api/servers/:id/channels, .../members and
// /api/bootstrap come from D1 on every call: no key-value cache sits in
// front, and a channel read costs one batch (membership, roles, overrides
// and the tree together).

import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMockD1 } from "@/lib/__tests__/mock-d1";
import { PERMISSIONS } from "@/lib/permissions";
import {
  fetchServerMembers,
  fetchUserServers,
  fetchVisibleChannels,
} from "../boot-reads.service";

const SERVER_ID = "server-1";
const USER_ID = "user-1";

const kv = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };

beforeEach(() => {
  Object.values(kv).forEach((fn) => fn.mockReset());
  (env as unknown as Record<string, unknown>).CACHE = kv;
});

afterEach(() => {
  delete (env as unknown as Record<string, unknown>).CACHE;
});

function treeDb(options: { member: boolean }) {
  const db = createMockD1();
  db.mockQuery("SELECT 1 AS present", {
    results: options.member ? [{ present: 1 }] : [],
  });
  db.mockQuery("SELECT r.id, r.permissions", {
    results: options.member
      ? [
          {
            id: "role-everyone",
            permissions: PERMISSIONS.ADMINISTRATOR,
            position: 0,
            is_default: 1,
          },
        ]
      : [],
  });
  db.mockQuery("FROM categories WHERE server_id", {
    results: [{ id: "cat-1", server_id: SERVER_ID, name: "TEXT", rank: 0 }],
  });
  db.mockQuery("FROM channels WHERE server_id", {
    results: [
      {
        id: "chan-1",
        server_id: SERVER_ID,
        name: "general",
        channel_type: "text",
        category_id: "cat-1",
        position: 0,
      },
    ],
  });
  return db;
}

describe("fetchVisibleChannels", () => {
  it("reads membership, roles, overrides and the tree in one batch", async () => {
    const db = treeDb({ member: true });

    const tree = await fetchVisibleChannels(db as never, SERVER_ID, USER_ID);

    expect(db.batches).toEqual([5]);
    expect(tree.isMember).toBe(true);
    expect(tree.categories).toHaveLength(1);
    expect(tree.channels.map((channel) => channel.id)).toEqual(["chan-1"]);
  });

  it("hands a non-member an empty tree", async () => {
    const db = treeDb({ member: false });

    const tree = await fetchVisibleChannels(db as never, SERVER_ID, USER_ID);

    expect(tree).toEqual({ isMember: false, categories: [], channels: [] });
  });

  it("never touches the key-value cache", async () => {
    await fetchVisibleChannels(
      treeDb({ member: true }) as never,
      SERVER_ID,
      USER_ID,
    );

    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });
});

describe("fetchUserServers", () => {
  it("reads the server list from D1 each time", async () => {
    const db = createMockD1();
    db.mockQuery("FROM servers s", {
      results: [{ id: SERVER_ID, name: "One", created_at: "now" }],
    });

    await fetchUserServers(db as never, USER_ID);
    const servers = await fetchUserServers(db as never, USER_ID);

    expect(servers).toMatchObject([{ id: SERVER_ID }]);
    expect(db.getCalls("FROM servers s")).toHaveLength(2);
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });
});

describe("fetchServerMembers", () => {
  it("reads members from D1 each time, a member with no status reading as online", async () => {
    const db = createMockD1();
    db.mockQuery("FROM server_members sm", {
      results: [
        {
          user_id: USER_ID,
          username: "alice",
          status: null,
          roles_json: "[]",
        },
      ],
    });

    await fetchServerMembers(db as never, SERVER_ID);
    const members = await fetchServerMembers(db as never, SERVER_ID);

    expect(members[0].user.status).toBe("online");
    expect(db.getCalls("FROM server_members sm")).toHaveLength(2);
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });
});

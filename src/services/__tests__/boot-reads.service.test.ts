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
  parseServerTrees,
  serverTreesStatements,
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

    await fetchServerMembers(db as never, SERVER_ID, USER_ID);
    const members = await fetchServerMembers(db as never, SERVER_ID, USER_ID);

    expect(members[0].user.status).toBe("online");
    expect(db.getCalls("FROM server_members sm")).toHaveLength(2);
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });
});

describe("serverTreesStatements and parseServerTrees", () => {
  const VIEW = PERMISSIONS.VIEW_CHANNELS;
  const result = (results: Record<string, unknown>[]) => ({ results }) as never;

  const category = (server: string, id: string, rank: number) => ({
    id,
    server_id: server,
    name: id,
    rank,
  });
  const channel = (
    server: string,
    id: string,
    position: number,
    categoryId: string,
  ) => ({
    id,
    server_id: server,
    name: id,
    channel_type: "text",
    category_id: categoryId,
    position,
  });
  const role = (server: string, id: string, permissions: number) => ({
    server_id: server,
    id,
    permissions,
    position: 0,
    is_default: 1,
  });

  // s1: @everyone sees channels, but `staff` is hidden from it.
  // s2: an administrator, who sees everything.
  // s3: roles rows are missing, as for a member whose roles were removed.
  const results = [
    result([
      category("s1", "s1-cat", 0),
      category("s2", "s2-cat-b", 1),
      category("s2", "s2-cat-a", 0),
      category("s3", "s3-cat", 0),
    ]),
    result([
      channel("s1", "s1-general", 0, "s1-cat"),
      channel("s1", "s1-staff", 1, "s1-cat"),
      channel("s2", "s2-first", 0, "s2-cat-a"),
      channel("s2", "s2-second", 1, "s2-cat-b"),
      channel("s3", "s3-general", 0, "s3-cat"),
    ]),
    result([
      role("s1", "s1-everyone", VIEW),
      role("s2", "s2-admin", PERMISSIONS.ADMINISTRATOR),
    ]),
    result([
      {
        server_id: "s1",
        channel_id: "s1-staff",
        target_id: "s1-everyone",
        target_type: "role",
        allow: 0,
        deny: VIEW,
      },
    ]),
  ];

  it("runs four statements, whatever the number of servers, keyed by the user", () => {
    const db = createMockD1();

    const statements = serverTreesStatements(db as never, USER_ID);

    expect(statements).toHaveLength(4);
    for (const statement of statements) {
      expect(
        (statement as unknown as { _bindings: unknown[] })._bindings,
      ).toEqual([USER_ID]);
    }
  });

  it("answers each server's own tree, hiding the channels its overrides hide", async () => {
    const trees = await parseServerTrees(
      createMockD1() as never,
      USER_ID,
      results,
      ["s1", "s2", "s3"],
    );

    expect([...trees.keys()]).toEqual(["s1", "s2", "s3"]);
    expect(trees.get("s1")).toMatchObject({
      isMember: true,
      categories: [{ id: "s1-cat" }],
      channels: [{ id: "s1-general" }],
    });
    // Both categories stay in the order the rows came in; the rows of
    // other servers are not in it.
    expect(trees.get("s2")?.categories.map((c) => c.id)).toEqual([
      "s2-cat-b",
      "s2-cat-a",
    ]);
    expect(trees.get("s2")?.channels.map((c) => c.id)).toEqual([
      "s2-first",
      "s2-second",
    ]);
    // No role there: nothing is visible, as for the single-server read.
    expect(trees.get("s3")?.channels).toEqual([]);
  });

  it("answers what fetchVisibleChannels answers for the same server", async () => {
    const trees = await parseServerTrees(
      createMockD1() as never,
      USER_ID,
      results,
      ["s1"],
    );

    const db = createMockD1();
    db.mockQuery("SELECT 1 AS present", { results: [{ present: 1 }] });
    db.mockQuery("SELECT r.id, r.permissions", {
      results: [
        { id: "s1-everyone", permissions: VIEW, position: 0, is_default: 1 },
      ],
    });
    db.mockQuery("FROM channel_permission_overrides co", {
      results: [
        {
          channel_id: "s1-staff",
          target_id: "s1-everyone",
          target_type: "role",
          allow: 0,
          deny: VIEW,
        },
      ],
    });
    db.mockQuery("FROM categories WHERE server_id", {
      results: [category("s1", "s1-cat", 0)],
    });
    db.mockQuery("FROM channels WHERE server_id", {
      results: [
        channel("s1", "s1-general", 0, "s1-cat"),
        channel("s1", "s1-staff", 1, "s1-cat"),
      ],
    });

    expect(trees.get("s1")).toEqual(
      await fetchVisibleChannels(db as never, "s1", USER_ID),
    );
  });

  it("answers no tree for a server it was not asked about, and none for no servers", async () => {
    const trees = await parseServerTrees(
      createMockD1() as never,
      USER_ID,
      results,
      ["s2"],
    );
    expect([...trees.keys()]).toEqual(["s2"]);

    const none = await parseServerTrees(
      createMockD1() as never,
      USER_ID,
      results,
      [],
    );
    expect(none.size).toBe(0);
  });

  it("gives a listed server with no rows an empty tree", async () => {
    const trees = await parseServerTrees(
      createMockD1() as never,
      USER_ID,
      [],
      ["s9"],
    );

    expect(trees.get("s9")).toEqual({
      isMember: true,
      categories: [],
      channels: [],
    });
  });
});

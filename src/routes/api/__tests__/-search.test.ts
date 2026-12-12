import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getDB: vi.fn(),
  getEnv: vi.fn(),
  pgTextSearch: vi.fn(),
  getVisibleChannels: vi.fn(),
  requireChannelAccess: vi.fn(),
  searchMessages: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));

vi.mock("@/lib/api-helpers", () => ({
  apiError: (message: string, status: number) =>
    Response.json({ error: message }, { status }),
  apiSuccess: (data: unknown, status = 200) => Response.json(data, { status }),
  getDB: mocks.getDB,
  getReplicaReadDB: mocks.getDB,
  getEnv: mocks.getEnv,
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/require-permission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/require-permission")>()),
  getVisibleChannels: mocks.getVisibleChannels,
}));

vi.mock("@/services/message-search-pg", () => ({
  pgTextSearch: mocks.pgTextSearch,
}));

vi.mock("@/lib/require-channel-access", () => ({
  requireChannelAccess: mocks.requireChannelAccess,
}));

vi.mock("@/services/message-search.service", () => ({
  searchMessages: mocks.searchMessages,
}));

import { GET as serverSearch } from "../servers/$id/search";
import { GET as channelSearch } from "../channels/$id/search";

/**
 * A D1 whose statements are only answered through `batch`: the route must not
 * read D1 any other way. `batches` lists the SQL of each batch (one round trip).
 */
function fakeDb(member: boolean, channelIds: string[], generation?: string) {
  const batches: string[][] = [];
  let singleReads = 0;
  const answer = (sql: string) => {
    if (sql.includes("FROM search_index_state")) {
      return { results: generation ? [{ value: generation }] : [] };
    }
    if (sql.includes("FROM channels WHERE server_id")) {
      return { results: channelIds.map((id) => ({ id })) };
    }
    if (sql.includes("SELECT 1 AS present")) {
      return { results: member ? [{ present: 1 }] : [] };
    }
    return { results: [] };
  };
  const statement = (sql: string) => {
    const stmt = {
      sql,
      bind: () => stmt,
      first: async () => {
        singleReads++;
        return null;
      },
      all: async () => {
        singleReads++;
        return { results: [] };
      },
    };
    return stmt;
  };
  return {
    batches,
    singleReads: () => singleReads,
    prepare: statement,
    batch: async (statements: Array<{ sql: string }>) => {
      batches.push(statements.map((entry) => entry.sql));
      return statements.map((entry) => answer(entry.sql));
    },
  };
}

const pgEnv = { PG: {}, POSTGRES_ENABLED: "true", POSTGRES_DEV: "1" };

const empty = { messages: [], total: 0, limit: 25, offset: 0, has_more: false };

describe("GET /api/servers/:id/search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ userId: "u-me" });
    mocks.searchMessages.mockResolvedValue(empty);
    mocks.getEnv.mockReturnValue({});
    mocks.pgTextSearch.mockImplementation(() => async () => null);
  });

  it("rejects non-members", async () => {
    const db = fakeDb(false, []);
    mocks.getDB.mockReturnValue(db);
    const res = await serverSearch({
      request: new Request("http://x/api/servers/s-1/search?q=hello"),
      params: { id: "s-1" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Not a member" });
    expect(db.batches).toHaveLength(1);
    expect(mocks.searchMessages).not.toHaveBeenCalled();
  });

  it("rejects non-members before validating the filters", async () => {
    mocks.getDB.mockReturnValue(fakeDb(false, []));
    const res = await serverSearch({
      request: new Request("http://x/api/servers/s-1/search?q=hi&has=gif"),
      params: { id: "s-1" },
    });
    expect(res.status).toBe(403);
  });

  it("rejects invalid filters", async () => {
    mocks.getDB.mockReturnValue(fakeDb(true, ["c-1"]));
    const res = await serverSearch({
      request: new Request("http://x/api/servers/s-1/search?q=hi&has=gif"),
      params: { id: "s-1" },
    });
    expect(res.status).toBe(400);
    expect(mocks.searchMessages).not.toHaveBeenCalled();
  });

  it("searches only the channels the caller can view", async () => {
    const db = fakeDb(true, ["c-1", "c-secret"]);
    mocks.getDB.mockReturnValue(db);
    mocks.getVisibleChannels.mockResolvedValue([{ id: "c-1" }]);
    const res = await serverSearch({
      request: new Request(
        "http://x/api/servers/s-1/search?from=u-ada&has=image&sort=oldest",
      ),
      params: { id: "s-1" },
    });
    expect(res.status).toBe(200);
    expect(mocks.getVisibleChannels).toHaveBeenCalledWith(
      "s-1",
      "u-me",
      [{ id: "c-1" }, { id: "c-secret" }],
      { isMember: true, roles: [], overrides: [] },
      db,
    );
    const [, scope, query] = mocks.searchMessages.mock.calls[0]!;
    expect(scope).toEqual({ serverId: "s-1", channelIds: ["c-1"] });
    expect(query).toMatchObject({
      authorIds: ["u-ada"],
      has: ["image"],
      sort: "oldest",
    });
  });

  it("makes one D1 batch before searching, with no generation read when Postgres is off", async () => {
    const db = fakeDb(true, ["c-1"], "9");
    mocks.getDB.mockReturnValue(db);
    mocks.getVisibleChannels.mockResolvedValue([{ id: "c-1" }]);
    await serverSearch({
      request: new Request("http://x/api/servers/s-1/search?q=hello"),
      params: { id: "s-1" },
    });
    expect(db.batches).toHaveLength(1);
    // Membership, roles, overrides, channels: nothing else.
    expect(db.batches[0]).toHaveLength(4);
    expect(
      db.batches[0]!.some((sql) => sql.includes("search_index_state")),
    ).toBe(false);
    expect(db.singleReads()).toBe(0);
    expect(mocks.pgTextSearch).toHaveBeenCalledWith(
      {},
      db,
      expect.anything(),
      undefined,
    );
  });

  it("reads the generation in the same batch and hands it to the Postgres search", async () => {
    mocks.getEnv.mockReturnValue(pgEnv);
    const db = fakeDb(true, ["c-1"], "9");
    mocks.getDB.mockReturnValue(db);
    mocks.getVisibleChannels.mockResolvedValue([{ id: "c-1" }]);
    await serverSearch({
      request: new Request("http://x/api/servers/s-1/search?q=hello"),
      params: { id: "s-1" },
    });
    expect(db.batches).toHaveLength(1);
    expect(db.batches[0]).toHaveLength(5);
    expect(db.batches[0]![4]).toContain("search_index_state");
    expect(db.singleReads()).toBe(0);
    expect(mocks.pgTextSearch).toHaveBeenCalledWith(
      pgEnv,
      db,
      expect.anything(),
      "9",
    );
  });

  it("leaves the generation to the search when D1 has no generation row", async () => {
    mocks.getEnv.mockReturnValue(pgEnv);
    mocks.getDB.mockReturnValue(fakeDb(true, ["c-1"]));
    mocks.getVisibleChannels.mockResolvedValue([{ id: "c-1" }]);
    const res = await serverSearch({
      request: new Request("http://x/api/servers/s-1/search?q=hello"),
      params: { id: "s-1" },
    });
    expect(res.status).toBe(200);
    expect(mocks.pgTextSearch.mock.calls[0]![3]).toBeUndefined();
  });
});

describe("GET /api/channels/:id/search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ userId: "u-me" });
    mocks.getDB.mockReturnValue({});
    mocks.searchMessages.mockResolvedValue(empty);
  });

  it("returns the access error when the caller cannot read the channel", async () => {
    mocks.requireChannelAccess.mockResolvedValue(
      Response.json({ error: "nope" }, { status: 403 }),
    );
    const res = await channelSearch({
      request: new Request("http://x/api/channels/dm-1/search?q=lunch"),
      params: { id: "dm-1" },
    });
    expect(res.status).toBe(403);
  });

  it("scopes a DM search to that channel and ignores in:", async () => {
    mocks.requireChannelAccess.mockResolvedValue({ serverId: null });
    const res = await channelSearch({
      request: new Request(
        "http://x/api/channels/dm-1/search?q=lunch&in=other",
      ),
      params: { id: "dm-1" },
    });
    expect(res.status).toBe(200);
    const [, scope, query, options] = mocks.searchMessages.mock.calls[0]!;
    expect(options.textSearch).toBeTypeOf("function");
    expect(scope).toEqual({ serverId: null, channelIds: ["dm-1"] });
    expect(query.channelIds).toEqual([]);
    expect(query.text).toBe("lunch");
  });
});

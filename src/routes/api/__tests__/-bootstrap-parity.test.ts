// /api/bootstrap against the routes it replaces, on one real SQLite database
// built from the full schema: the same server list, the same channel trees
// (hidden channels filtered the same way), and the same answers to a caller
// who is signed out, suspended or waiting for account deletion. The profile
// part is `readMe`, which `/api/users/me` itself answers with.

import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";

// node:sqlite ships in Node 22+, but the pinned @types/node (20) does not
// describe it, so it is loaded untyped and given the slice used here.
type SqliteStatement = {
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  run: (...args: unknown[]) => unknown;
};
type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
}));

vi.mock("cloudflare:workers", () => ({
  env: mocks.env,
  waitUntil: (work: Promise<unknown>) => {
    void work.catch(() => undefined);
  },
}));
vi.mock("@/routes/api/users/me", () => ({
  readMe: async () => ({ id: "viewer", username: "viewer" }),
}));
// The route-side session check: `Bearer <user id>` signs that user in.
vi.mock("@/lib/kova-auth-server", () => ({
  requestCredentials: (request?: Request) => ({
    authorization: request?.headers.get("authorization") ?? null,
    cookie: null,
  }),
  checkCredentials: async (credentials: { authorization: string | null }) => {
    const id = credentials.authorization?.replace("Bearer ", "");
    return id &&
      ["owner", "viewer", "suspended", "leaving", "stranger"].includes(id)
      ? { status: "signed-in", user: { id }, session: { id: `session-${id}` } }
      : { status: "signed-out" };
  },
}));

import { invalidatePendingDeletionCache } from "@/lib/account-deletion";
import { invalidateSuspensionCache } from "@/lib/suspension";
import { PERMISSIONS } from "@/lib/permissions";
import { GET as listServers } from "../servers";
import { GET as listChannels } from "../servers/$id/channels";
import { bootstrapRoutes } from "@/server/routes/bootstrap";
import { memoryAuth, testServices } from "@/server/testing";
import { createServer } from "@/services/server.service";
import schema from "../../../../d1_schema.sql?raw";

function d1(sqlite: SqliteDatabase) {
  type Statement = {
    sql: string;
    args: unknown[];
    bind: (...next: unknown[]) => Statement;
    first: () => Promise<unknown>;
    all: () => Promise<{ results: unknown[] }>;
    run: () => Promise<unknown>;
  };
  const statement = (sql: string, args: unknown[] = []): Statement => ({
    sql,
    args,
    bind: (...next) => statement(sql, next),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => sqlite.prepare(sql).run(...args),
  });
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (batch: Statement[]) =>
      batch.map((item) => {
        const read = /^\s*(SELECT|WITH)/i.test(item.sql);
        const prepared = sqlite.prepare(item.sql);
        return read
          ? { results: prepared.all(...item.args) }
          : { results: [], meta: prepared.run(...item.args) };
      }),
  };
}

const USERS = ["owner", "viewer", "suspended", "leaving", "stranger"] as const;
const SESSIONS = Object.fromEntries(
  USERS.map((id) => [`Bearer ${id}`, id]),
) as Record<string, string>;

interface Seeded {
  /** viewer is a member of both; `hidden` is not visible to them in `shared`. */
  shared: string;
  own: string;
  hidden: string;
  /** a server the viewer is not in */
  foreign: string;
}

let sqlite: SqliteDatabase;
let seeded: Seeded;

async function seed(): Promise<Seeded> {
  for (const id of USERS) {
    sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, '2026-01-01')",
      )
      .run(id, id, id);
  }
  const db = d1(sqlite) as never;
  const shared = (await createServer(db, "owner", { name: "Shared" })).server;
  const own = (await createServer(db, "viewer", { name: "Own" })).server;
  const foreign = (await createServer(db, "stranger", { name: "Foreign" }))
    .server;

  // The viewer joins `shared` as a plain member (@everyone only), and one
  // text channel of it is hidden from @everyone.
  const everyone = sqlite
    .prepare("SELECT id FROM roles WHERE server_id = ? AND is_default = 1")
    .get(shared.id) as { id: string };
  sqlite
    .prepare(
      "INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?, 'viewer', '2026-01-02')",
    )
    .run(shared.id);
  sqlite
    .prepare(
      "INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, 'viewer', ?)",
    )
    .run(shared.id, everyone.id);
  const category = sqlite
    .prepare("SELECT id FROM categories WHERE server_id = ? AND rank = 0")
    .get(shared.id) as { id: string };
  sqlite
    .prepare(
      "INSERT INTO channels (id, server_id, name, channel_type, category_id, position, created_at) VALUES ('hidden-channel', ?, 'staff', 'text', ?, 1, '2026-01-01')",
    )
    .run(shared.id, category.id);
  sqlite
    .prepare(
      "INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny) VALUES ('override-1', 'hidden-channel', ?, 'role', 0, ?)",
    )
    .run(everyone.id, PERMISSIONS.VIEW_CHANNELS);

  sqlite
    .prepare(
      "UPDATE users SET suspended_at = '2026-01-03' WHERE id = 'suspended'",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO account_deletions (user_id, requested_at, delete_after, reserved_username, snapshot) VALUES ('leaving', '2026-01-01', '2099-01-01T00:00:00.000Z', 'leaving', '{}')",
    )
    .run();

  return {
    shared: shared.id,
    own: own.id,
    hidden: "hidden-channel",
    foreign: foreign.id,
  };
}

function bearer(user: string) {
  return { headers: { authorization: `Bearer ${user}` } };
}

function bootstrap(user: string) {
  const routes = bootstrapRoutes(
    testServices({ auth: memoryAuth(SESSIONS), db: d1(sqlite) as never }),
  );
  return routes.GET({
    request: new Request("https://meet.test/api/bootstrap", bearer(user)),
  });
}

function oldServers(user: string) {
  return listServers({
    request: new Request("https://meet.test/api/servers", bearer(user)),
  });
}

function oldChannels(user: string, serverId: string) {
  return listChannels({
    request: new Request(
      `https://meet.test/api/servers/${serverId}/channels`,
      bearer(user),
    ),
    params: { id: serverId },
  });
}

interface Tree {
  categories: unknown[];
  channels: Array<{ id: string }>;
}

describe("/api/bootstrap against the routes it replaces", () => {
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    sqlite.exec(schema);
    mocks.env.DB = d1(sqlite);
    delete mocks.env.CACHE;
    invalidateSuspensionCache();
    invalidatePendingDeletionCache();
    seeded = await seed();
  });

  it("lists the same servers as GET /api/servers", async () => {
    const [boot, old] = await Promise.all([
      bootstrap("viewer"),
      oldServers("viewer"),
    ]);
    const body = (await boot.json()) as { servers: Array<{ id: string }> };
    const expected = (await old.json()) as Array<{ id: string }>;

    expect(boot.status).toBe(200);
    expect(body.servers).toEqual(expected);
    const ids = body.servers.map((server) => server.id).sort();
    expect(ids).toEqual([seeded.shared, seeded.own].sort());
    expect(ids).not.toContain(seeded.foreign);
  });

  it("answers each server's tree as GET /api/servers/:id/channels does, hidden channels filtered the same", async () => {
    const boot = await bootstrap("viewer");
    const body = (await boot.json()) as {
      channelsByServer: Record<string, Tree>;
    };

    for (const serverId of [seeded.shared, seeded.own]) {
      const old = await oldChannels("viewer", serverId);
      expect(old.status).toBe(200);
      expect(body.channelsByServer[serverId]).toEqual(await old.json());
    }
    const shared = body.channelsByServer[seeded.shared];
    expect(shared.channels.map((channel) => channel.id)).not.toContain(
      seeded.hidden,
    );
    // The owner sees the channel the plain member does not.
    const ownerTree = (await (
      await oldChannels("owner", seeded.shared)
    ).json()) as Tree;
    expect(ownerTree.channels.map((channel) => channel.id)).toContain(
      seeded.hidden,
    );
  });

  it("gives a server the caller is not in to nobody: not listed, no tree, 403 on the route", async () => {
    const boot = await bootstrap("viewer");
    const body = (await boot.json()) as {
      channelsByServer: Record<string, Tree>;
    };

    expect(body.channelsByServer[seeded.foreign]).toBeUndefined();
    expect((await oldChannels("viewer", seeded.foreign)).status).toBe(403);
  });

  it("refuses a signed-out caller as the routes do", async () => {
    const boot = await bootstrap("nobody");
    const old = await oldServers("nobody");

    expect(boot.status).toBe(401);
    expect(old.status).toBe(401);
  });

  it("refuses a suspended account with the routes' answer", async () => {
    const boot = await bootstrap("suspended");
    const old = await oldServers("suspended");

    expect(old.status).toBe(403);
    expect(boot.status).toBe(old.status);
    expect(await boot.json()).toEqual(await old.json());
  });

  it("refuses an account waiting for deletion with the routes' answer", async () => {
    const boot = await bootstrap("leaving");
    const old = await oldServers("leaving");

    expect(old.status).toBe(403);
    expect(boot.status).toBe(old.status);
    const oldBody = (await old.json()) as { code?: string };
    expect(oldBody.code).toBe("ACCOUNT_PENDING_DELETION");
    expect(await boot.json()).toEqual(oldBody);
  });
});

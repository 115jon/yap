// /api/bootstrap's two-round-trip read against the one-service-at-a-time read
// it falls back to, on one real SQLite database built from the full schema:
// three servers (one the viewer is not in), channels hidden by role and user
// overrides, DMs, friends, a block, unread notifications in channels the
// viewer can and cannot read, read states and notification settings. Both
// reads must answer the same, everything but the clock-stamped server_time
// (which the route adds after either of them, so it is not in their answer).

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
// Every seeded user has an avatar, so the profile read never asks Kova.
vi.mock("@/lib/kova-auth-server", () => ({
  getCurrentUser: async () => null,
}));

import { PERMISSIONS } from "@/lib/permissions";
import { visibleChannelIds } from "@/lib/channel-access";
import { loadApart, loadInTwoTrips } from "@/server/routes/bootstrap";
import {
  parseServerTrees,
  readableChannelIds,
  serverTreesStatements,
} from "@/services/boot-reads.service";
import { dmChannelIdsStatement } from "@/services/social.service";
import { createServer } from "@/services/server.service";
import schema from "../../../../d1_schema.sql?raw";

function d1(sqlite: SqliteDatabase, batches: number[] = []) {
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
    batch: async (batch: Statement[]) => {
      batches.push(batch.length);
      return batch.map((item) => {
        const read = /^\s*(SELECT|WITH)/i.test(item.sql);
        const prepared = sqlite.prepare(item.sql);
        return read
          ? { results: prepared.all(...item.args) }
          : { results: [], meta: prepared.run(...item.args) };
      });
    },
  };
}

const USERS = [
  "owner",
  "viewer",
  "friend",
  "pal",
  "blocked",
  "stranger",
  "loner",
] as const;

interface Seeded {
  a: string;
  b: string;
  c: string;
  /** channel ids by name */
  channel: Record<string, string>;
}

let sqlite: SqliteDatabase;
let seeded: Seeded;

function run(sql: string, ...args: unknown[]) {
  sqlite.prepare(sql).run(...args);
}

function join(serverId: string, userId: string, roleId: string) {
  run(
    "INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?, ?, '2026-01-02')",
    serverId,
    userId,
  );
  run(
    "INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)",
    serverId,
    userId,
    roleId,
  );
}

function everyoneOf(serverId: string): string {
  return (
    sqlite
      .prepare("SELECT id FROM roles WHERE server_id = ? AND is_default = 1")
      .get(serverId) as { id: string }
  ).id;
}

function categoryOf(serverId: string): string {
  return (
    sqlite
      .prepare("SELECT id FROM categories WHERE server_id = ? AND rank = 0")
      .get(serverId) as { id: string }
  ).id;
}

function channel(
  id: string,
  serverId: string | null,
  name: string,
  type: string,
  position: number,
) {
  run(
    "INSERT INTO channels (id, server_id, name, channel_type, category_id, position, created_at) VALUES (?, ?, ?, ?, ?, ?, '2026-01-01')",
    id,
    serverId,
    name,
    type,
    serverId === null ? null : categoryOf(serverId),
    position,
  );
}

function override(
  id: string,
  channelId: string,
  targetId: string,
  targetType: "role" | "user",
  allow: number,
  deny: number,
) {
  run(
    "INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    channelId,
    targetId,
    targetType,
    allow,
    deny,
  );
}

function message(
  id: string,
  channelId: string,
  authorId: string,
  at: string,
  replyTo: string | null = null,
) {
  run(
    "INSERT INTO messages (id, channel_id, author_id, content, reply_to_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    channelId,
    authorId,
    `text of ${id}`,
    replyTo,
    at,
  );
}

function notify(
  id: string,
  channelId: string | null,
  serverId: string | null,
  from: string,
  at: string,
  isRead = 0,
) {
  run(
    "INSERT INTO notifications (id, user_id, type, channel_id, server_id, from_user_id, content, is_read, created_at) VALUES (?, 'viewer', 'mention', ?, ?, ?, ?, ?, ?)",
    id,
    channelId,
    serverId,
    from,
    `note ${id}`,
    isRead,
    at,
  );
}

async function seed(): Promise<Seeded> {
  for (const id of USERS) {
    run(
      "INSERT INTO users (id, username, display_name, avatar_url, created_at) VALUES (?, ?, ?, 'https://img.test/a.png', '2026-01-01')",
      id,
      id,
      id.toUpperCase(),
    );
  }
  const db = d1(sqlite) as never;
  const a = (await createServer(db, "owner", { name: "Alpha" })).server.id;
  const b = (await createServer(db, "owner", { name: "Bravo" })).server.id;
  const c = (await createServer(db, "stranger", { name: "Charlie" })).server.id;

  join(a, "viewer", everyoneOf(a));
  join(b, "viewer", everyoneOf(b));
  join(a, "friend", everyoneOf(a));

  const general = (id: string) =>
    (
      sqlite
        .prepare(
          "SELECT id FROM channels WHERE server_id = ? AND name = 'general'",
        )
        .get(id) as { id: string }
    ).id;
  const voiceOf = (id: string) =>
    (
      sqlite
        .prepare(
          "SELECT id FROM channels WHERE server_id = ? AND channel_type = 'voice'",
        )
        .get(id) as { id: string }
    ).id;

  // Alpha: `staff` is hidden from @everyone; `vip` is too, but the viewer is
  // let back in by a user override.
  channel("a-staff", a, "staff", "text", 2);
  channel("a-vip", a, "vip", "text", 3);
  override(
    "o1",
    "a-staff",
    everyoneOf(a),
    "role",
    0,
    PERMISSIONS.VIEW_CHANNELS,
  );
  override("o2", "a-vip", everyoneOf(a), "role", 0, PERMISSIONS.VIEW_CHANNELS);
  override("o3", "a-vip", "viewer", "user", PERMISSIONS.VIEW_CHANNELS, 0);
  // `locked` is open to @everyone, but hidden from the viewer by a user
  // override.
  channel("a-locked", a, "locked", "text", 4);
  override("o7", "a-locked", "viewer", "user", 0, PERMISSIONS.VIEW_CHANNELS);

  // Bravo: the viewer holds "Mod". `mods` is hidden from @everyone and shown
  // to Mod; `secret` is visible to @everyone and hidden from Mod.
  run(
    "INSERT INTO roles (id, server_id, name, permissions, position, is_default) VALUES ('b-mod', ?, 'Mod', 0, 2, 0)",
    b,
  );
  run(
    "INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, 'viewer', 'b-mod')",
    b,
  );
  channel("b-mods", b, "mods", "text", 2);
  channel("b-secret", b, "secret", "text", 3);
  override("o4", "b-mods", everyoneOf(b), "role", 0, PERMISSIONS.VIEW_CHANNELS);
  override("o5", "b-mods", "b-mod", "role", PERMISSIONS.VIEW_CHANNELS, 0);
  override("o6", "b-secret", "b-mod", "role", 0, PERMISSIONS.VIEW_CHANNELS);

  // DMs: two with the viewer, one without.
  channel("dm-friend", null, "dm", "dm", 0);
  channel("dm-pal", null, "dm", "dm", 0);
  channel("dm-others", null, "dm", "dm", 0);
  for (const [channelId, user] of [
    ["dm-friend", "viewer"],
    ["dm-friend", "friend"],
    ["dm-pal", "pal"],
    ["dm-pal", "viewer"],
    ["dm-others", "friend"],
    ["dm-others", "pal"],
  ] as const) {
    run(
      "INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?)",
      channelId,
      user,
    );
  }

  // Friends: one friend, one pending request, one block.
  for (const [target, type] of [
    ["friend", 0],
    ["pal", 2],
    ["blocked", 1],
  ] as const) {
    run(
      "INSERT INTO relationships (user_id, target_user_id, type) VALUES ('viewer', ?, ?)",
      target,
      type,
    );
  }

  const aGeneral = general(a);
  const bGeneral = general(b);
  const cGeneral = general(c);
  const aVoice = voiceOf(a);

  message("m1", aGeneral, "owner", "2026-02-01T10:00:00.000Z");
  message("m2", aGeneral, "friend", "2026-02-01T10:05:00.000Z", "m1");
  message("m3", aGeneral, "viewer", "2026-02-01T10:10:00.000Z");
  message("m4", "a-staff", "owner", "2026-02-02T10:00:00.000Z");
  message("m5", "a-vip", "owner", "2026-02-02T11:00:00.000Z");
  message("m6", bGeneral, "owner", "2026-02-03T10:00:00.000Z");
  message("m7", "b-mods", "owner", "2026-02-03T11:00:00.000Z");
  message("m8", "dm-friend", "friend", "2026-02-04T10:00:00.000Z");
  message("m9", "dm-pal", "pal", "2026-02-04T11:00:00.000Z");
  message("m10", "dm-others", "pal", "2026-02-04T12:00:00.000Z");
  message("m11", cGeneral, "stranger", "2026-02-05T10:00:00.000Z");
  message("m12", aVoice, "owner", "2026-02-05T11:00:00.000Z");
  message("m13", "a-locked", "owner", "2026-02-05T12:00:00.000Z");

  for (const [channelId, at] of [
    [aGeneral, "2026-02-01T10:06:00.000Z"],
    ["a-staff", "2026-02-02T09:00:00.000Z"],
    ["dm-friend", "2026-02-04T09:00:00.000Z"],
    [cGeneral, "2026-02-05T09:00:00.000Z"],
    ["a-locked", "2026-02-05T11:30:00.000Z"],
    ["b-secret", "2026-02-03T09:00:00.000Z"],
  ] as const) {
    run(
      "INSERT INTO read_states (user_id, channel_id, last_read_at) VALUES ('viewer', ?, ?)",
      channelId,
      at,
    );
  }

  // Notifications: readable and unreadable channels, a DM, one with no
  // channel, one from a blocked user, one already read.
  notify("n1", aGeneral, a, "owner", "2026-02-01T10:01:00.000Z");
  notify("n2", aGeneral, a, "friend", "2026-02-01T10:06:00.000Z", 1);
  notify("n3", "a-staff", a, "owner", "2026-02-02T10:01:00.000Z");
  notify("n4", "a-vip", a, "owner", "2026-02-02T11:01:00.000Z");
  notify("n5", "dm-friend", null, "friend", "2026-02-04T10:01:00.000Z");
  notify("n6", "dm-others", null, "pal", "2026-02-04T12:01:00.000Z");
  notify("n7", cGeneral, c, "stranger", "2026-02-05T10:01:00.000Z");
  notify("n8", null, null, "owner", "2026-02-05T12:00:00.000Z");
  notify("n9", aGeneral, a, "blocked", "2026-02-05T13:00:00.000Z");
  notify("n10", "b-mods", b, "owner", "2026-02-03T11:01:00.000Z");
  notify("n11", "b-secret", b, "owner", "2026-02-03T12:01:00.000Z");
  notify("n12", "dm-pal", null, "pal", "2026-02-04T11:01:00.000Z");

  for (const [type, target, level, muted] of [
    ["server", a, "mentions", 0],
    ["channel", aGeneral, null, 1],
  ] as const) {
    run(
      "INSERT INTO notification_settings (user_id, target_type, target_id, level, muted, updated_at) VALUES ('viewer', ?, ?, ?, ?, '2026-02-01')",
      type,
      target,
      level,
      muted,
    );
  }

  return {
    a,
    b,
    c,
    channel: {
      aGeneral,
      aVoice,
      aStaff: "a-staff",
      aVip: "a-vip",
      aLocked: "a-locked",
      bGeneral,
      cGeneral,
      bMods: "b-mods",
      bSecret: "b-secret",
      dmFriend: "dm-friend",
    },
  };
}

function requestFor(user: string): Request {
  return new Request("https://meet.test/api/bootstrap", {
    headers: { authorization: `Bearer ${user}` },
  });
}

/** Both reads of the same request, each on its own count of round trips. */
async function read(
  user: string,
  wantedServer: string | null = null,
  wantedChannel: string | null = null,
) {
  const twoTripBatches: number[] = [];
  const apartBatches: number[] = [];
  const twoTrips = await loadInTwoTrips(
    requestFor(user),
    d1(sqlite, twoTripBatches) as never,
    user,
    wantedServer,
    wantedChannel,
  );
  const apart = await loadApart(
    requestFor(user),
    d1(sqlite, apartBatches) as never,
    user,
    wantedServer,
    wantedChannel,
  );
  return { twoTrips, apart, twoTripBatches, apartBatches };
}

describe("bootstrap in two round trips against reading apart", () => {
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    sqlite.exec(schema);
    mocks.env.DB = d1(sqlite);
    delete mocks.env.CACHE;
    seeded = await seed();
  });

  it("answers what reading apart answers, for a member with hidden channels, DMs, friends and notifications", async () => {
    const { twoTrips, apart } = await read("viewer");

    expect(twoTrips).toEqual(apart);
    // Not equal for being empty: the answer has the seeded parts in it.
    const { me, rest, channelsByServer, active } = twoTrips;
    const [servers, readStates, notifications, dms, friends, settings] = rest;
    expect((me as { id: string }).id).toBe("viewer");
    expect(servers).toHaveLength(2);
    expect(readStates.read_states.length).toBeGreaterThan(0);
    expect(readStates.last_messages.length).toBeGreaterThan(0);
    expect(notifications.notifications.length).toBeGreaterThan(0);
    expect(notifications.unread_count).toBeGreaterThan(0);
    expect(dms).toHaveLength(2);
    expect(friends).toHaveLength(3);
    expect(settings).toHaveLength(2);
    expect(Object.keys(channelsByServer).sort()).toEqual(
      [seeded.a, seeded.b].sort(),
    );
    expect(active?.members.length).toBeGreaterThan(0);
    expect(active?.messages?.messages.length).toBeGreaterThan(0);
  });

  it("filters hidden channels, and their notifications, the way reading apart does", async () => {
    const { twoTrips, apart } = await read("viewer");

    const ids = (id: string) =>
      twoTrips.channelsByServer[id].channels.map((channel) => channel.id);
    const c = seeded.channel;
    expect(ids(seeded.a)).toContain(c.aVip);
    expect(ids(seeded.a)).not.toContain(c.aStaff);
    expect(ids(seeded.b)).toContain(c.bMods);
    expect(ids(seeded.b)).not.toContain(c.bSecret);

    const channelsOf = (outcome: typeof twoTrips) =>
      outcome.rest[2].notifications.map((n) => n.channel_id);
    // The readable set built from the trees plus the DMs is the old
    // visibleChannelIds: the same notifications, the same unread count.
    expect(channelsOf(twoTrips)).toEqual(channelsOf(apart));
    expect(twoTrips.rest[2].unread_count).toBe(apart.rest[2].unread_count);
    const shown = channelsOf(twoTrips);
    expect(shown).toContain(c.aVip);
    expect(shown).toContain(c.bMods);
    expect(shown).toContain(c.dmFriend);
    expect(shown).not.toContain(c.aStaff);
    expect(shown).not.toContain(c.bSecret);
    expect(shown).not.toContain("dm-others");
    expect(shown).not.toContain(c.cGeneral);
  });

  it("returns read states and newest message times only for channels the caller can read", async () => {
    const { twoTrips, apart } = await read("viewer");
    const c = seeded.channel;

    for (const outcome of [twoTrips, apart]) {
      const states = outcome.rest[1];
      const stateIds = states.read_states.map((row) => row.channel_id);
      const latestIds = states.last_messages.map((row) => row.channel_id);

      // Visible channels and DMs are still there.
      expect(stateIds).toContain(c.aGeneral);
      expect(stateIds).toContain(c.dmFriend);
      expect(latestIds).toContain(c.aGeneral);
      expect(latestIds).toContain(c.aVip);
      expect(latestIds).toContain(c.bMods);
      expect(latestIds).toContain(c.dmFriend);
      expect(latestIds).toContain("dm-pal");

      // Hidden by an @everyone override, by an override on a held role, by
      // a user override; and a server the caller is not in.
      for (const hidden of [c.aStaff, c.bSecret, c.aLocked, c.cGeneral]) {
        expect(stateIds, hidden).not.toContain(hidden);
        expect(latestIds, hidden).not.toContain(hidden);
      }
      expect(latestIds).not.toContain("dm-others");
    }
  });

  it("answers the same for the owner, who sees every channel", async () => {
    const { twoTrips, apart } = await read("owner");

    expect(twoTrips).toEqual(apart);
    const ids = twoTrips.channelsByServer[seeded.a].channels.map(
      (channel) => channel.id,
    );
    expect(ids).toContain(seeded.channel.aStaff);
  });

  it("opens the server and channel the caller names, as reading apart does", async () => {
    for (const [server, channelName] of [
      [seeded.b, "bMods"],
      [seeded.a, "aVip"],
      [seeded.a, "aVoice"],
      [seeded.a, "aStaff"],
      [seeded.c, "aGeneral"],
    ] as const) {
      const { twoTrips, apart } = await read(
        "viewer",
        server,
        seeded.channel[channelName],
      );
      expect(twoTrips).toEqual(apart);
    }

    const { twoTrips } = await read("viewer", seeded.b, seeded.channel.bMods);
    expect(twoTrips.active?.serverId).toBe(seeded.b);
    expect(twoTrips.active?.channelId).toBe(seeded.channel.bMods);
  });

  it("answers the same for a user in no server", async () => {
    const { twoTrips, apart } = await read("loner");

    expect(twoTrips).toEqual(apart);
    expect(twoTrips.active).toBeUndefined();
    expect(twoTrips.rest[0]).toEqual([]);
    expect(twoTrips.channelsByServer).toEqual({});
  });

  it("answers the same for a user who has DMs and friends but no notifications", async () => {
    const { twoTrips, apart } = await read("friend");

    expect(twoTrips).toEqual(apart);
    expect(twoTrips.rest[2].notifications).toEqual([]);
  });

  it("reads in two round trips, where reading apart takes many", async () => {
    const { twoTripBatches, apartBatches } = await read("viewer");

    expect(twoTripBatches).toHaveLength(2);
    expect(twoTripBatches[0]).toBeGreaterThan(10);
    expect(apartBatches.length).toBeGreaterThan(twoTripBatches.length);
  });

  it("builds the readable set from the trees and DMs that visibleChannelIds finds among every channel", async () => {
    const everyChannel = (
      sqlite.prepare("SELECT id FROM channels").all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(everyChannel.length).toBeGreaterThan(10);

    for (const user of ["viewer", "owner", "friend", "pal", "loner"]) {
      const db = d1(sqlite) as never;
      const results = await (db as ReturnType<typeof d1>).batch([
        ...serverTreesStatements(db, user),
        dmChannelIdsStatement(db, user),
      ] as never);
      const serverIds = (
        sqlite
          .prepare("SELECT server_id FROM server_members WHERE user_id = ?")
          .all(user) as Array<{ server_id: string }>
      ).map((row) => row.server_id);
      const trees = await parseServerTrees(
        db,
        user,
        results.slice(0, 4) as never,
        serverIds,
      );

      const readable = readableChannelIds(trees, results[4] as never);
      const old = await visibleChannelIds(db, user, everyChannel);

      expect([...readable].sort(), user).toEqual([...old].sort());
    }
  });
});

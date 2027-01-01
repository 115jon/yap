// The send path decides "may this user send here?" in SQL, inside the INSERT
// (lib/channel-send-guard), where it used to decide in JS (resolveChannelAccess
// and hasPermission for a server channel, dmContactRefusal for a DM). These
// tests run both on one real SQLite database built from the full schema and
// require the same answer, over every DM setting and a seeded spread of role
// and override layouts. They also pin what one guarded send stores and
// returns, and that it is one D1 round trip.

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

const workerEnv = vi.hoisted(() => ({}) as Record<string, unknown>);

vi.mock("cloudflare:workers", () => ({
  env: workerEnv,
  waitUntil: (work: Promise<unknown>) => {
    void work.catch(() => undefined);
  },
}));

import { resolveChannelAccess } from "@/lib/channel-access";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { dmContactRefusal } from "@/services/dm-permission.service";
import { embedCacheKey } from "@/services/embed-fetcher";
import { createMessage, unusableAttachments } from "@/services/message.service";
import type { D1Database } from "@cloudflare/workers-types";
import schema from "../../../d1_schema.sql?raw";

// ── A D1 over node:sqlite that counts round trips ───────────────────────────

interface Statement {
  sql: string;
  args: unknown[];
  bind: (...next: unknown[]) => Statement;
  first: () => Promise<unknown>;
  all: () => Promise<{ results: unknown[] }>;
  run: () => Promise<unknown>;
}

let sqlite: SqliteDatabase;
let roundTrips = 0;

function d1(): D1Database {
  const statement = (sql: string, args: unknown[] = []): Statement => ({
    sql,
    args,
    bind: (...next) => statement(sql, next),
    first: async () => {
      roundTrips += 1;
      return sqlite.prepare(sql).get(...args) ?? null;
    },
    all: async () => {
      roundTrips += 1;
      return { results: sqlite.prepare(sql).all(...args) };
    },
    run: async () => {
      roundTrips += 1;
      return sqlite.prepare(sql).run(...args);
    },
  });
  return {
    prepare: (sql: string) => statement(sql),
    // One transaction, as D1 runs a batch: it all lands or none of it does.
    batch: async (batch: Statement[]) => {
      roundTrips += 1;
      sqlite.exec("BEGIN");
      try {
        const out = batch.map((item) => ({
          results: sqlite.prepare(item.sql).all(...item.args),
        }));
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

// ── Fixtures ────────────────────────────────────────────────────────────────

const VIEW = PERMISSIONS.VIEW_CHANNELS;
const SEND = PERMISSIONS.SEND_MESSAGES;
const ADMIN = PERMISSIONS.ADMINISTRATOR;
const OTHER = PERMISSIONS.MANAGE_MESSAGES;
const ALL_BITS = [ADMIN, VIEW, SEND, OTHER];

let counter = 0;
const uid = (prefix: string) => `${prefix}-${(counter += 1)}`;

function run(sql: string, ...args: unknown[]) {
  sqlite.prepare(sql).run(...args);
}

function addUser(extra: { dm?: string; suspended?: boolean } = {}): string {
  const id = uid("user");
  run(
    "INSERT INTO users (id, username, display_name, created_at, dm_permission, suspended_at) VALUES (?, ?, ?, '2026-01-01', ?, ?)",
    id,
    id,
    `Name ${id}`,
    extra.dm ?? "everyone",
    extra.suspended ? "2026-01-02" : null,
  );
  return id;
}

function addServer(owner: string, everyonePermissions: number) {
  const id = uid("server");
  run(
    "INSERT INTO servers (id, name, owner_id, created_at) VALUES (?, 'S', ?, '2026-01-01')",
    id,
    owner,
  );
  const everyone = uid("role");
  run(
    "INSERT INTO roles (id, server_id, name, permissions, position, is_default) VALUES (?, ?, '@everyone', ?, 0, 1)",
    everyone,
    id,
    everyonePermissions,
  );
  const channel = uid("channel");
  run(
    "INSERT INTO channels (id, server_id, name, channel_type, created_at) VALUES (?, ?, 'general', 'text', '2026-01-01')",
    channel,
    id,
  );
  return { id, everyone, channel };
}

function addMember(serverId: string, userId: string, roles: string[]) {
  run(
    "INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?, ?, '2026-01-01')",
    serverId,
    userId,
  );
  for (const role of roles) {
    run(
      "INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)",
      serverId,
      userId,
      role,
    );
  }
}

function addRole(serverId: string, permissions: number): string {
  const id = uid("role");
  run(
    "INSERT INTO roles (id, server_id, name, permissions, position, is_default) VALUES (?, ?, 'r', ?, 1, 0)",
    id,
    serverId,
    permissions,
  );
  return id;
}

function addOverride(
  channelId: string,
  targetId: string,
  type: "role" | "user",
  allow: number,
  deny: number,
) {
  run(
    "INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny) VALUES (?, ?, ?, ?, ?, ?)",
    uid("override"),
    channelId,
    targetId,
    type,
    allow,
    deny,
  );
}

function addDm(a: string, b: string): string {
  const id = uid("dm");
  run(
    "INSERT INTO channels (id, server_id, name, channel_type, created_at) VALUES (?, NULL, 'dm', 'dm', '2026-01-01')",
    id,
  );
  run("INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?)", id, a);
  run("INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?)", id, b);
  return id;
}

function relate(from: string, to: string, type: 0 | 1) {
  run(
    "INSERT INTO relationships (user_id, target_user_id, type) VALUES (?, ?, ?)",
    from,
    to,
    type,
  );
}

function messageCount(channelId: string): number {
  return (
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?")
      .get(channelId) as { n: number }
  ).n;
}

/** What the JS rules say: the 403 the old route would have given, or allowed. */
async function jsAllows(userId: string, channelId: string): Promise<boolean> {
  const db = d1();
  const access = await resolveChannelAccess(db, userId, channelId);
  if (!access) return false;
  const suspended = sqlite
    .prepare("SELECT suspended_at FROM users WHERE id = ?")
    .get(userId) as { suspended_at: string | null };
  const leaving = sqlite
    .prepare("SELECT 1 AS x FROM account_deletions WHERE user_id = ?")
    .get(userId);
  if (suspended.suspended_at !== null || leaving) return false;
  if (access.serverId) {
    return (
      access.permissions !== null && hasPermission(access.permissions, SEND)
    );
  }
  return (await dmContactRefusal(db, userId, channelId)) === null;
}

/** What the guarded INSERT says. */
async function sqlAllows(userId: string, channelId: string): Promise<boolean> {
  const sent = await createMessage(
    d1(),
    channelId,
    userId,
    uid("message"),
    { content: "hello" },
    { guarded: true },
  );
  return sent !== null;
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(schema);
  roundTrips = 0;
});

// ── Parity ──────────────────────────────────────────────────────────────────

/** A small deterministic generator, so a failure names its case. */
function rng(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

/** Administrator is rare, so the override layers decide most cases. */
function randomBits(next: () => number): number {
  let bits = 0;
  for (const bit of ALL_BITS) {
    if (next() < (bit === ADMIN ? 0.06 : 0.55)) bits |= bit;
  }
  return bits;
}

describe("send guard parity: server channels", () => {
  it("agrees with the JS rules over random roles and overrides", async () => {
    const next = rng(20260212);
    let allowed = 0;
    let refused = 0;
    for (let n = 0; n < 800; n += 1) {
      const owner = addUser();
      const user = addUser();
      // Mostly permissive bases so both outcomes are common.
      const everyoneBits = randomBits(next);
      const server = addServer(owner, everyoneBits);
      const roleA = addRole(server.id, randomBits(next));
      const roleB = addRole(server.id, randomBits(next));
      const roles = [server.everyone];
      if (next() < 0.5) roles.push(roleA);
      if (next() < 0.4) roles.push(roleB);
      // One case in eight: not a member at all.
      if (next() < 0.125) {
        // no membership
      } else {
        addMember(server.id, user, roles);
      }
      for (const target of [server.everyone, roleA, roleB]) {
        if (next() < 0.45) {
          addOverride(
            server.channel,
            target,
            "role",
            randomBits(next),
            randomBits(next),
          );
        }
      }
      if (next() < 0.35) {
        addOverride(
          server.channel,
          user,
          "user",
          randomBits(next),
          randomBits(next),
        );
      }

      const expected = await jsAllows(user, server.channel);
      const actual = await sqlAllows(user, server.channel);
      expect(actual, `case ${n}`).toBe(expected);
      expect(messageCount(server.channel)).toBe(actual ? 1 : 0);
      if (expected) allowed += 1;
      else refused += 1;
    }
    // The spread is real: neither outcome is rare.
    expect(allowed).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
  });

  it("allows an administrator whatever the overrides deny", async () => {
    const owner = addUser();
    const user = addUser();
    const server = addServer(owner, VIEW | SEND);
    const admin = addRole(server.id, ADMIN);
    addMember(server.id, user, [server.everyone, admin]);
    addOverride(server.channel, server.everyone, "role", 0, VIEW | SEND);
    addOverride(server.channel, user, "user", 0, VIEW | SEND);
    expect(await sqlAllows(user, server.channel)).toBe(true);
  });

  it("refuses a missing channel and a suspended or leaving account", async () => {
    const owner = addUser();
    const server = addServer(owner, VIEW | SEND);
    const suspended = addUser({ suspended: true });
    addMember(server.id, suspended, [server.everyone]);
    const leaving = addUser();
    addMember(server.id, leaving, [server.everyone]);
    run(
      "INSERT INTO account_deletions (user_id, requested_at, delete_after, reserved_username, snapshot) VALUES (?, '2026-01-01', '2099-01-01', 'x', '{}')",
      leaving,
    );
    const fine = addUser();
    addMember(server.id, fine, [server.everyone]);

    expect(await sqlAllows(suspended, server.channel)).toBe(false);
    expect(await sqlAllows(leaving, server.channel)).toBe(false);
    expect(await sqlAllows(fine, "no-such-channel")).toBe(false);
    expect(await sqlAllows(fine, server.channel)).toBe(true);
  });
});

describe("send guard parity: DMs", () => {
  it("agrees with the JS rules for every setting, relationship and history", async () => {
    let allowed = 0;
    let refused = 0;
    for (const setting of ["everyone", "friends_and_servers", "nobody"]) {
      for (const relation of [
        "none",
        "i-friended",
        "they-friended",
        "i-blocked",
        "they-blocked",
        "shared-server",
      ]) {
        for (const wrote of [false, true]) {
          for (const member of [true, false]) {
            const me = addUser();
            const them = addUser({ dm: setting });
            const outsider = addUser();
            const dm = addDm(member ? me : outsider, them);
            if (relation === "i-friended") relate(me, them, 0);
            if (relation === "they-friended") relate(them, me, 0);
            if (relation === "i-blocked") relate(me, them, 1);
            if (relation === "they-blocked") relate(them, me, 1);
            if (relation === "shared-server") {
              const server = addServer(them, VIEW | SEND);
              addMember(server.id, them, [server.everyone]);
              addMember(server.id, me, [server.everyone]);
            }
            if (wrote) {
              run(
                "INSERT INTO messages (id, channel_id, author_id, content, created_at, content_revision) VALUES (?, ?, ?, 'earlier', '2026-01-01', 1)",
                uid("message"),
                dm,
                them,
              );
            }

            const label = `${setting} / ${relation} / wrote=${wrote} / member=${member}`;
            const expected = await jsAllows(me, dm);
            const actual = await sqlAllows(me, dm);
            expect(actual, label).toBe(expected);
            if (expected) allowed += 1;
            else refused += 1;
          }
        }
      }
    }
    expect(allowed).toBeGreaterThan(10);
    expect(refused).toBeGreaterThan(10);
  });
});

// ── What one send stores and returns ────────────────────────────────────────

describe("createMessage", () => {
  function seedServerSend() {
    const owner = addUser();
    const user = addUser();
    const server = addServer(owner, VIEW | SEND);
    addMember(server.id, user, [server.everyone]);
    return { user, server };
  }

  it("is one D1 round trip, with the response built from RETURNING", async () => {
    const { user, server } = seedServerSend();
    roundTrips = 0;

    const sent = await createMessage(
      d1(),
      server.channel,
      user,
      "message-1",
      { content: "  hello  ", nonce: "n-1" },
      { guarded: true },
    );

    expect(roundTrips).toBe(1);
    expect(sent?.serverId).toBe(server.id);
    expect(sent?.message).toEqual({
      id: "message-1",
      channel_id: server.channel,
      author_id: user,
      author: {
        id: user,
        username: user,
        display_name: `Name ${user}`,
        avatar_url: null,
        avatar_display: null,
      },
      content: "hello",
      reply_to_id: null,
      reply_to: undefined,
      attachment_count: 0,
      is_pinned: false,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
      updated_at: null,
      nonce: "n-1",
      attachments: [],
      reactions: [],
      reply_count: 0,
      content_revision: 1,
      embeds: [],
    });
    // The stored row is what was returned, and its job is recorded.
    const stored = sqlite
      .prepare("SELECT * FROM messages WHERE id = 'message-1'")
      .get() as {
      created_at: string;
      content: string;
      content_revision: number;
    };
    expect(stored.created_at).toBe(sent?.message.created_at);
    expect(stored.content).toBe("hello");
    expect(stored.content_revision).toBe(1);
    expect(
      sqlite
        .prepare(
          "SELECT revision, notify, channel_id FROM message_postprocessing_jobs WHERE message_id = 'message-1'",
        )
        .all(),
    ).toEqual([{ revision: 1, notify: 1, channel_id: server.channel }]);
  });

  describe("a send nonce", () => {
    const jobCount = () =>
      (
        sqlite
          .prepare("SELECT COUNT(*) AS n FROM message_postprocessing_jobs")
          .get() as { n: number }
      ).n;

    it("returns the first message for a repeated nonce: same id, one row, one job, one round trip", async () => {
      const { user, server } = seedServerSend();
      const first = await createMessage(
        d1(),
        server.channel,
        user,
        "first",
        { content: "hello", nonce: "n-1" },
        { guarded: true },
      );
      expect(first?.duplicate).toBeUndefined();
      roundTrips = 0;

      const again = await createMessage(
        d1(),
        server.channel,
        user,
        "second",
        { content: "hello", nonce: "n-1" },
        { guarded: true },
      );

      expect(roundTrips).toBe(1);
      expect(again?.duplicate).toBe(true);
      expect(again?.message.id).toBe("first");
      expect(again?.message.created_at).toBe(first?.message.created_at);
      expect(again?.serverId).toBe(server.id);
      expect(messageCount(server.channel)).toBe(1);
      expect(jobCount()).toBe(1);
      expect(
        sqlite.prepare("SELECT id FROM messages WHERE id = 'second'").get(),
      ).toBeUndefined();
    });

    it("gives a repeated send its attachments back and does not link them twice", async () => {
      const { user, server } = seedServerSend();
      run(
        "INSERT INTO attachments (id, channel_id, filename, file_key, content_type, size_bytes, user_id) VALUES ('att-n', ?, 'a.png', 'uploads/a', 'image/png', 5, ?)",
        server.channel,
        user,
      );
      const input = {
        content: "files",
        nonce: "n-att",
        attachment_ids: ["att-n"],
      };
      await createMessage(d1(), server.channel, user, "first", input, {
        guarded: true,
      });

      const again = await createMessage(
        d1(),
        server.channel,
        user,
        "second",
        input,
        { guarded: true },
      );

      expect(again?.duplicate).toBe(true);
      expect(again?.message.id).toBe("first");
      expect(again?.message.attachments.map((a) => a.id)).toEqual(["att-n"]);
      expect(
        sqlite
          .prepare("SELECT message_id FROM attachments WHERE id = 'att-n'")
          .get(),
      ).toEqual({ message_id: "first" });
    });

    it("keeps one nonce per author: another author, or no nonce, never collides", async () => {
      const { user, server } = seedServerSend();
      const other = addUser();
      addMember(server.id, other, [server.everyone]);
      const send = (author: string, id: string, nonce?: string) =>
        createMessage(
          d1(),
          server.channel,
          author,
          id,
          { content: "x", nonce },
          { guarded: true },
        );

      const a = await send(user, "a", "same");
      const b = await send(other, "b", "same");
      const n1 = await send(user, "n1");
      const n2 = await send(user, "n2");
      const n3 = await send(user, "n3", "");
      const n4 = await send(user, "n4", "");

      for (const sent of [a, b, n1, n2, n3, n4]) {
        expect(sent?.duplicate).toBeUndefined();
      }
      expect(messageCount(server.channel)).toBe(6);
      expect(jobCount()).toBe(6);
    });

    it("keeps a nonce per channel: the same one in another channel stores a second message", async () => {
      const { user, server } = seedServerSend();
      const second = uid("channel");
      run(
        "INSERT INTO channels (id, server_id, name, channel_type, created_at) VALUES (?, ?, 'other', 'text', '2026-01-01')",
        second,
        server.id,
      );
      const send = (channel: string, id: string) =>
        createMessage(
          d1(),
          channel,
          user,
          id,
          { content: "same", nonce: "shared" },
          { guarded: true },
        );

      const a = await send(server.channel, "in-a");
      const b = await send(second, "in-b");
      const again = await send(second, "in-b-again");

      expect(a?.duplicate).toBeUndefined();
      expect(b?.duplicate).toBeUndefined();
      expect(b?.message.id).toBe("in-b");
      expect(again?.duplicate).toBe(true);
      expect(again?.message.id).toBe("in-b");
      expect(messageCount(server.channel)).toBe(1);
      expect(messageCount(second)).toBe(1);
      expect(jobCount()).toBe(2);
    });

    it("refuses a repeat from a sender the guard no longer allows, instead of answering with the old message", async () => {
      const { user, server } = seedServerSend();
      await createMessage(
        d1(),
        server.channel,
        user,
        "first",
        { content: "hello", nonce: "n-1" },
        { guarded: true },
      );
      run("UPDATE users SET suspended_at = '2026-02-01' WHERE id = ?", user);

      const again = await createMessage(
        d1(),
        server.channel,
        user,
        "second",
        { content: "hello", nonce: "n-1" },
        { guarded: true },
      );

      expect(again).toBeNull();
      expect(messageCount(server.channel)).toBe(1);
      expect(jobCount()).toBe(1);
    });

    it("answers an unguarded repeat with the stored message: the caller has checked", async () => {
      const { user, server } = seedServerSend();
      await createMessage(
        d1(),
        server.channel,
        user,
        "first",
        { content: "hello", nonce: "n-1" },
        { guarded: true },
      );

      const again = await createMessage(d1(), server.channel, user, "second", {
        content: "hello",
        nonce: "n-1",
      });

      expect(again?.duplicate).toBe(true);
      expect(again?.message.id).toBe("first");
      expect(messageCount(server.channel)).toBe(1);
      expect(jobCount()).toBe(1);
    });

    it("does not answer from a refused send's nonce lookup", async () => {
      const { server } = seedServerSend();
      const stranger = addUser();

      const sent = await createMessage(
        d1(),
        server.channel,
        stranger,
        "nope",
        { content: "hi", nonce: "n-x" },
        { guarded: true },
      );

      expect(sent).toBeNull();
      expect(messageCount(server.channel)).toBe(0);
    });
  });

  it("stores nothing for a refused send: no message, job or attachment link", async () => {
    const { server } = seedServerSend();
    const stranger = addUser();
    run(
      "INSERT INTO attachments (id, channel_id, filename, file_key, size_bytes, user_id) VALUES ('att-1', ?, 'a.png', 'k', 1, ?)",
      server.channel,
      stranger,
    );

    const sent = await createMessage(
      d1(),
      server.channel,
      stranger,
      "message-2",
      { content: "hi", attachment_ids: ["att-1"] },
      { guarded: true },
    );

    expect(sent).toBeNull();
    expect(roundTrips).toBe(1);
    expect(messageCount(server.channel)).toBe(0);
    expect(
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM message_postprocessing_jobs")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      sqlite
        .prepare("SELECT message_id FROM attachments WHERE id = 'att-1'")
        .get(),
    ).toEqual({ message_id: null });
  });

  it("links attachments and answers a reply preview in the same round trip", async () => {
    const { user, server } = seedServerSend();
    run(
      "INSERT INTO messages (id, channel_id, author_id, content, created_at, content_revision) VALUES ('parent', ?, ?, 'the parent message', '2026-01-01', 1)",
      server.channel,
      user,
    );
    for (const id of ["att-a", "att-b"]) {
      run(
        "INSERT INTO attachments (id, channel_id, filename, file_key, content_type, size_bytes, user_id) VALUES (?, ?, ?, ?, 'image/png', 5, ?)",
        id,
        server.channel,
        `${id}.png`,
        `uploads/${id}`,
        user,
      );
    }
    roundTrips = 0;

    const sent = await createMessage(
      d1(),
      server.channel,
      user,
      "message-3",
      {
        content: "with files",
        reply_to_id: "parent",
        attachment_ids: ["att-a", "att-b", "att-a"],
        nsfw_attachment_ids: ["att-b", "not-attached"],
      },
      { guarded: true },
    );

    expect(roundTrips).toBe(1);
    expect(sent?.message.reply_to_id).toBe("parent");
    expect(sent?.message.reply_to).toMatchObject({
      id: "parent",
      content: "the parent message",
      author_id: user,
      attachment_count: 0,
    });
    expect(sent?.message.attachment_count).toBe(2);
    const byId = Object.fromEntries(
      (sent?.message.attachments ?? []).map((a) => [a.id, a]),
    );
    expect(byId["att-a"]).toMatchObject({
      filename: "att-a.png",
      is_nsfw: false,
    });
    expect(byId["att-b"]).toMatchObject({
      filename: "att-b.png",
      is_nsfw: true,
    });
  });

  it("previews a reply only from the send's own channel", async () => {
    const { user, server } = seedServerSend();
    const hidden = uid("channel");
    run(
      "INSERT INTO channels (id, server_id, name, channel_type, created_at) VALUES (?, ?, 'hidden', 'text', '2026-01-01')",
      hidden,
      server.id,
    );
    run(
      "INSERT INTO messages (id, channel_id, author_id, content, created_at, content_revision) VALUES ('secret', ?, ?, 'not for this channel', '2026-01-01', 1)",
      hidden,
      user,
    );

    for (const guarded of [true, false]) {
      const sent = await createMessage(
        d1(),
        server.channel,
        user,
        `reply-${guarded}`,
        { content: "hi", reply_to_id: "secret" },
        guarded ? { guarded } : {},
      );

      expect(sent?.message.reply_to).toBeUndefined();
      expect(JSON.stringify(sent)).not.toContain("not for this channel");
    }
  });

  describe("a file that cannot be attached", () => {
    function addFile(
      id: string,
      channel: string,
      owner: string,
      extra: { message?: string; soundboard?: string } = {},
    ) {
      run(
        "INSERT INTO attachments (id, message_id, channel_id, soundboard_server_id, filename, file_key, size_bytes, user_id) VALUES (?, ?, ?, ?, 'f.png', ?, 1, ?)",
        id,
        extra.message ?? null,
        channel,
        extra.soundboard ?? null,
        `uploads/${id}`,
        owner,
      );
    }
    const linkOf = (id: string) =>
      (
        sqlite
          .prepare("SELECT message_id FROM attachments WHERE id = ?")
          .get(id) as { message_id: string | null }
      ).message_id;
    const count = (table: string) =>
      (
        sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
          n: number;
        }
      ).n;

    /** One usable file, and one of every kind that is not. */
    function seedFiles() {
      const { user, server } = seedServerSend();
      const other = addUser();
      const elsewhere = uid("channel");
      run(
        "INSERT INTO channels (id, server_id, name, channel_type, created_at) VALUES (?, ?, 'other', 'text', '2026-01-01')",
        elsewhere,
        server.id,
      );
      run(
        "INSERT INTO messages (id, channel_id, author_id, content, created_at, content_revision) VALUES ('old', ?, ?, 'x', '2026-01-01', 1)",
        server.channel,
        user,
      );
      addFile("good", server.channel, user);
      addFile("theirs", server.channel, other);
      addFile("linked", server.channel, user, { message: "old" });
      addFile("elsewhere", elsewhere, user);
      addFile("sound", server.channel, user, { soundboard: server.id });
      return { user, server };
    }

    for (const guarded of [true, false]) {
      const how = guarded ? "guarded" : "unguarded";
      const options = guarded ? { guarded } : {};

      it.each(["theirs", "linked", "elsewhere", "sound", "unknown", ""])(
        `refuses the whole send (${how}): %j`,
        async (bad) => {
          const { user, server } = seedFiles();
          const before = linkOf("linked");
          roundTrips = 0;

          const sent = await createMessage(
            d1(),
            server.channel,
            user,
            "new",
            { content: "hi", attachment_ids: ["good", bad] },
            options,
          );

          expect(sent).toBeNull();
          expect(roundTrips).toBe(1);
          expect(count("messages")).toBe(1);
          expect(count("message_postprocessing_jobs")).toBe(0);
          // The usable file can still go out with the next send.
          expect(linkOf("good")).toBeNull();
          expect(linkOf("theirs")).toBeNull();
          expect(linkOf("linked")).toBe(before);
          expect(
            await unusableAttachments(d1(), server.channel, user, [
              "good",
              bad,
              bad,
            ]),
          ).toEqual([bad]);
        },
      );

      it(`takes the same file named twice (${how})`, async () => {
        const { user, server } = seedFiles();
        const sent = await createMessage(
          d1(),
          server.channel,
          user,
          "new",
          { content: "hi", attachment_ids: ["good", "good"] },
          options,
        );
        expect(sent?.message.attachments.map((a) => a.id)).toEqual(["good"]);
        expect(linkOf("good")).toBe("new");
      });

      it(`answers a repeated nonce with the first message and its file (${how})`, async () => {
        const { user, server } = seedFiles();
        const input = {
          content: "hi",
          nonce: "n-file",
          attachment_ids: ["good"],
        };
        await createMessage(
          d1(),
          server.channel,
          user,
          "first",
          input,
          options,
        );

        const again = await createMessage(
          d1(),
          server.channel,
          user,
          "second",
          input,
          options,
        );

        expect(again?.duplicate).toBe(true);
        expect(again?.message.id).toBe("first");
        expect(again?.message.attachments.map((a) => a.id)).toEqual(["good"]);
        expect(linkOf("good")).toBe("first");
        expect(count("messages")).toBe(2);
      });

      it(`stores nothing for a repeat of a deleted message and its file (${how})`, async () => {
        const { user, server } = seedFiles();
        const input = {
          content: "hi",
          nonce: "n-gone",
          attachment_ids: ["good"],
        };
        const send = (id: string) =>
          createMessage(d1(), server.channel, user, id, input, options);
        await send("first");
        run("DELETE FROM attachments WHERE message_id = 'first'");
        run("DELETE FROM messages WHERE id = 'first'");

        expect(await send("second")).toBeNull();
        expect(count("messages")).toBe(1);
      });

      it(`lets one of two sends have the file (${how})`, async () => {
        const { user, server } = seedFiles();
        const sent = await Promise.all(
          ["one", "two"].map((id) =>
            createMessage(
              d1(),
              server.channel,
              user,
              id,
              { content: id, attachment_ids: ["good"] },
              options,
            ),
          ),
        );
        const stored = sent.filter((one) => one !== null);
        expect(stored).toHaveLength(1);
        expect(linkOf("good")).toBe(stored[0]?.message.id);
        expect(count("messages")).toBe(2);
      });
    }

    it("looks each file up by its id, never through the whole table", async () => {
      const { user, server } = seedFiles();
      const prepared: { sql: string; args: unknown[] }[] = [];
      const db = d1();
      const prepare = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        const statement = prepare(sql);
        const bind = statement.bind.bind(statement);
        statement.bind = ((...args: unknown[]) => {
          prepared.push({ sql, args });
          return bind(...args);
        }) as typeof statement.bind;
        return statement;
      }) as typeof db.prepare;
      const input = { content: "hi", attachment_ids: ["good", "unknown"] };
      await createMessage(db, server.channel, user, "a", input, {
        guarded: true,
      });
      await createMessage(db, server.channel, user, "b", input);
      await unusableAttachments(db, server.channel, user, ["unknown"]);

      const checks = prepared.filter(({ sql }) => sql.includes("AS wanted"));
      expect(checks).toHaveLength(3);
      for (const { sql, args } of checks) {
        const plan = (
          sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as {
            detail: string;
          }[]
        ).map((step) => step.detail);
        const onFiles = plan.filter((step) => /^(SEARCH|SCAN) a\b/.test(step));
        expect(onFiles).toEqual([
          expect.stringMatching(/^SEARCH a USING INDEX \S+ \(id=\?\)$/),
        ]);
      }
    });
  });

  it("sends unguarded when the caller has already checked", async () => {
    const { user, server } = seedServerSend();
    const stranger = addUser();
    const sent = await createMessage(
      d1(),
      server.channel,
      stranger,
      "message-5",
      {
        content: "checked elsewhere",
      },
    );
    expect(sent?.message.id).toBe("message-5");
    expect(messageCount(server.channel)).toBe(1);
    expect(user).toBeTruthy();
  });

  it("stores and returns embeds that are already cached (prefetched links)", async () => {
    const { user, server } = seedServerSend();
    const url = "https://www.instagram.com/reel/DfajF1zvsbl/";
    const embed = { id: "embed_x", url, type: "rich", fields: [] };
    workerEnv.CACHE = {
      get: async (keys: string[]) =>
        new Map(
          keys.map((key) => [
            key,
            key === embedCacheKey(url)
              ? {
                  v: 2,
                  status: "ok",
                  embed,
                  freshUntil: Date.now() + 60_000,
                }
              : null,
          ]),
        ),
    };
    try {
      const sent = await createMessage(
        d1(),
        server.channel,
        user,
        "message-embed",
        { content: `watch ${url}` },
        { guarded: true },
      );

      expect(sent?.message.embeds).toEqual([embed]);
      expect(
        sqlite
          .prepare("SELECT embeds FROM messages WHERE id = 'message-embed'")
          .get(),
      ).toEqual({ embeds: JSON.stringify([embed]) });
    } finally {
      delete workerEnv.CACHE;
    }
  });

  it("reports a DM as no server", async () => {
    const a = addUser();
    const b = addUser();
    const dm = addDm(a, b);
    const sent = await createMessage(
      d1(),
      dm,
      a,
      "message-6",
      { content: "hey" },
      { guarded: true },
    );
    expect(sent?.serverId).toBeNull();
  });
});

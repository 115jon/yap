// migrations/056_role_positions.sql on real SQLite. Its input is what
// createRole used to leave behind: custom roles tied with @everyone at 0.

import { beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_EVERYONE_PERMISSIONS, PERMISSIONS } from "@/lib/permissions";
import { createRole } from "@/services/role.service";
import { createServer, kickMember } from "@/services/server.service";
import { openSqliteD1, type SqliteDatabase } from "@/test/sqlite-d1";
import type { D1Database } from "@cloudflare/workers-types";
import schema from "../../../d1_schema.sql?raw";
import migration from "../../../migrations/056_role_positions.sql?raw";

const { ADMINISTRATOR, KICK_MEMBERS, MANAGE_ROLES } = PERMISSIONS;

let sqlite: SqliteDatabase;
let db: D1Database;
let serverId: string;

function addUser(id: string) {
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, '2026-01-01')",
    )
    .run(id, id, id);
}

async function newServer(owner: string): Promise<string> {
  addUser(owner);
  return (await createServer(db, owner, { name: "Server" })).server.id;
}

function addRole(
  name: string,
  permissions: number,
  position: number,
  server = serverId,
) {
  sqlite
    .prepare(
      "INSERT INTO roles (id, server_id, name, permissions, position, created_at) VALUES (?, ?, ?, ?, ?, '2026-02-01')",
    )
    .run(`${server}:${name}`, server, name, permissions, position);
}

/** Puts `userId` in the server with @everyone and the named role. */
function hold(userId: string, roleName: string) {
  addUser(userId);
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO server_members (server_id, user_id, joined_at) VALUES (?, ?, '2026-01-02')",
    )
    .run(serverId, userId);
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO member_roles (server_id, user_id, role_id) SELECT server_id, ?, id FROM roles WHERE server_id = ? AND (is_default = 1 OR name = ?)",
    )
    .run(userId, serverId, roleName);
}

function positions(server = serverId): Record<string, number> {
  const rows = sqlite
    .prepare("SELECT name, position FROM roles WHERE server_id = ?")
    .all(server) as Array<{ name: string; position: number }>;
  return Object.fromEntries(rows.map((row) => [row.name, row.position]));
}

function everyRole(): unknown[] {
  return sqlite.prepare("SELECT * FROM roles ORDER BY id").all();
}

function migrate() {
  sqlite.exec(migration);
}

beforeEach(async () => {
  ({ sqlite, db } = openSqliteD1(schema));
  serverId = await newServer("owner");
});

describe("056_role_positions", () => {
  it("splits a tie by tier and keeps the Owner role on top", () => {
    addRole("Cosmetic", DEFAULT_EVERYONE_PERMISSIONS, 0);
    addRole("Mods", KICK_MEMBERS, 0);
    addRole("Admins", ADMINISTRATOR, 0);

    migrate();

    expect(positions()).toEqual({
      "@everyone": 0,
      Cosmetic: 1,
      Mods: 2,
      Admins: 3,
      Owner: 4,
    });
  });

  it("counts every power over members or the server as moderation", () => {
    const powers = Object.entries(PERMISSIONS).filter(
      ([, bit]) =>
        bit !== ADMINISTRATOR && (bit & DEFAULT_EVERYONE_PERMISSIONS) === 0,
    );
    addRole("Cosmetic", DEFAULT_EVERYONE_PERMISSIONS, 0);
    for (const [name, bit] of powers) addRole(name, bit, 0);

    migrate();

    expect(positions()).toEqual({
      "@everyone": 0,
      Cosmetic: 1,
      ...Object.fromEntries(powers.map(([name]) => [name, 2])),
      Owner: 3,
    });
  });

  it("leaves roles of one tier tied, so they cannot act on each other", async () => {
    addRole("Mods", KICK_MEMBERS, 0);
    addRole("Helpers", KICK_MEMBERS | MANAGE_ROLES, 0);
    hold("mod", "Mods");
    hold("helper", "Helpers");
    hold("plain", "");

    migrate();

    expect(positions()).toMatchObject({ Mods: 1, Helpers: 1, Owner: 2 });
    for (const [actor, target] of [
      ["mod", "helper"],
      ["helper", "mod"],
    ]) {
      await expect(
        kickMember(db, serverId, actor, target),
      ).rejects.toHaveProperty("status", 403);
    }
    await expect(
      kickMember(db, serverId, "mod", "plain"),
    ).resolves.toMatchObject({ kicked: true });
  });

  it("ties a second administrator role with the Owner only when the owner holds both", async () => {
    addRole("Admins", ADMINISTRATOR, 1);
    migrate();
    expect(positions()).toMatchObject({ Admins: 1, Owner: 2 });

    const other = await newServer("second");
    addRole("Admins", ADMINISTRATOR, 1, other);
    sqlite
      .prepare(
        "INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, 'second', ?)",
      )
      .run(other, `${other}:Admins`);
    migrate();
    expect(positions(other)).toMatchObject({ Admins: 1, Owner: 1 });
  });

  it("ties administrator roles when the owner holds none of them", () => {
    sqlite
      .prepare(
        "DELETE FROM member_roles WHERE role_id IN (SELECT id FROM roles WHERE name = 'Owner')",
      )
      .run();
    addRole("Admins", ADMINISTRATOR, 1);
    addRole("Mods", KICK_MEMBERS, 0);

    migrate();

    expect(positions()).toEqual({
      "@everyone": 0,
      Mods: 1,
      Admins: 2,
      Owner: 2,
    });
  });

  it("keeps a strict order and closes up gaps and negative positions", () => {
    addRole("Below", ADMINISTRATOR, -1);
    addRole("Higher", 0, 5);
    addRole("Highest", 0, 9);

    migrate();

    expect(positions()).toEqual({
      "@everyone": 0,
      Below: 1,
      Owner: 2,
      Higher: 3,
      Highest: 4,
    });
  });

  it("numbers each server on its own", async () => {
    const other = await newServer("second");
    addRole("Cosmetic", 0, 0);
    addRole("Mods", KICK_MEMBERS, 0, other);

    migrate();

    expect(positions()).toEqual({ "@everyone": 0, Cosmetic: 1, Owner: 2 });
    expect(positions(other)).toEqual({ "@everyone": 0, Mods: 1, Owner: 2 });
  });

  it("puts every default role at 0, with several of them or none", async () => {
    sqlite
      .prepare(
        "INSERT INTO roles (id, server_id, name, position, is_default) VALUES ('spare', ?, 'spare', 4, 1)",
      )
      .run(serverId);
    const bare = await newServer("second");
    sqlite
      .prepare("DELETE FROM roles WHERE server_id = ? AND is_default = 1")
      .run(bare);
    addRole("Cosmetic", 0, 0, bare);

    migrate();

    expect(positions()).toEqual({ "@everyone": 0, spare: 0, Owner: 1 });
    expect(positions(bare)).toEqual({ Cosmetic: 1, Owner: 2 });
  });

  it("changes nothing the second time, or for roles createRole made", async () => {
    await createRole(db, serverId, "owner", { name: "First" });
    await createRole(db, serverId, "owner", { name: "Second" });
    const made = everyRole();
    migrate();
    expect(everyRole()).toEqual(made);

    addRole("Cosmetic", 0, 0);
    addRole("Mods", KICK_MEMBERS, 0);
    migrate();
    const once = everyRole();
    migrate();
    expect(everyRole()).toEqual(once);
  });

  it("reads a NULL position as 0", () => {
    // The current schema forbids NULL; an older table may not.
    const old = openSqliteD1(`
      CREATE TABLE servers (id TEXT PRIMARY KEY, owner_id TEXT);
      CREATE TABLE member_roles (server_id TEXT, user_id TEXT, role_id TEXT);
      CREATE TABLE roles (id TEXT PRIMARY KEY, server_id TEXT, permissions INTEGER, position INTEGER, is_default INTEGER);
      INSERT INTO roles VALUES ('e', 's', NULL, NULL, 1), ('a', 's', NULL, NULL, 0), ('b', 's', ${KICK_MEMBERS}, 0, NULL);
    `);

    old.sqlite.exec(migration);

    expect(
      old.sqlite.prepare("SELECT id, position FROM roles ORDER BY id").all(),
    ).toEqual([
      { id: "a", position: 1 },
      { id: "b", position: 2 },
      { id: "e", position: 0 },
    ]);
  });
});

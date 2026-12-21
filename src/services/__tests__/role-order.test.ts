// Role positions as createServer and createRole make them, on real SQLite with
// the full schema, and who may then kick, ban, assign and move whom.

import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_EVERYONE_PERMISSIONS, PERMISSIONS } from "@/lib/permissions";
import type { WorkerBindings } from "@/server/bindings";
import { voiceMoveRoutes } from "@/server/routes/voice-move";
import { memoryAuth, testServices } from "@/server/testing";
import { banUser } from "@/services/ban.service";
import {
  createRole,
  listServerRoles,
  updateMemberRoles,
  updateRole,
} from "@/services/role.service";
import { createServer, kickMember } from "@/services/server.service";
import { openSqliteD1, type SqliteDatabase } from "@/test/sqlite-d1";
import type { D1Database } from "@cloudflare/workers-types";
import schema from "../../../d1_schema.sql?raw";

const MODERATE = PERMISSIONS.KICK_MEMBERS | PERMISSIONS.BAN_MEMBERS;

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

function everyoneRoleId(): string {
  const row = sqlite
    .prepare("SELECT id FROM roles WHERE server_id = ? AND is_default = 1")
    .get(serverId) as { id: string };
  return row.id;
}

/** A plain member: @everyone only, as joining by invite leaves them. */
function join(...userIds: string[]) {
  for (const id of userIds) {
    addUser(id);
    sqlite
      .prepare(
        "INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?, ?, '2026-01-02')",
      )
      .run(serverId, id);
    sqlite
      .prepare(
        "INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)",
      )
      .run(serverId, id, everyoneRoleId());
  }
}

/** A role the owner creates and gives to `userIds`. */
async function appoint(
  name: string,
  permissions: number,
  ...userIds: string[]
): Promise<string> {
  const { data } = await createRole(db, serverId, "owner", {
    name,
    permissions,
  });
  join(...userIds);
  for (const userId of userIds) {
    await updateMemberRoles(db, serverId, userId, "owner", [data.id]);
  }
  return data.id;
}

/** Every role of the server with its position. */
function positions(): Record<string, number> {
  const rows = sqlite
    .prepare("SELECT name, position FROM roles WHERE server_id = ?")
    .all(serverId) as Array<{ name: string; position: number }>;
  return Object.fromEntries(rows.map((row) => [row.name, row.position]));
}

beforeEach(async () => {
  ({ sqlite, db } = openSqliteD1(schema));
  addUser("owner");
  serverId = (await createServer(db, "owner", { name: "Server" })).server.id;
});

describe("createRole positions", () => {
  it("puts a new role just above @everyone and keeps the earlier order", async () => {
    await appoint("First", 0);
    await appoint("Second", 0);
    expect(positions()).toEqual({
      "@everyone": 0,
      Second: 1,
      First: 2,
      Owner: 3,
    });

    const third = await createRole(db, serverId, "owner", { name: "Third" });
    expect(third.data.position).toBe(1);
    const listed = await listServerRoles(db, serverId, "owner");
    expect(listed.map((role) => role.name)).toEqual([
      "Owner",
      "First",
      "Second",
      "Third",
      "@everyone",
    ]);
  });

  it("lets a non-owner create a role below their own and assign it", async () => {
    await appoint("Leads", PERMISSIONS.MANAGE_ROLES, "lead");
    join("plain");

    const { data } = await createRole(db, serverId, "lead", {
      name: "Greeters",
    });
    expect(positions()).toEqual({
      "@everyone": 0,
      Greeters: 1,
      Leads: 2,
      Owner: 3,
    });

    const assigned = await updateMemberRoles(db, serverId, "plain", "lead", [
      data.id,
    ]);
    expect(assigned.roles.map((role) => role.id)).toContain(data.id);
  });

  it("refuses a creator whose Manage Roles is only @everyone's", async () => {
    await appoint("First", 0);
    await updateRole(db, serverId, everyoneRoleId(), "owner", {
      permissions: DEFAULT_EVERYONE_PERMISSIONS | PERMISSIONS.MANAGE_ROLES,
    });
    join("plain");
    const before = positions();

    await expect(
      createRole(db, serverId, "plain", { name: "Mine" }),
    ).rejects.toHaveProperty("status", 403);
    expect(positions()).toEqual(before);
  });

  it("lets the owner create a role without holding the Owner role", async () => {
    await updateMemberRoles(db, serverId, "owner", "owner", []);

    const { data } = await createRole(db, serverId, "owner", { name: "New" });
    expect(data.position).toBe(1);
  });

  it("moves no role when the new one cannot be saved", async () => {
    sqlite.exec(
      "CREATE TRIGGER refuse_role BEFORE INSERT ON roles BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );

    await expect(
      createRole(db, serverId, "owner", { name: "New" }),
    ).rejects.toThrow("refused");
    expect(positions()).toEqual({ "@everyone": 0, Owner: 1 });
  });

  it("lists tied roles oldest first", async () => {
    const insert = sqlite.prepare(
      "INSERT INTO roles (id, server_id, name, permissions, position, created_at) VALUES (?, ?, ?, 0, 1, ?)",
    );
    insert.run("newer", serverId, "Newer", "2026-03-01");
    insert.run("older", serverId, "Older", "2026-02-01");

    const listed = await listServerRoles(db, serverId, "owner");
    expect(
      listed.map((role) => role.name).filter((name) => name !== "Owner"),
    ).toEqual(["Older", "Newer", "@everyone"]);
  });
});

describe("a moderator role the owner creates", () => {
  beforeEach(async () => {
    await appoint("Mods", MODERATE, "mod", "peer");
  });

  it("can kick and ban a plain member", async () => {
    join("rude", "ruder");

    await expect(
      kickMember(db, serverId, "mod", "rude"),
    ).resolves.toMatchObject({ kicked: true });
    await expect(
      banUser(db, serverId, "mod", { user_id: "ruder" }),
    ).resolves.toBeDefined();
  });

  it("cannot kick or ban the owner or another moderator", async () => {
    await expect(
      kickMember(db, serverId, "mod", "owner"),
    ).rejects.toHaveProperty("status", 403);
    await expect(
      banUser(db, serverId, "mod", { user_id: "owner" }),
    ).rejects.toHaveProperty("status", 400);
    await expect(
      kickMember(db, serverId, "mod", "peer"),
    ).rejects.toHaveProperty("status", 403);
    await expect(
      banUser(db, serverId, "mod", { user_id: "peer" }),
    ).rejects.toHaveProperty("status", 403);
  });
});

describe("voice move with a moderator role", () => {
  const TOKEN = "Bearer mod-token";
  let from: string;

  function move(userId: string) {
    const env = {
      REALTIME_TICKET_SECRET: "test-realtime-ticket-secret",
      MEETING_ROOM: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async () => Response.json({ recorded: true, moved: 1 }),
        }),
      },
    } as unknown as Partial<WorkerBindings>;
    return voiceMoveRoutes(
      testServices({ auth: memoryAuth({ [TOKEN]: "mod" }), db, env }),
    ).POST({
      request: new Request("https://meet.test/api/voice/move", {
        method: "POST",
        headers: { authorization: TOKEN, "content-type": "application/json" },
        body: JSON.stringify({
          user_id: userId,
          from_channel_id: from,
          to_channel_id: "lounge",
        }),
      }),
    });
  }

  beforeEach(async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const voice = sqlite
      .prepare(
        "SELECT id FROM channels WHERE server_id = ? AND channel_type = 'voice'",
      )
      .get(serverId) as { id: string };
    from = voice.id;
    sqlite
      .prepare(
        "INSERT INTO channels (id, server_id, name, channel_type, position, created_at) VALUES ('lounge', ?, 'Lounge', 'voice', 2, '2026-01-01')",
      )
      .run(serverId);
    await appoint("Movers", PERMISSIONS.MOVE_MEMBERS, "mod", "peer");
  });

  it("moves a plain member", async () => {
    join("plain");

    const response = await move("plain");
    expect(response.status).toBe(200);
  });

  it("does not move another moderator", async () => {
    const response = await move("peer");
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: "ROLE_HIERARCHY",
    });
  });
});

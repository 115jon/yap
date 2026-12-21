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
    ).rejects.toHaveProperty("status", 400);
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

describe.each(["kick", "ban"] as const)("%s by rank", (action) => {
  function remove(actorId: string, targetId: string) {
    return action === "kick"
      ? kickMember(db, serverId, actorId, targetId)
      : banUser(db, serverId, actorId, { user_id: targetId });
  }

  function isMember(userId: string) {
    return (
      sqlite
        .prepare(
          "SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?",
        )
        .get(serverId, userId) !== undefined
    );
  }

  beforeEach(async () => {
    await appoint("Mod", MODERATE, "mod", "mod2");
    await appoint("Admin", PERMISSIONS.ADMINISTRATOR, "admin", "admin2");
    await appoint("Top admin", PERMISSIONS.ADMINISTRATOR, "topAdmin");
    join("plain", "plain2");
    // Both administrator roles sit above the Owner role.
    for (const [name, position] of [
      ["Mod", 1],
      ["Owner", 2],
      ["Admin", 3],
      ["Top admin", 4],
    ] as const) {
      sqlite
        .prepare("UPDATE roles SET position = ? WHERE name = ?")
        .run(position, name);
    }
  });

  it.each([
    ["an administrator", "a moderator", "admin", "mod"],
    ["an administrator", "a lower administrator", "topAdmin", "admin"],
    ["a moderator", "a plain member", "mod", "plain"],
    ["the owner", "an administrator above their role", "owner", "topAdmin"],
  ])("lets %s remove %s", async (_actor, _target, actorId, targetId) => {
    await remove(actorId, targetId);
    expect(isMember(targetId)).toBe(false);
  });

  it("lets the owner remove an administrator while holding no role", async () => {
    sqlite
      .prepare(
        "DELETE FROM member_roles WHERE server_id = ? AND user_id = 'owner'",
      )
      .run(serverId);
    await remove("owner", "topAdmin");
    expect(isMember("topAdmin")).toBe(false);
  });

  it.each([
    ["an administrator", "an equal administrator", "admin", "admin2", 403],
    ["an administrator", "a higher administrator", "admin", "topAdmin", 403],
    ["a moderator", "an equal moderator", "mod", "mod2", 403],
    ["a moderator", "an administrator", "mod", "admin", 403],
    ["a plain member", "a plain member", "plain", "plain2", 403],
    ["an administrator", "the owner", "topAdmin", "owner", 400],
    ["an administrator", "themself", "admin", "admin", 400],
    ["the owner", "themself", "owner", "owner", 400],
  ])(
    "does not let %s remove %s",
    async (_actor, _target, actorId, targetId, status) => {
      await expect(remove(actorId, targetId)).rejects.toHaveProperty(
        "status",
        status,
      );
      expect(isMember(targetId)).toBe(true);
    },
  );
});

it("bans someone who is not a member, but cannot kick them", async () => {
  await appoint("Mod", MODERATE, "mod");
  addUser("stranger");
  await expect(
    kickMember(db, serverId, "mod", "stranger"),
  ).rejects.toHaveProperty("status", 404);
  await banUser(db, serverId, "mod", { user_id: "stranger" });
  expect(
    sqlite
      .prepare("SELECT user_id FROM server_bans WHERE server_id = ?")
      .all(serverId),
  ).toEqual([{ user_id: "stranger" }]);
});

describe("the server owner, against an administrator", () => {
  function ownerRoleIds() {
    return sqlite
      .prepare(
        "SELECT role_id FROM member_roles WHERE server_id = ? AND user_id = 'owner' ORDER BY role_id",
      )
      .all(serverId);
  }

  let helper: string;

  beforeEach(async () => {
    helper = await appoint("Helper", 0);
    await appoint("Admin", PERMISSIONS.ADMINISTRATOR, "admin");
    // Admin above Helper, so the owner can end up below the administrator.
    sqlite.prepare("UPDATE roles SET position = 2 WHERE name = 'Admin'").run();
    sqlite.prepare("UPDATE roles SET position = 1 WHERE name = 'Helper'").run();
  });

  it.each([
    ["the Owner role", null],
    ["a role below the administrator's", "helper"],
    ["only @everyone", "everyone"],
    ["no role", "none"],
  ])("keeps their roles while holding %s", async (_name, held) => {
    if (held) {
      await updateMemberRoles(
        db,
        serverId,
        "owner",
        "owner",
        held === "helper" ? [helper] : [],
      );
    }
    if (held === "none") {
      sqlite
        .prepare(
          "DELETE FROM member_roles WHERE server_id = ? AND user_id = 'owner'",
        )
        .run(serverId);
    }
    const before = ownerRoleIds();

    // Whichever way the owner's list would change, it is refused.
    for (const roleIds of [[], [helper]]) {
      await expect(
        updateMemberRoles(db, serverId, "owner", "admin", roleIds),
      ).rejects.toHaveProperty("status", held === "none" ? 404 : 403);
    }
    expect(ownerRoleIds()).toEqual(before);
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

/** The role's stored row. */
function stored(roleId: string) {
  return sqlite
    .prepare(
      "SELECT name, color, permissions, position FROM roles WHERE id = ?",
    )
    .get(roleId) as {
    name: string;
    color: string | null;
    permissions: number;
    position: number;
  };
}

function ownerRoleId(): string {
  const row = sqlite
    .prepare("SELECT id FROM roles WHERE server_id = ? AND name = 'Owner'")
    .get(serverId) as { id: string };
  return row.id;
}

describe("a Manage Roles holder changing permissions", () => {
  const { ADMINISTRATOR, BAN_MEMBERS, KICK_MEMBERS, MANAGE_ROLES } =
    PERMISSIONS;
  let lower: string;

  beforeEach(async () => {
    await appoint("Leads", MANAGE_ROLES, "lead");
    lower = await appoint("Bouncers", BAN_MEMBERS);
  });

  it("cannot create a role with a permission they lack", async () => {
    const before = positions();

    await expect(
      createRole(db, serverId, "lead", {
        name: "Mine",
        permissions: BAN_MEMBERS,
      }),
    ).rejects.toHaveProperty("status", 403);
    expect(positions()).toEqual(before);
  });

  it("cannot add a permission they lack to a lower role", async () => {
    await expect(
      updateRole(db, serverId, lower, "lead", {
        permissions: BAN_MEMBERS | KICK_MEMBERS,
      }),
    ).rejects.toHaveProperty("status", 403);
    expect(stored(lower).permissions).toBe(BAN_MEMBERS);
  });

  it("cannot add a permission they lack to @everyone", async () => {
    await expect(
      updateRole(db, serverId, everyoneRoleId(), "lead", {
        permissions: DEFAULT_EVERYONE_PERMISSIONS | BAN_MEMBERS,
      }),
    ).rejects.toHaveProperty("status", 403);
    expect(stored(everyoneRoleId()).permissions).toBe(
      DEFAULT_EVERYONE_PERMISSIONS,
    );
  });

  it("cannot remove a permission they lack", async () => {
    await expect(
      updateRole(db, serverId, lower, "lead", { permissions: 0 }),
    ).rejects.toHaveProperty("status", 403);
    expect(stored(lower).permissions).toBe(BAN_MEMBERS);
  });

  it("does not count a channel override as holding a permission", async () => {
    const channel = sqlite
      .prepare("SELECT id FROM channels WHERE server_id = ? LIMIT 1")
      .get(serverId) as { id: string };
    sqlite
      .prepare(
        "INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny) VALUES ('grant', ?, 'lead', 'user', ?, 0)",
      )
      .run(channel.id, BAN_MEMBERS);

    await expect(
      createRole(db, serverId, "lead", {
        name: "Mine",
        permissions: BAN_MEMBERS,
      }),
    ).rejects.toHaveProperty("status", 403);
  });

  it("can switch a permission they hold on a role with others they lack", async () => {
    await updateRole(db, serverId, lower, "lead", {
      permissions: BAN_MEMBERS | MANAGE_ROLES,
    });
    expect(stored(lower).permissions).toBe(BAN_MEMBERS | MANAGE_ROLES);
  });

  it("can rename and recolour a role with permissions they lack", async () => {
    const deputies = await appoint("Deputies", ADMINISTRATOR | BAN_MEMBERS);

    await updateRole(db, serverId, deputies, "lead", {
      name: "Door",
      color: "#3e9b4f",
      permissions: ADMINISTRATOR | BAN_MEMBERS,
    });
    expect(stored(deputies)).toMatchObject({
      name: "Door",
      color: "#3e9b4f",
      permissions: ADMINISTRATOR | BAN_MEMBERS,
    });
  });

  it("can still assign a lower role that has more than they do", async () => {
    join("plain");

    const assigned = await updateMemberRoles(db, serverId, "plain", "lead", [
      lower,
    ]);
    expect(assigned.roles.map((role) => role.id)).toContain(lower);
  });

  it("is not held to it as the owner", async () => {
    await expect(
      createRole(db, serverId, "owner", {
        name: "ByOwner",
        permissions: ADMINISTRATOR | BAN_MEMBERS,
      }),
    ).resolves.toMatchObject({ data: { position: 1 } });
  });

  it("cannot give anyone, themself included, a role at or above their own", async () => {
    join("plain");
    const own = sqlite
      .prepare("SELECT id FROM roles WHERE server_id = ? AND name = 'Leads'")
      .get(serverId) as { id: string };

    for (const [target, roleId] of [
      ["plain", own.id],
      ["plain", ownerRoleId()],
      ["lead", own.id],
      ["lead", lower],
    ]) {
      await expect(
        updateMemberRoles(db, serverId, target, "lead", [roleId]),
      ).rejects.toHaveProperty("status", 403);
    }
  });

  it("cannot take roles from a member at their own level", async () => {
    await appoint("Seconds", 0, "second");
    const own = sqlite
      .prepare("SELECT id FROM roles WHERE server_id = ? AND name = 'Leads'")
      .get(serverId) as { id: string };
    await updateMemberRoles(db, serverId, "second", "owner", [own.id]);

    await expect(
      updateMemberRoles(db, serverId, "second", "lead", []),
    ).rejects.toHaveProperty("status", 403);
  });
});

describe("an administrator who is not the owner", () => {
  const { ADMINISTRATOR } = PERMISSIONS;
  let chiefs: string;
  let helpers: string;

  beforeEach(async () => {
    chiefs = await appoint("Chiefs", ADMINISTRATOR, "chief");
    helpers = await appoint("Helpers", 0);
    join("plain");
  });

  it("can add ADMINISTRATOR to a lower role", async () => {
    await updateRole(db, serverId, helpers, "chief", {
      permissions: ADMINISTRATOR,
    });
    expect(stored(helpers).permissions).toBe(ADMINISTRATOR);
  });

  it("can create an ADMINISTRATOR role below their own", async () => {
    await expect(
      createRole(db, serverId, "chief", {
        name: "Deputies",
        permissions: ADMINISTRATOR,
      }),
    ).resolves.toMatchObject({ data: { position: 1 } });
    expect(stored(chiefs).position).toBe(3);
  });

  it("can assign a lower ADMINISTRATOR role", async () => {
    await updateRole(db, serverId, helpers, "owner", {
      permissions: ADMINISTRATOR,
    });

    const assigned = await updateMemberRoles(db, serverId, "plain", "chief", [
      helpers,
    ]);
    expect(assigned.roles.map((role) => role.id)).toContain(helpers);
  });

  it("is still bound by role order", async () => {
    for (const roleId of [chiefs, ownerRoleId()]) {
      await expect(
        updateRole(db, serverId, roleId, "chief", { name: "Mine" }),
      ).rejects.toHaveProperty("status", 403);
      await expect(
        updateMemberRoles(db, serverId, "plain", "chief", [roleId]),
      ).rejects.toHaveProperty("status", 403);
    }
    await expect(
      updateRole(db, serverId, helpers, "chief", {
        position: stored(chiefs).position,
      }),
    ).rejects.toHaveProperty("status", 403);
  });
});

describe("moving a role", () => {
  let lower: string;
  let own: string;

  beforeEach(async () => {
    own = await appoint("Leads", PERMISSIONS.MANAGE_ROLES, "lead");
    lower = await appoint("Greeters", 0);
  });

  it("does not let a non-owner move a role to or above their own", async () => {
    for (const [roleId, position] of [
      [lower, stored(own).position],
      [lower, stored(own).position + 5],
      [own, 1],
      [ownerRoleId(), 1],
    ] as const) {
      await expect(
        updateRole(db, serverId, roleId, "lead", { position }),
      ).rejects.toHaveProperty("status", 403);
    }
  });

  it("keeps custom roles above @everyone, for the owner too", async () => {
    for (const actor of ["lead", "owner"]) {
      for (const position of [0, -1]) {
        await expect(
          updateRole(db, serverId, lower, actor, { position }),
        ).rejects.toHaveProperty("status", 400);
      }
    }
    expect(stored(lower).position).toBe(1);
  });

  it("keeps @everyone at 0", async () => {
    for (const actor of ["lead", "owner"]) {
      for (const position of [1, -1]) {
        await expect(
          updateRole(db, serverId, everyoneRoleId(), actor, { position }),
        ).rejects.toHaveProperty("status", 400);
      }
    }
    await updateRole(db, serverId, everyoneRoleId(), "owner", { position: 0 });
    expect(stored(everyoneRoleId()).position).toBe(0);
  });
});

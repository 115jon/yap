// Who may change which channel permission override, through the route on real
// SQLite with the full schema, and what a stored override can grant.

import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  userId: "owner",
  db: undefined as unknown,
}));

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => {} }));
vi.mock("@/lib/api-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-helpers")>()),
  requireAuth: async () => ({ userId: session.userId }),
  getDB: () => session.db,
}));
vi.mock("@/services/service-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/service-helpers")>()),
  executeBroadcast: async () => {},
}));

import {
  resolveChannelAccess,
  resolveChannelAccessForUsers,
  visibleChannelIds,
} from "@/lib/channel-access";
import { SEND_GUARD_WITH } from "@/lib/channel-send-guard";
import { PERMISSIONS } from "@/lib/permissions";
import { getUserChannelPermissionsForDb } from "@/lib/require-permission";
import { Route } from "@/routes/api/channels/$id/permissions/$targetId";
import { createRole, updateMemberRoles } from "@/services/role.service";
import { createServer } from "@/services/server.service";
import { openSqliteD1, type SqliteDatabase } from "@/test/sqlite-d1";
import type { D1Database } from "@cloudflare/workers-types";
import schema from "../../../../d1_schema.sql?raw";

const {
  ADMINISTRATOR,
  ADD_REACTIONS,
  MANAGE_CHANNELS,
  MANAGE_MESSAGES,
  SEND_MESSAGES,
  VIEW_CHANNELS,
} = PERMISSIONS;

let sqlite: SqliteDatabase;
let db: D1Database;
let serverId: string;
let channelId: string;
/** Role ids by name; highest first: Owner, Chiefs, Senior, Mods, Team. */
let role: Record<string, string>;

function addUser(id: string) {
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, '2026-01-01')",
    )
    .run(id, id, id);
}

function join(userId: string) {
  addUser(userId);
  sqlite
    .prepare(
      "INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?, ?, '2026-01-02')",
    )
    .run(serverId, userId);
  sqlite
    .prepare(
      "INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)",
    )
    .run(serverId, userId, role["@everyone"]);
}

async function appoint(name: string, permissions: number, ...users: string[]) {
  const { data } = await createRole(db, serverId, "owner", {
    name,
    permissions,
  });
  role[name] = data.id;
  for (const userId of users) {
    join(userId);
    await updateMemberRoles(db, serverId, userId, "owner", [data.id]);
  }
}

function seed(targetId: string, type: "role" | "user", allow = 0, deny = 0) {
  sqlite
    .prepare(
      "INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(crypto.randomUUID(), channelId, targetId, type, allow, deny);
}

function stored(targetId: string) {
  const row = sqlite
    .prepare(
      "SELECT allow, deny FROM channel_permission_overrides WHERE channel_id = ? AND target_id = ?",
    )
    .get(channelId, targetId) as { allow: number; deny: number } | undefined;
  return row ? { allow: row.allow, deny: row.deny } : null;
}

async function call(
  method: "PUT" | "DELETE",
  actor: string,
  targetId: string,
  body?: unknown,
): Promise<number> {
  session.userId = actor;
  const handlers = (Route.options as any).server.handlers;
  const response: Response = await handlers[method]({
    request: new Request("https://meet.test/override", {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { id: channelId, targetId },
  });
  return response.status;
}

function put(
  actor: string,
  targetId: string,
  type: "role" | "user",
  allow = 0,
  deny = 0,
) {
  return call("PUT", actor, targetId, { target_type: type, allow, deny });
}

beforeEach(async () => {
  ({ sqlite, db } = openSqliteD1(schema));
  session.db = db;
  addUser("owner");
  serverId = (await createServer(db, "owner", { name: "Server" })).server.id;
  channelId = (
    sqlite
      .prepare(
        "SELECT id FROM channels WHERE server_id = ? AND channel_type = 'text'",
      )
      .get(serverId) as { id: string }
  ).id;
  role = Object.fromEntries(
    (
      sqlite
        .prepare("SELECT id, name FROM roles WHERE server_id = ?")
        .all(serverId) as Array<{ id: string; name: string }>
    ).map((row) => [row.name, row.id]),
  );
  // Each new role goes just above @everyone, so create from the top down.
  await appoint("Chiefs", ADMINISTRATOR, "chief");
  await appoint("Senior", 0, "senior");
  await appoint("Mods", MANAGE_CHANNELS, "mod", "peer");
  await appoint("Team", 0);
  join("plain");
});

describe("the bits a channel manager may change", () => {
  it("cannot allow a permission they lack", async () => {
    expect(await put("mod", role.Team, "role", MANAGE_MESSAGES)).toBe(403);
    expect(stored(role.Team)).toBeNull();
  });

  it("cannot deny a permission they lack", async () => {
    expect(await put("mod", role.Team, "role", 0, MANAGE_MESSAGES)).toBe(403);
    expect(stored(role.Team)).toBeNull();
  });

  it("cannot clear a stored permission they lack", async () => {
    seed(role.Team, "role", 0, MANAGE_MESSAGES);

    expect(await put("mod", role.Team, "role")).toBe(403);
    expect(stored(role.Team)).toEqual({ allow: 0, deny: MANAGE_MESSAGES });
  });

  it("can save an override that keeps permissions they lack", async () => {
    seed(role.Team, "role", MANAGE_MESSAGES, 0);

    expect(
      await put(
        "mod",
        role.Team,
        "role",
        MANAGE_MESSAGES,
        SEND_MESSAGES | ADD_REACTIONS,
      ),
    ).toBe(200);
    expect(stored(role.Team)).toEqual({
      allow: MANAGE_MESSAGES,
      deny: SEND_MESSAGES | ADD_REACTIONS,
    });
  });

  it("cannot remove an override with a permission they lack", async () => {
    seed(role.Team, "role", 0, MANAGE_MESSAGES);

    expect(await call("DELETE", "mod", role.Team)).toBe(403);
    expect(stored(role.Team)).not.toBeNull();
  });

  it("can remove an override with permissions they hold", async () => {
    seed(role.Team, "role", SEND_MESSAGES, ADD_REACTIONS);

    expect(await call("DELETE", "mod", role.Team)).toBe(200);
    expect(stored(role.Team)).toBeNull();
  });

  it("counts what the channel's overrides take from them", async () => {
    seed("mod", "user", 0, SEND_MESSAGES);

    expect(await put("mod", role.Team, "role", SEND_MESSAGES)).toBe(403);
  });

  it("counts what the channel's overrides give them", async () => {
    seed("mod", "user", MANAGE_MESSAGES, 0);

    expect(await put("mod", role.Team, "role", MANAGE_MESSAGES)).toBe(200);
  });
});

describe("bits no override may gain", () => {
  it("refuses a new ADMINISTRATOR bit, even from the owner", async () => {
    expect(await put("owner", role.Team, "role", ADMINISTRATOR)).toBe(400);
    expect(await put("owner", role.Team, "role", 0, ADMINISTRATOR)).toBe(400);
    expect(stored(role.Team)).toBeNull();
  });

  it("refuses a new bit that is not a channel permission", async () => {
    expect(await put("owner", role.Team, "role", 1 << 25)).toBe(400);
    expect(await put("owner", role.Team, "role", PERMISSIONS.BAN_MEMBERS)).toBe(
      400,
    );
    expect(stored(role.Team)).toBeNull();
  });

  it("keeps and clears such bits already stored", async () => {
    seed(role.Team, "role", ADMINISTRATOR, 0);

    expect(
      await put("mod", role.Team, "role", ADMINISTRATOR, SEND_MESSAGES),
    ).toBe(200);
    expect(await call("DELETE", "mod", role.Team)).toBe(200);
  });

  it.each([-1, 1.5, 2 ** 32])("refuses %s as a bitfield", async (value) => {
    expect(await put("owner", role.Team, "role", value)).toBe(400);
    expect(await put("owner", role.Team, "role", 0, value)).toBe(400);
    expect(stored(role.Team)).toBeNull();
  });
});

describe("whose override a channel manager may change", () => {
  it.each(["Chiefs", "Senior", "Mods"])(
    "can change the %s role, at or above their own, with a permission they hold",
    async (name) => {
      expect(await put("mod", role[name], "role", SEND_MESSAGES)).toBe(200);
      expect(await call("DELETE", "mod", role[name])).toBe(200);
      expect(stored(role[name])).toBeNull();
    },
  );

  it("can change a role tied with their own top role", async () => {
    sqlite
      .prepare(
        "UPDATE roles SET position = (SELECT position FROM roles WHERE id = ?) WHERE id = ?",
      )
      .run(role.Mods, role.Team);

    expect(await put("mod", role.Team, "role", 0, SEND_MESSAGES)).toBe(200);
  });

  it("can change a lower role and @everyone", async () => {
    expect(await put("mod", role.Team, "role", VIEW_CHANNELS)).toBe(200);
    expect(await put("mod", role["@everyone"], "role", 0, VIEW_CHANNELS)).toBe(
      200,
    );
  });

  it("can change @everyone when that is their own top role", async () => {
    seed("plain", "user", MANAGE_CHANNELS, 0);

    expect(
      await put("plain", role["@everyone"], "role", 0, SEND_MESSAGES),
    ).toBe(200);
  });

  it.each(["mod", "peer", "senior"])(
    "can change %s, not below them, with a permission they hold",
    async (target) => {
      expect(await put("mod", target, "user", SEND_MESSAGES)).toBe(200);
      expect(await call("DELETE", "mod", target)).toBe(200);
      expect(stored(target)).toBeNull();
    },
  );

  it.each([
    ["role", "Senior"],
    ["user", "senior"],
  ] as const)(
    "cannot change a higher %s with a permission they lack",
    async (type, name) => {
      const target = type === "role" ? role[name] : name;

      expect(await put("mod", target, type, 0, MANAGE_MESSAGES)).toBe(403);
      seed(target, type, 0, MANAGE_MESSAGES);
      expect(await call("DELETE", "mod", target)).toBe(403);
      expect(stored(target)).toEqual({ allow: 0, deny: MANAGE_MESSAGES });
    },
  );

  it.each(["role", "user"] as const)(
    "can hide the channel from @everyone once their own %s is allowed View, and undo it",
    async (type) => {
      const own = type === "role" ? role.Mods : "mod";
      const everyone = role["@everyone"];

      expect(await put("mod", own, type, VIEW_CHANNELS)).toBe(200);
      expect(await put("mod", everyone, "role", 0, VIEW_CHANNELS)).toBe(200);
      expect(await resolveChannelAccess(db, "mod", channelId)).not.toBeNull();
      expect(await resolveChannelAccess(db, "plain", channelId)).toBeNull();

      expect(await put("mod", everyone, "role")).toBe(200);
      expect(await resolveChannelAccess(db, "plain", channelId)).not.toBeNull();
    },
  );

  it("can change a member below them", async () => {
    expect(await put("mod", "plain", "user", 0, SEND_MESSAGES)).toBe(200);
    expect(await call("DELETE", "mod", "plain")).toBe(200);
  });

  it.each(["mod", "chief"])("does not let %s target the owner", async (who) => {
    expect(await put(who, "owner", "user", 0, SEND_MESSAGES)).toBe(403);
    seed("owner", "user", SEND_MESSAGES, 0);
    expect(await call("DELETE", who, "owner")).toBe(403);
    expect(stored("owner")).toEqual({ allow: SEND_MESSAGES, deny: 0 });
  });

  it("knows the owner without the Owner role", async () => {
    await updateMemberRoles(db, serverId, "owner", "owner", []);

    expect(await put("mod", "owner", "user", 0, SEND_MESSAGES)).toBe(403);
  });

  it("lets the owner change any override", async () => {
    expect(await put("owner", "owner", "user", MANAGE_MESSAGES)).toBe(200);
    expect(await put("owner", role.Chiefs, "role", 0, SEND_MESSAGES)).toBe(200);
  });

  it("lets an administrator past held permissions", async () => {
    sqlite
      .prepare("UPDATE roles SET permissions = ? WHERE id = ?")
      .run(ADMINISTRATOR, role.Team);
    join("deputy");
    await updateMemberRoles(db, serverId, "deputy", "owner", [role.Team]);

    expect(await put("deputy", role.Senior, "role", MANAGE_MESSAGES)).toBe(200);
  });

  it("does not count an override's ADMINISTRATOR as an exemption", async () => {
    seed("mod", "user", ADMINISTRATOR, 0);

    expect(await put("mod", role.Senior, "role", MANAGE_MESSAGES)).toBe(403);
    expect(stored(role.Senior)).toBeNull();
  });
});

describe.each(["role", "user"] as const)(
  "a permission their own %s override denies them",
  (type) => {
    const own = () => (type === "role" ? role.Mods : "mod");

    beforeEach(() => seed(own(), type, 0, SEND_MESSAGES));

    it.each([
      ["their own override", () => put("mod", "mod", "user", SEND_MESSAGES)],
      ["their own role", () => put("mod", role.Mods, "role", SEND_MESSAGES)],
      ["@everyone", () => put("mod", role["@everyone"], "role", SEND_MESSAGES)],
      ["clearing the denial", () => put("mod", own(), type)],
      ["removing the denial", () => call("DELETE", "mod", own())],
    ])("is not given back through %s", async (_way, attempt) => {
      expect(await attempt()).toBe(403);
      expect(stored(own())).toEqual({ allow: 0, deny: SEND_MESSAGES });
      const held = await getUserChannelPermissionsForDb(
        db,
        serverId,
        channelId,
        "mod",
      );
      expect(held! & SEND_MESSAGES).toBe(0);
    });
  },
);

describe("getting round the held permissions", () => {
  it("cannot be done by naming another target type", async () => {
    seed("plain", "user", 0, MANAGE_MESSAGES);
    seed(role.Team, "role", 0, MANAGE_MESSAGES);
    seed("owner", "user", SEND_MESSAGES, 0);

    expect(await put("mod", "plain", "role")).toBe(404);
    expect(await put("mod", role.Team, "user")).toBe(404);
    expect(await put("mod", "owner", "role")).toBe(404);
    expect(stored("plain")).toEqual({ allow: 0, deny: MANAGE_MESSAGES });
    expect(stored(role.Team)).toEqual({ allow: 0, deny: MANAGE_MESSAGES });
    expect(stored("owner")).toEqual({ allow: SEND_MESSAGES, deny: 0 });
  });

  it("checks against the stored row whatever type it was saved as", async () => {
    seed(role.Team, "user", 0, MANAGE_MESSAGES);

    expect(await put("mod", role.Team, "role")).toBe(403);
    expect(stored(role.Team)).toEqual({ allow: 0, deny: MANAGE_MESSAGES });
  });

  it("cannot be done by removing an override and saving it again", async () => {
    seed(role.Team, "role", 0, MANAGE_MESSAGES);
    seed(role.Senior, "role", 0, SEND_MESSAGES);

    expect(await call("DELETE", "mod", role.Team)).toBe(403);
    expect(await put("mod", role.Team, "role")).toBe(403);
    expect(await call("DELETE", "mod", role.Senior)).toBe(200);
    expect(await put("mod", role.Senior, "role", MANAGE_MESSAGES)).toBe(403);
    expect(stored(role.Team)).toEqual({ allow: 0, deny: MANAGE_MESSAGES });
    expect(stored(role.Senior)).toBeNull();
  });
});

describe("override targets", () => {
  it("must be a role or a member of this server", async () => {
    const other = (await createServer(db, "owner", { name: "Other" })).server;
    const foreign = sqlite
      .prepare("SELECT id FROM roles WHERE server_id = ? AND is_default = 1")
      .get(other.id) as { id: string };
    addUser("stranger");

    expect(await put("owner", foreign.id, "role", VIEW_CHANNELS)).toBe(404);
    expect(await put("owner", "missing", "role", VIEW_CHANNELS)).toBe(404);
    expect(await put("owner", "stranger", "user", VIEW_CHANNELS)).toBe(404);
    expect(await put("owner", role.Team, "user", VIEW_CHANNELS)).toBe(404);
  });

  it("can be removed after the member has left", async () => {
    addUser("gone");
    seed("gone", "user", SEND_MESSAGES, 0);

    expect(await put("mod", "gone", "user")).toBe(404);
    expect(await call("DELETE", "mod", "gone")).toBe(200);
    expect(stored("gone")).toBeNull();
  });

  it("still needs the permissions of a departed member's override", async () => {
    addUser("gone");
    seed("gone", "user", 0, MANAGE_MESSAGES);

    expect(await call("DELETE", "mod", "gone")).toBe(403);
  });

  it("answers a removal of nothing", async () => {
    expect(await call("DELETE", "mod", role.Team)).toBe(200);
  });
});

describe("a stored ADMINISTRATOR override bit", () => {
  async function inChannel(userId: string) {
    const batch = await resolveChannelAccessForUsers(db, channelId, [userId]);
    const guard = sqlite
      .prepare(`${SEND_GUARD_WITH} SELECT ok FROM guard`)
      .all(channelId, userId);
    return {
      single: await getUserChannelPermissionsForDb(
        db,
        serverId,
        channelId,
        userId,
      ),
      access: await resolveChannelAccess(db, userId, channelId),
      batched: batch.get(userId),
      listed: (await visibleChannelIds(db, userId, [channelId])).size,
      mayWrite: guard.length,
    };
  }

  it.each(["@everyone", "Mods", "user"])(
    "grants nothing from the %s override",
    async (layer) => {
      seed(role["@everyone"], "role", 0, VIEW_CHANNELS | SEND_MESSAGES);
      if (layer === "user") seed("mod", "user", ADMINISTRATOR, 0);
      else if (layer === "Mods") seed(role.Mods, "role", ADMINISTRATOR, 0);
      else {
        sqlite
          .prepare(
            "UPDATE channel_permission_overrides SET allow = ? WHERE target_id = ?",
          )
          .run(ADMINISTRATOR, role["@everyone"]);
      }

      const result = await inChannel("mod");
      expect(result.single! & ADMINISTRATOR).toBe(0);
      expect(result.access).toBeNull();
      expect(result.batched?.kind).toBe("denied");
      expect(result.listed).toBe(0);
      expect(result.mayWrite).toBe(0);
    },
  );

  it("does not lift a send denial", async () => {
    seed("plain", "user", ADMINISTRATOR, SEND_MESSAGES);

    const result = await inChannel("plain");
    expect(result.access!.permissions! & ADMINISTRATOR).toBe(0);
    expect(result.mayWrite).toBe(0);
  });

  it("leaves a role's ADMINISTRATOR as it was", async () => {
    seed("chief", "user", 0, VIEW_CHANNELS | SEND_MESSAGES);

    const result = await inChannel("chief");
    expect(result.single! & ADMINISTRATOR).toBe(ADMINISTRATOR);
    expect(result.batched?.kind).toBe("allowed");
    expect(result.listed).toBe(1);
    expect(result.mayWrite).toBe(1);
  });
});

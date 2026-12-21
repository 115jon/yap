import {
  calculatePermissions,
  hasPermission,
  PERMISSIONS,
} from "@/lib/permissions";
import {
  resolveVisibleChannelPermissions,
  type ChannelVisibilityOverride,
  type ChannelVisibilityRole,
} from "@/lib/channel-visibility";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
} from "@cloudflare/workers-types";

export interface ChannelAccess {
  channelId: string;
  channelType: string;
  serverId: string | null;
  permissions: number | null;
}

export type BatchedChannelAccessDecision =
  | { kind: "allowed"; permissions: number | null }
  | { kind: "denied"; permissions: number | null }
  | { kind: "error" };

interface BatchChannel {
  id: string;
  server_id: string | null;
  channel_type: string;
}

interface BatchServerAccessRow {
  user_id: string;
  role_id: string;
  role_permissions: number;
  role_position: number;
  role_is_default: number;
  override_target_id: string | null;
  override_target_type: string | null;
  override_allow: number | null;
  override_deny: number | null;
}

interface BatchRole {
  id: string;
  permissions: number;
  is_default: number;
}

interface BatchOverride {
  target_id: string;
  target_type: "role" | "user";
  allow: number;
  deny: number;
}

interface BatchUserState {
  roles: BatchRole[];
  overrides: Map<string, BatchOverride>;
}

const DM_USER_IDS_PER_CHUNK = 99;
const SERVER_USER_IDS_PER_CHUNK = 98;

export async function resolveChannelAccessForUsers(
  db: D1Database,
  channelId: string,
  userIds: readonly string[],
): Promise<ReadonlyMap<string, BatchedChannelAccessDecision>> {
  const uniqueUserIds = [
    ...new Set(userIds.map((userId) => userId.trim()).filter(Boolean)),
  ];
  if (uniqueUserIds.length === 0) return new Map();

  const decisions = new Map<string, BatchedChannelAccessDecision>();
  for (const userId of uniqueUserIds) {
    decisions.set(userId, { kind: "denied", permissions: null });
  }

  let channel: BatchChannel | null;
  try {
    channel = await db
      .prepare(
        "SELECT id, server_id, channel_type FROM channels WHERE id = ? LIMIT 1",
      )
      .bind(channelId)
      .first<BatchChannel>();
  } catch {
    for (const userId of uniqueUserIds) {
      decisions.set(userId, { kind: "error" });
    }
    return decisions;
  }

  if (!channel) return decisions;

  if (channel.channel_type === "dm" || channel.server_id === null) {
    for (
      let offset = 0;
      offset < uniqueUserIds.length;
      offset += DM_USER_IDS_PER_CHUNK
    ) {
      const chunk = uniqueUserIds.slice(offset, offset + DM_USER_IDS_PER_CHUNK);
      const placeholders = chunk.map(() => "?").join(",");

      try {
        const { results } = await db
          .prepare(
            `SELECT user_id
             FROM dm_recipients
             WHERE channel_id = ? AND user_id IN (${placeholders})`,
          )
          .bind(channelId, ...chunk)
          .all<{ user_id: string }>();

        for (const row of results ?? []) {
          if (typeof row.user_id !== "string") continue;
          if (!decisions.has(row.user_id)) continue;
          decisions.set(row.user_id, { kind: "allowed", permissions: null });
        }
      } catch {
        for (const userId of chunk) {
          decisions.set(userId, { kind: "error" });
        }
      }
    }
    return decisions;
  }

  for (
    let offset = 0;
    offset < uniqueUserIds.length;
    offset += SERVER_USER_IDS_PER_CHUNK
  ) {
    const chunk = uniqueUserIds.slice(
      offset,
      offset + SERVER_USER_IDS_PER_CHUNK,
    );
    const placeholders = chunk.map(() => "?").join(",");

    let rows: BatchServerAccessRow[];
    try {
      const result = await db
        .prepare(
          `SELECT
             sm.user_id AS user_id,
             r.id AS role_id,
             r.permissions AS role_permissions,
             r.position AS role_position,
             r.is_default AS role_is_default,
             co.target_id AS override_target_id,
             co.target_type AS override_target_type,
             co.allow AS override_allow,
             co.deny AS override_deny
           FROM server_members AS sm
           JOIN member_roles AS mr
             ON mr.server_id = sm.server_id
            AND mr.user_id = sm.user_id
           JOIN roles AS r ON r.id = mr.role_id
           LEFT JOIN channel_permission_overrides AS co
             ON co.channel_id = ?
            AND (
              (co.target_type = 'user' AND co.target_id = sm.user_id) OR
              (co.target_type = 'role' AND co.target_id = mr.role_id)
            )
           WHERE sm.server_id = ?
             AND sm.user_id IN (${placeholders})`,
        )
        .bind(channel.id, channel.server_id, ...chunk)
        .all<BatchServerAccessRow>();
      rows = result.results ?? [];
    } catch {
      for (const userId of chunk) {
        decisions.set(userId, { kind: "error" });
      }
      continue;
    }

    const users = new Map<string, BatchUserState>();
    for (const row of rows) {
      if (!isBatchServerAccessRow(row) || !decisions.has(row.user_id)) {
        continue;
      }

      let user = users.get(row.user_id);
      if (!user) {
        user = { roles: [], overrides: new Map() };
        users.set(row.user_id, user);
      }
      user.roles.push({
        id: row.role_id,
        permissions: row.role_permissions,
        is_default: row.role_is_default,
      });

      if (
        row.override_target_id !== null &&
        row.override_target_type !== null
      ) {
        if (row.override_allow === null || row.override_deny === null) {
          continue;
        }
        user.overrides.set(
          `${row.override_target_type}:${row.override_target_id}`,
          {
            target_id: row.override_target_id,
            target_type: row.override_target_type,
            allow: row.override_allow,
            deny: row.override_deny,
          },
        );
      }
    }

    for (const userId of chunk) {
      const user = users.get(userId);
      if (!user || user.roles.length === 0) continue;

      let basePermissions = 0;
      let everyoneRoleId: string | null = null;
      for (const role of user.roles) {
        basePermissions |= role.permissions;
        if (role.is_default === 1) everyoneRoleId = role.id;
      }

      if (hasPermission(basePermissions, PERMISSIONS.ADMINISTRATOR)) {
        decisions.set(userId, {
          kind: "allowed",
          permissions: basePermissions,
        });
        continue;
      }

      let finalPermissions = basePermissions;
      const everyoneOverride = everyoneRoleId
        ? user.overrides.get(`role:${everyoneRoleId}`)
        : undefined;
      if (everyoneOverride) {
        finalPermissions &= ~everyoneOverride.deny;
        finalPermissions |= everyoneOverride.allow;
      }

      let roleDenies = 0;
      let roleAllows = 0;
      for (const override of user.overrides.values()) {
        if (
          override.target_type === "role" &&
          override.target_id !== everyoneRoleId
        ) {
          roleDenies |= override.deny;
          roleAllows |= override.allow;
        }
      }
      finalPermissions &= ~roleDenies;
      finalPermissions |= roleAllows;

      const userOverride = user.overrides.get(`user:${userId}`);
      if (userOverride) {
        finalPermissions &= ~userOverride.deny;
        finalPermissions |= userOverride.allow;
      }

      // Only a role makes an administrator, never an override.
      finalPermissions &= ~PERMISSIONS.ADMINISTRATOR;

      decisions.set(
        userId,
        hasPermission(finalPermissions, PERMISSIONS.VIEW_CHANNELS)
          ? { kind: "allowed", permissions: finalPermissions }
          : { kind: "denied", permissions: finalPermissions },
      );
    }
  }

  return decisions;
}

function isBatchServerAccessRow(
  row: BatchServerAccessRow,
): row is BatchServerAccessRow & {
  override_target_id: string | null;
  override_target_type: "role" | "user" | null;
  override_allow: number | null;
  override_deny: number | null;
} {
  return (
    typeof row.user_id === "string" &&
    typeof row.role_id === "string" &&
    typeof row.role_permissions === "number" &&
    typeof row.role_position === "number" &&
    typeof row.role_is_default === "number" &&
    (row.override_target_id === null ||
      typeof row.override_target_id === "string") &&
    (row.override_target_type === null ||
      row.override_target_type === "role" ||
      row.override_target_type === "user") &&
    (row.override_allow === null || typeof row.override_allow === "number") &&
    (row.override_deny === null || typeof row.override_deny === "number")
  );
}

/**
 * The four statements `resolveChannelAccess` runs (the channel row, the DM
 * membership, the member's roles in the channel's server, and the channel
 * overrides that apply to the user or to those roles), for a caller that adds
 * them to a batch of its own; `parseChannelAccess` reads their results.
 */
export function channelAccessStatements(
  db: D1Database,
  userId: string,
  channelId: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        "SELECT id, server_id, channel_type FROM channels WHERE id = ? LIMIT 1",
      )
      .bind(channelId),
    db
      .prepare(
        "SELECT 1 AS present FROM dm_recipients WHERE channel_id = ? AND user_id = ? LIMIT 1",
      )
      .bind(channelId, userId),
    // Roles through server_members: no membership, no roles, nothing.
    db
      .prepare(
        `SELECT r.id AS id, r.permissions AS permissions, r.is_default AS is_default
               FROM channels c
               JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = ?
               JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
               JOIN roles r ON r.id = mr.role_id
              WHERE c.id = ?`,
      )
      .bind(userId, channelId),
    db
      .prepare(
        `SELECT co.channel_id AS channel_id, co.target_id AS target_id,
                    co.target_type AS target_type, co.allow AS allow, co.deny AS deny
               FROM channel_permission_overrides co
              WHERE co.channel_id = ?
                AND (
                  (co.target_type = 'user' AND co.target_id = ?) OR
                  (co.target_type = 'role' AND co.target_id IN (
                    SELECT mr.role_id
                      FROM channels c
                      JOIN member_roles mr ON mr.server_id = c.server_id AND mr.user_id = ?
                     WHERE c.id = ?
                  ))
                )`,
      )
      .bind(channelId, userId, userId, channelId),
  ];
}

/** What `channelAccessStatements` found, from their batch results. */
export function parseChannelAccess(
  results: ReadonlyArray<D1Result<unknown>>,
  userId: string,
): ChannelAccess | null {
  const [channelResult, dmResult, rolesResult, overridesResult] = results;

  const channel = (channelResult?.results?.[0] ?? null) as BatchChannel | null;
  if (!channel) return null;

  if (channel.channel_type === "dm" || channel.server_id === null) {
    return (dmResult?.results?.length ?? 0) > 0
      ? {
          channelId: channel.id,
          channelType: channel.channel_type,
          serverId: null,
          permissions: null,
        }
      : null;
  }

  const roles = ((rolesResult?.results ?? []) as ChannelVisibilityRole[]).map(
    (role) => ({
      id: role.id,
      permissions: Number(role.permissions ?? 0),
      is_default: role.is_default,
    }),
  );
  const overrides = (
    (overridesResult?.results ?? []) as ChannelVisibilityOverride[]
  ).map((override) => ({
    ...override,
    allow: Number(override.allow ?? 0),
    deny: Number(override.deny ?? 0),
  }));

  // No roles is not a member; no VIEW_CHANNELS leaves the channel out.
  const permissions = resolveVisibleChannelPermissions(
    [{ id: channel.id }],
    userId,
    roles,
    overrides,
  )[channel.id];
  if (permissions === undefined) return null;

  return {
    channelId: channel.id,
    channelType: channel.channel_type,
    serverId: channel.server_id,
    permissions,
  };
}

/**
 * What one user may do in one channel, in ONE D1 round trip: a single batch
 * of four statements keyed only by `channelId` and `userId` (the channel row,
 * the DM membership, the member's roles in the channel's server, and the
 * channel overrides that apply to the user or to those roles). Nothing in JS
 * feeds one statement from another's result.
 *
 * `permissions` is the user's final bitfield in the channel (null for DMs);
 * callers that also need a permission check use it instead of recomputing.
 */
export async function resolveChannelAccess(
  db: D1Database,
  userId: string,
  channelId: string,
): Promise<ChannelAccess | null> {
  try {
    return parseChannelAccess(
      await db.batch(channelAccessStatements(db, userId, channelId)),
      userId,
    );
  } catch {
    return null;
  }
}

/**
 * Which of `channelIds` one user can read now: a DM they are in, or a
 * server channel of a server they are a member of whose permissions give
 * them VIEW_CHANNELS. One batch of four statements whatever the count (the
 * ids go in as one JSON array). A D1 error is thrown, not read as "none".
 */
export async function visibleChannelIds(
  db: D1Database,
  userId: string,
  channelIds: readonly string[],
): Promise<Set<string>> {
  const visible = new Set<string>();
  const ids = [...new Set(channelIds.filter(Boolean))];
  if (ids.length === 0) return visible;
  const json = JSON.stringify(ids);
  const IDS = "(SELECT value FROM json_each(?))";

  const [channels, dms, roles, overrides] = await db.batch([
    db
      .prepare(
        `SELECT id, server_id, channel_type FROM channels WHERE id IN ${IDS}`,
      )
      .bind(json),
    db
      .prepare(
        `SELECT channel_id FROM dm_recipients
          WHERE user_id = ? AND channel_id IN ${IDS}`,
      )
      .bind(userId, json),
    // Roles through server_members: no membership, no roles, nothing.
    db
      .prepare(
        `SELECT sm.server_id AS server_id, r.id AS id,
                r.permissions AS permissions, r.is_default AS is_default
           FROM server_members sm
           JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
           JOIN roles r ON r.id = mr.role_id
          WHERE sm.user_id = ?
            AND sm.server_id IN (SELECT server_id FROM channels WHERE id IN ${IDS})`,
      )
      .bind(userId, json),
    db
      .prepare(
        `SELECT channel_id, target_id, target_type, allow, deny
           FROM channel_permission_overrides
          WHERE channel_id IN ${IDS}`,
      )
      .bind(json),
  ]);

  const dmMember = new Set(
    ((dms?.results ?? []) as { channel_id: string }[]).map(
      (row) => row.channel_id,
    ),
  );
  const rolesByServer = new Map<string, ChannelVisibilityRole[]>();
  for (const role of (roles?.results ?? []) as (ChannelVisibilityRole & {
    server_id: string;
  })[]) {
    const list = rolesByServer.get(role.server_id) ?? [];
    list.push({
      id: role.id,
      permissions: Number(role.permissions ?? 0),
      is_default: role.is_default,
    });
    rolesByServer.set(role.server_id, list);
  }
  const allOverrides = (
    (overrides?.results ?? []) as ChannelVisibilityOverride[]
  ).map((o) => ({
    ...o,
    allow: Number(o.allow ?? 0),
    deny: Number(o.deny ?? 0),
  }));

  const byServer = new Map<string, { id: string }[]>();
  for (const channel of (channels?.results ?? []) as BatchChannel[]) {
    if (channel.channel_type === "dm" || channel.server_id === null) {
      if (dmMember.has(channel.id)) visible.add(channel.id);
      continue;
    }
    const list = byServer.get(channel.server_id) ?? [];
    list.push({ id: channel.id });
    byServer.set(channel.server_id, list);
  }
  for (const [serverId, serverChannels] of byServer) {
    const memberRoles = rolesByServer.get(serverId);
    if (!memberRoles || memberRoles.length === 0) continue;
    const inServer = new Set(serverChannels.map((c) => c.id));
    const permitted = resolveVisibleChannelPermissions(
      serverChannels,
      userId,
      memberRoles,
      allOverrides.filter((o) => inServer.has(o.channel_id)),
    );
    for (const id of Object.keys(permitted)) visible.add(id);
  }

  return visible;
}

export function hasChannelPermission(
  access: ChannelAccess,
  permission: number,
): boolean {
  return (
    access.serverId === null ||
    (access.permissions !== null &&
      hasPermission(access.permissions, permission))
  );
}

// ── Server scope ───────────────────────────────────────────────────────────
// For checks that name a server rather than a channel (the voice room's
// soundboard catalog). Both fail closed: a D1 error reads as "no".

/** Whether the user is a member of the server. */
export async function isServerMember(
  db: D1Database,
  serverId: string,
  userId: string,
): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        "SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ? LIMIT 1",
      )
      .bind(serverId, userId)
      .first();
    return !!row;
  } catch {
    return false;
  }
}

/**
 * Whether the user's roles in the server grant `permission` (ADMINISTRATOR
 * grants all). Only roles of that server count; no roles grants nothing.
 */
export async function hasServerPermission(
  db: D1Database,
  serverId: string,
  userId: string,
  permission: number,
): Promise<boolean> {
  try {
    const { results } = await db
      .prepare(
        `SELECT r.permissions
           FROM member_roles mr
           JOIN roles r ON r.id = mr.role_id AND r.server_id = mr.server_id
          WHERE mr.server_id = ? AND mr.user_id = ?`,
      )
      .bind(serverId, userId)
      .all<{ permissions: number }>();
    const permissions = calculatePermissions(
      (results ?? []).map((row) => Number(row.permissions ?? 0)),
    );
    return hasPermission(permissions, permission);
  } catch {
    return false;
  }
}

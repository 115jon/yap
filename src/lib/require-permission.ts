import { getDB } from "@/lib/api-helpers";
import {
  resolveVisibleChannelPermissions,
  type ChannelVisibilityOverride,
  type ChannelVisibilityRole,
} from "@/lib/channel-visibility";
import {
  calculatePermissions,
  hasPermission,
  PERMISSIONS,
} from "@/lib/permissions";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
} from "@cloudflare/workers-types";

async function fetchServerMemberRoles(
  db: D1Database,
  serverId: string,
  userId: string,
): Promise<
  Array<{
    permissions: number;
    position: number;
    is_default: number;
    id: string;
  }>
> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.permissions, r.position, r.is_default
       FROM server_members sm
       JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
       JOIN roles r ON r.id = mr.role_id
       WHERE sm.server_id = ? AND sm.user_id = ?`,
    )
    .bind(serverId, userId)
    .all();

  return (results ?? []) as Array<{
    permissions: number;
    position: number;
    is_default: number;
    id: string;
  }>;
}

/**
 * Verify the user has a specific permission in a server.
 *
 * Combines all role-based permissions for the user via `member_roles + roles`,
 * then checks the requested bitmask flag.
 *
 * @returns `{ permissions: number }` on success, or a `NextResponse` (403) on failure.
 */
export async function requirePermission(
  serverId: string,
  userId: string,
  permission: number,
  errorMessage = "Insufficient permissions",
): Promise<{ permissions: number } | Response> {
  const roles = await fetchServerMemberRoles(getDB(), serverId, userId);
  const totalPerms =
    roles.length > 0
      ? calculatePermissions(roles.map((role) => role.permissions))
      : null;

  if (totalPerms === null || !hasPermission(totalPerms, permission)) {
    return Response.json({ error: errorMessage }, { status: 403 });
  }

  return { permissions: totalPerms };
}

/**
 * Get the combined permissions for a user in a server, without enforcing any
 * specific flag. Returns `null` if the user has no roles (not a member).
 */
export async function getUserPermissions(
  serverId: string,
  userId: string,
): Promise<number | null> {
  const roles = await fetchServerMemberRoles(getDB(), serverId, userId);
  return roles.length > 0
    ? calculatePermissions(roles.map((role) => role.permissions))
    : null;
}

export async function getUserChannelPermissionsForDb(
  db: D1Database,
  serverId: string,
  channelId: string,
  userId: string,
): Promise<number | null> {
  const userRoles = await fetchServerMemberRoles(db, serverId, userId);

  if (!userRoles || userRoles.length === 0) {
    return null; // Not a member
  }

  let basePermissions = 0;
  const roleIds: string[] = [];
  let everyoneRoleId: string | null = null;

  for (const role of userRoles) {
    basePermissions |= role.permissions as number;
    roleIds.push(role.id as string);
    if (role.is_default === 1) {
      everyoneRoleId = role.id as string;
    }
  }

  if (hasPermission(basePermissions, PERMISSIONS.ADMINISTRATOR)) {
    return basePermissions;
  }

  const placeholders = roleIds.map(() => "?").join(",");
  const queryParams = [channelId, userId, ...roleIds];

  const { results: overrides } = await db
    .prepare(
      `SELECT target_id, target_type, allow, deny
       FROM channel_permission_overrides
       WHERE channel_id = ?
         AND (
           (target_type = 'user' AND target_id = ?) OR
           (target_type = 'role' AND target_id IN (${placeholders}))
         )`,
    )
    .bind(...queryParams)
    .all();

  let finalPermissions = basePermissions;
  const everyoneOverride = overrides?.find(
    (override) =>
      override.target_type === "role" && override.target_id === everyoneRoleId,
  );
  const roleOverrides = overrides?.filter(
    (override) =>
      override.target_type === "role" && override.target_id !== everyoneRoleId,
  );
  const userOverride = overrides?.find(
    (override) =>
      override.target_type === "user" && override.target_id === userId,
  );

  if (everyoneOverride) {
    finalPermissions &= ~(everyoneOverride.deny as number);
    finalPermissions |= everyoneOverride.allow as number;
  }

  if (roleOverrides && roleOverrides.length > 0) {
    let roleDenies = 0;
    let roleAllows = 0;
    for (const roleOverride of roleOverrides) {
      roleDenies |= roleOverride.deny as number;
      roleAllows |= roleOverride.allow as number;
    }
    finalPermissions &= ~roleDenies;
    finalPermissions |= roleAllows;
  }

  if (userOverride) {
    finalPermissions &= ~(userOverride.deny as number);
    finalPermissions |= userOverride.allow as number;
  }

  // Only a role makes an administrator, never an override.
  return finalPermissions & ~PERMISSIONS.ADMINISTRATOR;
}

/**
 * Calculates a user's permissions for a specific channel, taking into account
 * role hierarchy and channel permission overrides.
 *
 * Evaluation order (matches Discord's logic):
 * 1. Server-wide Administrator -> Grants all permissions immediately.
 * 2. Base `@everyone` permissions in the server.
 * 3. Base role permissions in the server (summed).
 * 4. Apply Channel Overrides for `@everyone` role (deny then allow).
 * 5. Apply Channel Overrides for user's roles (summed deny then summed allow).
 * 6. Apply Channel Overrides for the specific user (deny then allow).
 */
export async function getUserChannelPermissions(
  serverId: string,
  channelId: string,
  userId: string,
): Promise<number | null> {
  return getUserChannelPermissionsForDb(getDB(), serverId, channelId, userId);
}

/**
 * Verify the user has a specific permission in a specific channel.
 */
export async function requireChannelPermission(
  serverId: string,
  channelId: string,
  userId: string,
  permission: number,
  errorMessage = "Insufficient channel permissions",
): Promise<{ permissions: number } | Response> {
  const totalPerms = await getUserChannelPermissions(
    serverId,
    channelId,
    userId,
  );

  if (totalPerms === null || !hasPermission(totalPerms, permission)) {
    return Response.json({ error: errorMessage }, { status: 403 });
  }

  return { permissions: totalPerms };
}

/**
 * What one user can see in one server, loaded in ONE D1 round trip (a single
 * batch of independent statements keyed by `serverId` and `userId`): whether
 * they are a member, their roles, and the channel overrides of the server
 * that apply to them or to those roles.
 */
export interface ServerVisibility {
  isMember: boolean;
  roles: ChannelVisibilityRole[];
  overrides: ChannelVisibilityOverride[];
}

/**
 * The three statements `loadServerVisibility` runs, for a caller that adds
 * them to a batch of its own; `parseServerVisibility` reads their results.
 */
export function serverVisibilityStatements(
  db: Pick<D1Database, "prepare" | "batch">,
  serverId: string,
  userId: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        "SELECT 1 AS present FROM server_members WHERE server_id = ? AND user_id = ? LIMIT 1",
      )
      .bind(serverId, userId),
    db
      .prepare(
        `SELECT r.id, r.permissions, r.position, r.is_default
         FROM server_members sm
         JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
         JOIN roles r ON r.id = mr.role_id
         WHERE sm.server_id = ? AND sm.user_id = ?`,
      )
      .bind(serverId, userId),
    db
      .prepare(
        `SELECT co.channel_id, co.target_id, co.target_type, co.allow, co.deny
         FROM channel_permission_overrides co
         JOIN channels c ON c.id = co.channel_id
         WHERE c.server_id = ?
           AND (
             (co.target_type = 'user' AND co.target_id = ?) OR
             (co.target_type = 'role' AND co.target_id IN (
               SELECT r.id
                 FROM server_members sm
                 JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
                 JOIN roles r ON r.id = mr.role_id
                WHERE sm.server_id = ? AND sm.user_id = ?
             ))
           )`,
      )
      .bind(serverId, userId, serverId, userId),
  ];
}

/** What `serverVisibilityStatements` found, from their batch results. */
export function parseServerVisibility(
  results: ReadonlyArray<D1Result<unknown>>,
): ServerVisibility {
  const [member, roles, overrides] = results;
  return {
    isMember: (member?.results?.length ?? 0) > 0,
    roles: (roles?.results ?? []) as unknown as ChannelVisibilityRole[],
    overrides: (overrides?.results ?? [])
      .map(toChannelVisibilityOverride)
      .filter(
        (override): override is ChannelVisibilityOverride => override !== null,
      ),
  };
}

export async function loadServerVisibility(
  db: Pick<D1Database, "prepare" | "batch">,
  serverId: string,
  userId: string,
): Promise<ServerVisibility> {
  return parseServerVisibility(
    await db.batch(serverVisibilityStatements(db, serverId, userId)),
  );
}

/**
 * Filters a list of channels, returning only those the user has VIEW_CHANNELS for.
 * Computes all channel overrides locally in one pass for performance.
 * Pass `visibility` when the caller already loaded it (`loadServerVisibility`);
 * otherwise it is loaded from `db` in one batch.
 */

export async function getVisibleChannels<T extends { id: string }>(
  serverId: string,
  userId: string,
  channels: T[],
  visibility?: ServerVisibility,
  db: Pick<D1Database, "prepare" | "batch"> = getDB(),
): Promise<T[]> {
  const { roles, overrides } =
    visibility ?? (await loadServerVisibility(db, serverId, userId));

  if (roles.length === 0) return [];

  const visiblePermissions = resolveVisibleChannelPermissions(
    channels,
    userId,
    roles,
    overrides,
  );

  return channels.reduce((acc: T[], channel) => {
    const permissions = visiblePermissions[channel.id];
    if (permissions === undefined) return acc;
    acc.push({ ...channel, permissions });
    return acc;
  }, []);
}

function toChannelVisibilityOverride(
  value: unknown,
): ChannelVisibilityOverride | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const candidate = Object.fromEntries(Object.entries(value));
  if (
    typeof candidate.channel_id === "string" &&
    typeof candidate.target_id === "string" &&
    typeof candidate.target_type === "string" &&
    typeof candidate.allow === "number" &&
    typeof candidate.deny === "number"
  ) {
    return {
      channel_id: candidate.channel_id,
      target_id: candidate.target_id,
      target_type: candidate.target_type,
      allow: candidate.allow,
      deny: candidate.deny,
    };
  }
  return null;
}

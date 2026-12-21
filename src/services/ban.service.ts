/**
 * Ban Service — pure business logic for server ban operations.
 *
 * All functions accept a D1Database, return plain objects, and throw ServiceError
 * for error cases. Side effects are returned declaratively.
 */

import { AuditLogAction } from "@/lib/audit-logger";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import type { D1Database } from "@cloudflare/workers-types";
import {
  assertCanRemoveMember,
  getActorPermsAndPosition,
} from "./member-authority";
import type { AuditLogDescriptor, BroadcastDescriptor } from "./server.service";

function hasBanPermission(totalPerms: number | null): boolean {
  if (!totalPerms) return false;
  return (
    hasPermission(totalPerms, PERMISSIONS.BAN_MEMBERS) ||
    hasPermission(totalPerms, PERMISSIONS.ADMINISTRATOR)
  );
}

function hasViewBanPermission(totalPerms: number | null): boolean {
  if (!totalPerms) return false;
  return (
    hasPermission(totalPerms, PERMISSIONS.BAN_MEMBERS) ||
    hasPermission(totalPerms, PERMISSIONS.MANAGE_SERVER) ||
    hasPermission(totalPerms, PERMISSIONS.ADMINISTRATOR)
  );
}

// ─── listBans ────────────────────────────────────────────────────────────────

export async function listBans(
  db: D1Database,
  serverId: string,
  actorId: string,
): Promise<Array<Record<string, unknown>>> {
  const actorPerms = await getActorPermsAndPosition(db, serverId, actorId);

  if (!hasViewBanPermission(actorPerms.total_perms)) {
    throw ServiceError.forbidden("Insufficient permissions");
  }

  const { results } = await db
    .prepare(
      // A ban outlives a purged account (migration 046): no users row, so
      // it lists as "Deleted user".
      `SELECT b.*, COALESCE(u.username, 'Deleted user') AS username, u.avatar_url,
              banner.username as banned_by_username
       FROM server_bans b
       LEFT JOIN users u ON u.id = b.user_id
       LEFT JOIN users banner ON banner.id = b.banned_by
       WHERE b.server_id = ?
       ORDER BY b.created_at DESC`,
    )
    .bind(serverId)
    .all();

  return results ?? [];
}

// ─── banUser ─────────────────────────────────────────────────────────────────

export interface BanUserInput {
  user_id: string;
  reason?: string | null;
}

export async function banUser(
  db: D1Database,
  serverId: string,
  actorId: string,
  input: BanUserInput,
): Promise<{
  broadcasts: BroadcastDescriptor[];
  auditLog: AuditLogDescriptor;
}> {
  const targetUserId = input.user_id;

  await assertCanRemoveMember(db, "ban", serverId, actorId, targetUserId);

  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO server_bans (server_id, user_id, reason, banned_by, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(serverId, targetUserId, input.reason ?? null, actorId, now),
    db
      .prepare(`DELETE FROM server_members WHERE server_id = ? AND user_id = ?`)
      .bind(serverId, targetUserId),
    db
      .prepare(`DELETE FROM member_roles WHERE server_id = ? AND user_id = ?`)
      .bind(serverId, targetUserId),
  ]);

  return {
    broadcasts: [
      {
        type: "server",
        target: serverId,
        event: "GUILD_MEMBER_REMOVE",
        data: {
          server_id: serverId,
          user_id: targetUserId,
          banned: true,
        },
      },
      {
        type: "user",
        target: targetUserId,
        event: "GUILD_MEMBER_REMOVE",
        data: {
          server_id: serverId,
          user_id: targetUserId,
          banned: true,
        },
      },
    ],
    auditLog: {
      serverId,
      actorId,
      actionType: AuditLogAction.MEMBER_BAN,
      targetId: targetUserId,
      reason: input.reason ?? null,
    },
  };
}

// ─── unbanUser ───────────────────────────────────────────────────────────────

export async function unbanUser(
  db: D1Database,
  serverId: string,
  actorId: string,
  targetUserId: string,
): Promise<{
  auditLog: AuditLogDescriptor;
}> {
  const actorPerms = await getActorPermsAndPosition(db, serverId, actorId);

  if (!hasBanPermission(actorPerms.total_perms)) {
    throw ServiceError.forbidden("Insufficient permissions");
  }

  await db
    .prepare(`DELETE FROM server_bans WHERE server_id = ? AND user_id = ?`)
    .bind(serverId, targetUserId)
    .run();

  return {
    auditLog: {
      serverId,
      actorId,
      actionType: AuditLogAction.MEMBER_UNBAN,
      targetId: targetUserId,
    },
  };
}

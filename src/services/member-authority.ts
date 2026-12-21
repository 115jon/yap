import { memberRemovalRefusal, type MemberRemoval } from "@/lib/member-removal";
import { calculatePermissions } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import type { D1Database } from "@cloudflare/workers-types";

export async function getActorPermsAndPosition(
  db: D1Database,
  serverId: string,
  userId: string,
): Promise<{ total_perms: number | null; max_position: number | null }> {
  const { results } = await db
    .prepare(
      `SELECT r.permissions, r.position
       FROM server_members sm
       JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
       JOIN roles r ON r.id = mr.role_id
       WHERE sm.server_id = ? AND sm.user_id = ?`,
    )
    .bind(serverId, userId)
    .all();

  if (!results || results.length === 0) {
    return { total_perms: null, max_position: null };
  }

  return {
    total_perms: calculatePermissions(
      results.map((row) => row.permissions as number),
    ),
    max_position: results.reduce(
      (max, row) => Math.max(max, (row.position as number) ?? 0),
      0,
    ),
  };
}

/** Throws unless the actor may kick or ban the target. */
export async function assertCanRemoveMember(
  db: D1Database,
  action: MemberRemoval,
  serverId: string,
  actorId: string,
  targetUserId: string,
): Promise<void> {
  const [server, actor, target] = await Promise.all([
    db
      .prepare(`SELECT owner_id FROM servers WHERE id = ?`)
      .bind(serverId)
      .first() as Promise<{ owner_id: string } | null>,
    getActorPermsAndPosition(db, serverId, actorId),
    getActorPermsAndPosition(db, serverId, targetUserId),
  ]);

  switch (
    memberRemovalRefusal(action, {
      actorId,
      targetId: targetUserId,
      ownerId: server?.owner_id,
      actorPermissions: actor.total_perms ?? 0,
      actorTopPosition: actor.max_position ?? 0,
      targetTopPosition: target.max_position ?? 0,
    })
  ) {
    case "permission":
      throw ServiceError.forbidden(
        action === "ban"
          ? "Insufficient permissions (BAN_MEMBERS required)"
          : "Insufficient permissions",
      );
    case "self":
      throw ServiceError.badRequest(`You cannot ${action} yourself`);
    case "owner":
      throw ServiceError.badRequest(`Cannot ${action} the server owner`);
    case "rank":
      throw ServiceError.forbidden(
        `Cannot ${action} a member with equal or higher role`,
      );
  }
}

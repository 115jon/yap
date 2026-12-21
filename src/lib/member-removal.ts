import { hasPermission, PERMISSIONS } from "@/lib/permissions";

export type MemberRemoval = "kick" | "ban";

export interface MemberRemovalFacts {
  actorId: string;
  targetId: string;
  ownerId: string | null | undefined;
  /** Server-wide: channel overrides don't count. */
  actorPermissions: number;
  /** Highest role positions; 0 for someone with only @everyone. */
  actorTopPosition: number;
  targetTopPosition: number;
}

/**
 * Why the actor may not kick or ban the target, or null when they may.
 * Administrator gives the permission but not the rank. The owner is known by
 * id, since their role can sit below an administrator's, or be gone.
 */
export function memberRemovalRefusal(
  action: MemberRemoval,
  facts: MemberRemovalFacts,
): "permission" | "self" | "owner" | "rank" | null {
  const isOwner = facts.actorId === facts.ownerId;
  const permission =
    action === "kick" ? PERMISSIONS.KICK_MEMBERS : PERMISSIONS.BAN_MEMBERS;
  if (!isOwner && !hasPermission(facts.actorPermissions, permission)) {
    return "permission";
  }
  if (facts.actorId === facts.targetId) return "self";
  if (facts.targetId === facts.ownerId) return "owner";
  if (!isOwner && facts.targetTopPosition >= facts.actorTopPosition) {
    return "rank";
  }
  return null;
}

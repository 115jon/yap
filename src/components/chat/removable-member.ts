import type { ChatMember } from "@/lib/chat-reducer";
import { memberRemovalRefusal, type MemberRemoval } from "@/lib/member-removal";
import { calculatePermissions } from "@/lib/permissions";
import type { ChatState } from "@/stores/chat-store";

/** Server-wide permissions and highest position; none for a non-member. */
function standing(members: ChatMember[], userId: string) {
  const roles = members.find((m) => m.user.id === userId)?.roles ?? [];
  return {
    permissions: calculatePermissions(roles.map((role) => role.permissions)),
    // Roles come unordered.
    topPosition: roles.reduce(
      (top, role) => Math.max(top, role.position ?? 0),
      0,
    ),
  };
}

/**
 * Whether to offer you Kick or Ban on `targetId` in the active server, by the
 * server's own rule. Without a target: whether you could remove anyone at all.
 * Someone not in the loaded list has nothing to be kicked from, and counts as
 * unranked for a ban; the server still decides.
 */
export function canRemoveMember(
  state: Pick<ChatState, "activeServerId" | "servers" | "members" | "user">,
  action: MemberRemoval,
  targetId?: string,
): boolean {
  const { activeServerId, members, user } = state;
  if (!user || !activeServerId || activeServerId === "@me") return false;
  if (action === "kick" && targetId) {
    if (!members.some((m) => m.user.id === targetId)) return false;
  }
  const actor = standing(members, user.id);
  return (
    memberRemovalRefusal(action, {
      actorId: user.id,
      targetId: targetId ?? "",
      ownerId: state.servers.find((s) => s.id === activeServerId)?.owner_id,
      actorPermissions: actor.permissions,
      actorTopPosition: actor.topPosition,
      // No one named: below every rank, so only the permission can refuse.
      targetTopPosition: targetId
        ? standing(members, targetId).topPosition
        : -1,
    }) === null
  );
}

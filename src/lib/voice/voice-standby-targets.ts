import type { VoiceChannelMember } from "@/lib/chat-reducer";
import type { User } from "@/lib/types";

export const MAX_STANDBY_CHANNELS = 2;

export interface OccupiedVoiceStandbyInput {
  serverId: string | null;
  joinedChannelId: string | null;
  activeChannelId: string | null;
  channels: readonly {
    id: string;
    server_id?: string;
    channel_type: string;
  }[];
  voiceChannelStates: Record<
    string,
    readonly Pick<VoiceChannelMember, "user_id" | "connected">[] | undefined
  >;
  user: User | null | undefined;
}

function isOccupiedBySomeoneElse(
  members: readonly { user_id?: string; connected?: boolean }[],
  userId: string,
): boolean {
  return members.some(
    (member) => member.user_id !== userId && member.connected !== false,
  );
}

/**
 * The occupied voice channels of the active server a standby should warm:
 * the active one first, then by id, at most {@link MAX_STANDBY_CHANNELS}.
 * Light on purpose: the shell reads it on every route to decide whether the
 * voice code needs to load at all.
 */
export function selectStandbyChannelIds(
  input: OccupiedVoiceStandbyInput | undefined,
): string[] {
  const userId = input?.user?.id ?? "";
  const occupiedIds: string[] = [];
  if (input?.serverId && input.serverId !== "@me" && userId) {
    for (const channel of input.channels) {
      if (
        channel.server_id !== input.serverId ||
        channel.channel_type !== "voice" ||
        channel.id === input.joinedChannelId
      ) {
        continue;
      }
      const members = input.voiceChannelStates[channel.id] ?? [];
      if (isOccupiedBySomeoneElse(members, userId)) {
        occupiedIds.push(channel.id);
      }
    }
    occupiedIds.sort((left, right) => {
      if (left === input.activeChannelId) return -1;
      if (right === input.activeChannelId) return 1;
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  return occupiedIds.slice(0, MAX_STANDBY_CHANNELS);
}

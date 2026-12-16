import type { VoiceChannelMember } from "@/lib/chat-reducer";
import type { User } from "@/lib/types";

/** One warm session per tab, for the channel most likely to be joined. */
export const MAX_STANDBY_CHANNELS = 1;

const LAST_JOINED_STORAGE_PREFIX = "ralph:last-voice-channel:";
const lastJoined = new Map<string, string | null>();

function readLastJoined(serverId: string): string | null {
  if (lastJoined.has(serverId)) return lastJoined.get(serverId) ?? null;
  let channelId: string | null = null;
  try {
    channelId =
      globalThis.localStorage?.getItem(LAST_JOINED_STORAGE_PREFIX + serverId) ??
      null;
  } catch {
    channelId = null;
  }
  lastJoined.set(serverId, channelId);
  return channelId;
}

/** Remembers the voice channel this browser last joined in a server. */
export function rememberJoinedVoiceChannel(
  serverId: string,
  channelId: string,
): void {
  if (readLastJoined(serverId) === channelId) return;
  lastJoined.set(serverId, channelId);
  try {
    globalThis.localStorage?.setItem(
      LAST_JOINED_STORAGE_PREFIX + serverId,
      channelId,
    );
  } catch {
    // Storage full or blocked: the in-memory choice still holds.
  }
}

export function clearLastJoinedVoiceChannelsForTests(): void {
  lastJoined.clear();
}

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
 * the active one first, then the one last joined here, then by id, at most
 * {@link MAX_STANDBY_CHANNELS}.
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
    const lastJoinedId =
      occupiedIds.length > 1 ? readLastJoined(input.serverId) : null;
    const rank = (channelId: string) =>
      channelId === input.activeChannelId
        ? 0
        : channelId === lastJoinedId
          ? 1
          : 2;
    occupiedIds.sort((left, right) => {
      const byRank = rank(left) - rank(right);
      if (byRank !== 0) return byRank;
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  return occupiedIds.slice(0, MAX_STANDBY_CHANNELS);
}

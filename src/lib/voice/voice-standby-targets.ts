import type { VoiceChannelMember } from "@/lib/chat-reducer";
import type { User } from "@/lib/types";
import type { StandbyIntent } from "@/lib/voice/standby-gate";

/** One warm session per tab, for the channel most likely to be joined. */
export const MAX_STANDBY_CHANNELS = 1;

const LAST_JOINED_STORAGE_PREFIX = "ralph:last-voice-channel:";
/** Per account and server: one account's history never ranks another's. */
const lastJoined = new Map<string, string | null>();

function lastJoinedKey(userId: string, serverId: string): string {
  return `${userId}:${serverId}`;
}

function readLastJoined(userId: string, serverId: string): string | null {
  const key = lastJoinedKey(userId, serverId);
  if (lastJoined.has(key)) return lastJoined.get(key) ?? null;
  let channelId: string | null = null;
  try {
    channelId =
      globalThis.localStorage?.getItem(LAST_JOINED_STORAGE_PREFIX + key) ??
      null;
  } catch {
    channelId = null;
  }
  lastJoined.set(key, channelId);
  return channelId;
}

/** Remembers the voice channel this account last joined in a server here. */
export function rememberJoinedVoiceChannel(
  userId: string,
  serverId: string,
  channelId: string,
): void {
  if (readLastJoined(userId, serverId) === channelId) return;
  const key = lastJoinedKey(userId, serverId);
  lastJoined.set(key, channelId);
  try {
    globalThis.localStorage?.setItem(
      LAST_JOINED_STORAGE_PREFIX + key,
      channelId,
    );
  } catch {
    // Storage full or blocked: the in-memory choice still holds.
  }
}

/** Sign-out forgets every account's last joined channels on this browser. */
export function clearLastJoinedVoiceChannels(): void {
  lastJoined.clear();
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key?.startsWith(LAST_JOINED_STORAGE_PREFIX)) storage.removeItem(key);
    }
  } catch {
    // Storage blocked: nothing was kept there either.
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

/** How many other connected people are in the channel. */
function othersConnected(
  members: readonly { user_id?: string; connected?: boolean }[],
  userId: string,
): number {
  let count = 0;
  for (const member of members) {
    if (member.user_id !== userId && member.connected !== false) count += 1;
  }
  return count;
}

/**
 * The occupied voice channels of the active server a standby should warm:
 * the active one first, then the one this account last pointed at (`intent`,
 * see `noteStandbyIntent`), then the one last joined here, then by id, at
 * most {@link MAX_STANDBY_CHANNELS}. Among the rest, the busiest channel
 * goes first, since that is where a join is most likely. The open channel keeps its place so the
 * voice stage's own hold and the shell's never warm two sessions.
 * Light on purpose: the shell reads it on every route to decide whether the
 * voice code needs to load at all.
 */
export function selectStandbyChannelIds(
  input: OccupiedVoiceStandbyInput | undefined,
  intent?: StandbyIntent | null,
): string[] {
  const userId = input?.user?.id ?? "";
  const occupiedIds: string[] = [];
  const occupants = new Map<string, number>();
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
      const others = othersConnected(members, userId);
      if (others > 0) {
        occupiedIds.push(channel.id);
        occupants.set(channel.id, others);
      }
    }
    const lastJoinedId =
      occupiedIds.length > 1 ? readLastJoined(userId, input.serverId) : null;
    const intentId =
      intent?.userId === userId && intent.serverId === input.serverId
        ? intent.channelId
        : null;
    const rank = (channelId: string) =>
      channelId === input.activeChannelId
        ? 0
        : channelId === intentId
          ? 1
          : channelId === lastJoinedId
            ? 2
            : 3;
    occupiedIds.sort((left, right) => {
      const byRank = rank(left) - rank(right);
      if (byRank !== 0) return byRank;
      const byCrowd = (occupants.get(right) ?? 0) - (occupants.get(left) ?? 0);
      if (byCrowd !== 0) return byCrowd;
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  return occupiedIds.slice(0, MAX_STANDBY_CHANNELS);
}

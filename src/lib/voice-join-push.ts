// ── voice-join-push ──────────────────────────────────────────────────────────
// The rules for "someone joined a voice channel" pushes, with no I/O: when a
// join counts (cooldown, 6 second window), who the cumulative group is, who
// gets the push and what it says. The global gateway object feeds it joins and
// the roster; push.service.ts reads the database around it and sends.
//
// The in-app cards (web, native) apply the same level rules on their side:
//   - a mute (channel or server, unexpired) always suppresses;
//   - an EXPLICIT stored level of Mentions or Nothing on the channel row (else
//     the server row) suppresses;
//   - no stored level is eligible. The resolved default (Mentions) is not
//     used: it would silence almost everyone.

import {
  isMuteActive,
  type NotificationLevel,
  type NotificationSetting,
} from "@/lib/notification-levels";

/** The first join in a channel opens a window this long; one push follows. */
export const VOICE_JOIN_WINDOW_MS = 6_000;
/** The same person is announced in the same channel at most this often. */
export const VOICE_JOIN_COOLDOWN_MS = 120_000;
/** A push names (by id) at most this many joiners; `count` has the rest. */
export const VOICE_JOIN_PUSH_IDS = 3;
/** The most joiners one group holds (a raid is not worth more rows). */
export const VOICE_JOIN_GROUP_MAX = 25;

/** Whether the VOICE_JOIN_PUSH_ENABLED flag is on: only "1" or "true". */
export function voiceJoinPushEnabled(value: string | undefined): boolean {
  const flag = value?.trim().toLowerCase();
  return flag === "1" || flag === "true";
}

// ─── Joins, cooldown and window ──────────────────────────────────────────────

/** What `VoiceJoinTracker.recordJoin` did with a join. */
export type VoiceJoinRecord =
  /** Counted, and no window was open: the caller starts the 6 s timer. */
  | "opened"
  /** Counted, into the window already open. */
  | "added"
  /** Not counted: still in the cooldown (or too old to be a join). */
  | "ignored";

interface RecordedJoin {
  channelId: string;
  userId: string;
  at: number;
}

const joinKey = (channelId: string, userId: string) =>
  `${channelId}\u0000${userId}`;

/**
 * The state behind the pushes: when each (channel, person) was last counted
 * as a join, and which channels have a window open. In memory only; losing it
 * costs at most one repeated or missed push.
 */
export class VoiceJoinTracker {
  private readonly joins = new Map<string, RecordedJoin>();
  private readonly windows = new Set<string>();

  /**
   * Counts `userId` joining `channelId` at `nowMs`, unless they were counted
   * in the last cooldown (a reconnect flap, or leave and rejoin). `joinedAt`
   * (when the room says they joined) older than the cooldown means this is a
   * roster being replayed, not a join.
   */
  recordJoin(
    channelId: string,
    userId: string,
    nowMs: number,
    joinedAt?: number | null,
  ): VoiceJoinRecord {
    this.prune(nowMs);
    if (
      typeof joinedAt === "number" &&
      nowMs - joinedAt >= VOICE_JOIN_COOLDOWN_MS
    ) {
      return "ignored";
    }
    const key = joinKey(channelId, userId);
    const last = this.joins.get(key);
    if (last && nowMs - last.at < VOICE_JOIN_COOLDOWN_MS) return "ignored";

    // Deleted first so the map stays in join order after a re-count.
    this.joins.delete(key);
    this.joins.set(key, { channelId, userId, at: nowMs });
    if (this.windows.has(channelId)) return "added";
    this.windows.add(channelId);
    return "opened";
  }

  /**
   * Closes the channel's window and returns the cumulative group: everyone
   * counted in the last cooldown who is in `present` still, in join order.
   */
  closeWindow(
    channelId: string,
    present: ReadonlySet<string>,
    nowMs: number,
  ): string[] {
    this.windows.delete(channelId);
    const group: RecordedJoin[] = [];
    for (const join of this.joins.values()) {
      if (join.channelId !== channelId) continue;
      if (nowMs - join.at >= VOICE_JOIN_COOLDOWN_MS) continue;
      if (!present.has(join.userId)) continue;
      group.push(join);
    }
    return group
      .sort((a, b) => a.at - b.at)
      .slice(0, VOICE_JOIN_GROUP_MAX)
      .map((join) => join.userId);
  }

  /** Whether a window is open for the channel. */
  hasWindow(channelId: string): boolean {
    return this.windows.has(channelId);
  }

  private prune(nowMs: number): void {
    for (const [key, join] of this.joins) {
      if (nowMs - join.at >= VOICE_JOIN_COOLDOWN_MS) this.joins.delete(key);
    }
  }
}

// ─── Who gets it ─────────────────────────────────────────────────────────────

/** Why a person gets no push for a join. */
export type VoiceJoinSkip =
  | "joiner"
  | "in_channel"
  | "dnd"
  | "setting_off"
  | "no_access"
  | "muted"
  | "level"
  | "blocked";

/** One person who might be pushed, with everything the rules read. */
export interface VoiceJoinRecipient {
  userId: string;
  /** Do Not Disturb. */
  dnd: boolean;
  /** The "Voice channel joins" setting (users.voice_join_notify). */
  voiceJoinNotify: boolean;
  /** May see the channel (`resolveChannelAccessForUsers` said allowed). */
  canSee: boolean;
  /** Their stored settings for the channel and its server; null = no row. */
  channel: NotificationSetting | null;
  server: NotificationSetting | null;
  /** Joiners they blocked or who blocked them. */
  blockedJoinerIds: ReadonlySet<string>;
}

/**
 * Whether the person's notification settings let a join through: "muted" for
 * an unexpired mute on the channel or its server, "level" for an explicit
 * Mentions or Nothing (the channel's, else the server's), null otherwise.
 */
export function voiceJoinSettingsSkip(
  channel: NotificationSetting | null | undefined,
  server: NotificationSetting | null | undefined,
  nowMs: number,
): "muted" | "level" | null {
  if (isMuteActive(channel, nowMs) || isMuteActive(server, nowMs)) {
    return "muted";
  }
  const explicit: NotificationLevel | null =
    channel?.level ?? server?.level ?? null;
  return explicit === "mentions" || explicit === "none" ? "level" : null;
}

/** What one person is pushed: the joiners they may hear about. */
export type VoiceJoinDecision =
  | {
      deliver: true;
      /** The first VOICE_JOIN_PUSH_IDS joiners, in join order. */
      userIds: string[];
      /** How many joiners there are (blocked ones left out). */
      count: number;
    }
  | { deliver: false; reason: VoiceJoinSkip };

/**
 * The rules for one person. `joinerIds` is the cumulative group in join order,
 * `inChannelIds` everyone in the channel now.
 */
export function decideVoiceJoinPush(
  recipient: VoiceJoinRecipient,
  joinerIds: readonly string[],
  inChannelIds: ReadonlySet<string>,
  nowMs: number,
): VoiceJoinDecision {
  const skip = (reason: VoiceJoinSkip): VoiceJoinDecision => ({
    deliver: false,
    reason,
  });
  if (joinerIds.includes(recipient.userId)) return skip("joiner");
  if (inChannelIds.has(recipient.userId)) return skip("in_channel");
  if (recipient.dnd) return skip("dnd");
  if (!recipient.voiceJoinNotify) return skip("setting_off");
  if (!recipient.canSee) return skip("no_access");
  const settings = voiceJoinSettingsSkip(
    recipient.channel,
    recipient.server,
    nowMs,
  );
  if (settings) return skip(settings);
  const visible = joinerIds.filter((id) => !recipient.blockedJoinerIds.has(id));
  if (visible.length === 0) return skip("blocked");
  return {
    deliver: true,
    userIds: visible.slice(0, VOICE_JOIN_PUSH_IDS),
    count: visible.length,
  };
}

/** One person's push: ids only. */
export interface VoiceJoinPlanEntry {
  recipientId: string;
  userIds: string[];
  count: number;
}

/** Who is pushed for a group of joiners, and with which of them. */
export function planVoiceJoinPushes(
  recipients: readonly VoiceJoinRecipient[],
  joinerIds: readonly string[],
  inChannelIds: ReadonlySet<string>,
  nowMs: number,
): VoiceJoinPlanEntry[] {
  if (joinerIds.length === 0) return [];
  const plan: VoiceJoinPlanEntry[] = [];
  for (const recipient of recipients) {
    const decision = decideVoiceJoinPush(
      recipient,
      joinerIds,
      inChannelIds,
      nowMs,
    );
    if (!decision.deliver) continue;
    plan.push({
      recipientId: recipient.userId,
      userIds: decision.userIds,
      count: decision.count,
    });
  }
  return plan;
}

// ─── What it says ────────────────────────────────────────────────────────────

/** A name in a plain string is cut at this many characters, plus "…". */
const NAME_MAX = 20;

function shortName(name: string): string {
  const chars = Array.from(name.trim());
  return chars.length > NAME_MAX
    ? `${chars.slice(0, NAME_MAX).join("")}…`
    : chars.join("");
}

/**
 * "Ana joined", "Ana and Ben joined", "Ana and 2 others joined". `names` are
 * the joiners' names in join order (at most VOICE_JOIN_PUSH_IDS); `count` is
 * how many joined in all. Never "1 others".
 */
export function voiceJoinTitle(
  names: readonly string[],
  count: number,
): string {
  const total = Math.max(count, names.length);
  const first = shortName(names[0] ?? "Someone");
  if (total <= 1 || (total === 2 && names.length < 2)) return `${first} joined`;
  if (total === 2) return `${first} and ${shortName(names[1]!)} joined`;
  return `${first} and ${total - 1} others joined`;
}

/** "Lounge · Server name". */
export function voiceJoinText(channelName: string, serverName: string): string {
  return `${channelName} · ${serverName}`;
}

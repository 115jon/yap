// ── voice-join-notify ───────────────────────────────────────────────────────
// Decides when "Ana joined Lounge" shows, and what it says. Pure: the gateway
// feeds it the previous and next member lists of a voice channel plus the
// context it reads from the stores, and it answers with show / update /
// dismiss actions per channel and the state to keep for the next call. The
// toast itself is drawn by components/ui/toast.tsx (kind `join`).
//
// One card per channel, keyed `voice-join:{channelId}`. A join while the card
// is up rewrites it in place (a cumulative group); a person who leaves is
// taken out of it, and when nobody is left it goes. At most two cards at once:
// a third channel dismisses the oldest.

import { getDisplayName } from "@/lib/display-name";
import type { VoiceChannelMember } from "@/lib/chat-reducer";
import {
  isMuteActive,
  type NotificationSetting,
} from "@/lib/notification-levels";

/** The same person is announced for a channel at most once in this window. */
export const VOICE_JOIN_COOLDOWN_MS = 2 * 60 * 1000;
/** Cards on screen at once (one per channel). */
export const VOICE_JOIN_MAX_CARDS = 2;
/** Faces drawn in the stack; the count lives in the words. */
export const VOICE_JOIN_MAX_FACES = 3;
/** Longest name in a plain string (accessible name, Windows toast). */
export const VOICE_JOIN_PLAIN_NAME_MAX = 20;

/** `window` event the chat page answers: open the channel, or join it. */
export const VOICE_JOIN_ACTION_EVENT = "voice-join-notify-action";

export interface VoiceJoinActionDetail {
  channelId: string;
  serverId: string | null;
  /** false: open the channel's view; true: join its call. */
  join: boolean;
}

export function voiceJoinToastId(channelId: string): string {
  return `voice-join:${channelId}`;
}

// ── Notification level ──────────────────────────────────────────────────────

/**
 * Whether the channel's (or its server's) notification setting silences a
 * join card. A mute always does. An EXPLICIT level of mentions or none does:
 * a join is never an @mention, so "Only @mentions" turns it off (owner
 * decision, 2026-12). The default, a server with no row at all, does not:
 * `resolveNotificationSettings` would call that "mentions", but a user who
 * never touched a setting should still get the card.
 *
 * Kept in this one function so the choice can be flipped: to make the
 * default silence it too, return true when `level` is undefined.
 */
export function voiceJoinLevelSuppresses(args: {
  channel: NotificationSetting | null | undefined;
  server: NotificationSetting | null | undefined;
  nowMs: number;
}): boolean {
  const { channel, server, nowMs } = args;
  if (isMuteActive(channel, nowMs) || isMuteActive(server, nowMs)) return true;
  // A null level inherits: the channel's own, else the server's, else the
  // default (no explicit level).
  const level = channel?.level ?? server?.level ?? undefined;
  return level === "mentions" || level === "none";
}

// ── Copy ────────────────────────────────────────────────────────────────────

/** Line 1 in pieces, so only the names shorten and the words never clip. */
export interface VoiceJoinSentence {
  /** One name, or two when exactly two people joined. */
  names: string[];
  /** Between the names (" and "), or after the only name (" and 3 others"). */
  joiner: string;
  /** Always " joined". */
  tail: string;
}

export interface VoiceJoinCopy {
  line1: VoiceJoinSentence;
  channel: string;
  /** Set only when that server is not the one on screen. */
  server: string | null;
}

export function capPlainName(
  name: string,
  max = VOICE_JOIN_PLAIN_NAME_MAX,
): string {
  const chars = Array.from(name);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : name;
}

/** `{A} joined`, `{A} and {B} joined`, `{A} and {n} others joined`. */
export function voiceJoinSentence(names: readonly string[]): VoiceJoinSentence {
  if (names.length >= 3) {
    return {
      names: [names[0]!],
      joiner: ` and ${names.length - 1} others`,
      tail: " joined",
    };
  }
  if (names.length === 2) {
    return { names: [names[0]!, names[1]!], joiner: " and ", tail: " joined" };
  }
  return { names: [names[0] ?? ""], joiner: "", tail: " joined" };
}

/** Line 1 as one string; names capped for a plain context. */
export function voiceJoinLine1Plain(sentence: VoiceJoinSentence): string {
  const [first, second] = sentence.names.map((name) => capPlainName(name));
  return second === undefined
    ? `${first}${sentence.joiner}${sentence.tail}`
    : `${first}${sentence.joiner}${second}${sentence.tail}`;
}

/** Line 2 as one string: `{channel}` or `{channel} · {server}`. */
export function voiceJoinLine2Plain(copy: VoiceJoinCopy): string {
  const channel = capPlainName(copy.channel);
  return copy.server ? `${channel} · ${capPlainName(copy.server)}` : channel;
}

/** The open target's name, e.g. "Ana and Ben joined Lounge in Ralph HQ". */
export function voiceJoinOpenLabel(copy: VoiceJoinCopy): string {
  const base = `${voiceJoinLine1Plain(copy.line1)} ${capPlainName(copy.channel)}`;
  return copy.server ? `${base} in ${capPlainName(copy.server)}` : base;
}

// ── State and decision ──────────────────────────────────────────────────────

export interface VoiceJoinPerson {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface VoiceJoinChannel {
  id: string;
  name: string;
  serverId: string | null;
  serverName: string | null;
}

/** A card that is up: who it names, in join order. */
export interface VoiceJoinCard {
  channel: VoiceJoinChannel;
  people: readonly VoiceJoinPerson[];
}

export interface VoiceJoinState {
  /** By channel id, oldest card first. */
  cards: ReadonlyMap<string, VoiceJoinCard>;
  /** `{channelId}:{userId}` → when that person was last announced. */
  announced: ReadonlyMap<string, number>;
}

export const EMPTY_VOICE_JOIN_STATE: VoiceJoinState = {
  cards: new Map(),
  announced: new Map(),
};

export interface VoiceJoinContext {
  selfId: string | null | undefined;
  /** The "Voice channel joins" setting. */
  enabled: boolean;
  /** The first snapshot or a reconnect replay (areReconnectSoundsSuppressed). */
  replay: boolean;
  /**
   * The tab is on screen. Only gates NEW joiners: a hidden tab still takes
   * people out of a card that is up, or closes it, since the timer is paused
   * while hidden and the card would be stale on return.
   */
  visible: boolean;
  /** The signed-in user's own status. */
  ownStatus: "online" | "idle" | "dnd" | "offline" | undefined;
  activeChannelId: string | null;
  activeServerId: string | null;
  /** In a voice channel or a call: Join is hidden. */
  inCall: boolean;
  /** Users the signed-in user blocked (the client does not know who blocked them). */
  blockedIds: ReadonlySet<string>;
  /** The channel the update is for; null when it is not a voice channel we can see. */
  channel: VoiceJoinChannel | null;
  channelSetting: NotificationSetting | null | undefined;
  serverSetting: NotificationSetting | null | undefined;
  now: number;
}

export type VoiceJoinAction =
  | {
      kind: "show" | "update";
      id: string;
      channelId: string;
      serverId: string | null;
      /** Everyone the card names, in join order. */
      people: readonly VoiceJoinPerson[];
      /** The first three, first joiner on top. */
      faces: readonly VoiceJoinPerson[];
      copy: VoiceJoinCopy;
      /** False while in a call: one click must never pull you out of it. */
      canJoin: boolean;
    }
  | { kind: "dismiss"; id: string; channelId: string };

export interface VoiceJoinPlan {
  state: VoiceJoinState;
  actions: VoiceJoinAction[];
}

function personFor(member: VoiceChannelMember): VoiceJoinPerson {
  return {
    id: member.user_id,
    name: getDisplayName(member),
    avatarUrl: member.avatar_url ?? null,
  };
}

function cardAction(
  kind: "show" | "update",
  card: VoiceJoinCard,
  ctx: VoiceJoinContext,
): VoiceJoinAction {
  return {
    kind,
    id: voiceJoinToastId(card.channel.id),
    channelId: card.channel.id,
    serverId: card.channel.serverId,
    people: card.people,
    faces: card.people.slice(0, VOICE_JOIN_MAX_FACES),
    copy: {
      line1: voiceJoinSentence(card.people.map((person) => person.name)),
      channel: card.channel.name,
      server:
        card.channel.serverName && card.channel.serverId !== ctx.activeServerId
          ? card.channel.serverName
          : null,
    },
    canJoin: !ctx.inCall,
  };
}

/** The card was dismissed or timed out: forget it. */
export function closeVoiceJoinCard(
  state: VoiceJoinState,
  channelId: string,
): VoiceJoinState {
  if (!state.cards.has(channelId)) return state;
  const cards = new Map(state.cards);
  cards.delete(channelId);
  return { ...state, cards };
}

/**
 * One voice channel's member list changed. Returns what to do with its card
 * and the state to carry. Standby sessions are already left out of the member
 * lists by the server.
 */
export function planVoiceJoin(
  prev: readonly VoiceChannelMember[],
  next: readonly VoiceChannelMember[],
  ctx: VoiceJoinContext,
  state: VoiceJoinState,
  channelId: string,
): VoiceJoinPlan {
  const actions: VoiceJoinAction[] = [];
  const cards = new Map(state.cards);
  const existing = cards.get(channelId);
  const id = voiceJoinToastId(channelId);

  const prevIds = new Set(prev.map((member) => member.user_id));
  const nextIds = new Set(next.map((member) => member.user_id));
  const selfIn = !!ctx.selfId && nextIds.has(ctx.selfId);

  // A replay rebuilds what was already there: it announces nothing, and it
  // does not rewrite a card either.
  if (ctx.replay) return { state, actions };

  // You walked in yourself: the join sound and the tree say so.
  if (selfIn) {
    if (!existing) return { state, actions };
    cards.delete(channelId);
    return {
      state: { ...state, cards },
      actions: [{ kind: "dismiss", id, channelId }],
    };
  }

  // People who left are taken out of the card, whatever else is going on.
  let people: readonly VoiceJoinPerson[] = existing?.people ?? [];
  let touched = false;
  if (existing) {
    const stayed = people.filter((person) => nextIds.has(person.id));
    if (stayed.length !== people.length) {
      people = stayed;
      touched = true;
    }
  }

  // Who counts as a new face.
  const joiners: VoiceJoinPerson[] = [];
  const announced = new Map(state.announced);
  for (const [key, at] of announced) {
    if (ctx.now - at >= VOICE_JOIN_COOLDOWN_MS) announced.delete(key);
  }
  const allowed =
    ctx.visible &&
    ctx.enabled &&
    ctx.channel !== null &&
    ctx.channel.id === channelId &&
    ctx.ownStatus !== "dnd" &&
    ctx.activeChannelId !== channelId &&
    !voiceJoinLevelSuppresses({
      channel: ctx.channelSetting,
      server: ctx.serverSetting,
      nowMs: ctx.now,
    });
  if (allowed) {
    for (const member of next) {
      if (prevIds.has(member.user_id)) continue;
      if (member.user_id === ctx.selfId) continue;
      if (ctx.blockedIds.has(member.user_id)) continue;
      if (people.some((person) => person.id === member.user_id)) continue;
      const key = `${channelId}:${member.user_id}`;
      const last = announced.get(key);
      if (last !== undefined && ctx.now - last < VOICE_JOIN_COOLDOWN_MS) {
        continue;
      }
      announced.set(key, ctx.now);
      joiners.push(personFor(member));
    }
  }

  if (joiners.length > 0) {
    people = [...people, ...joiners];
    touched = true;
  }

  if (!touched) return { state: { ...state, announced }, actions };

  if (people.length === 0) {
    cards.delete(channelId);
    return {
      state: { cards, announced },
      actions: [{ kind: "dismiss", id, channelId }],
    };
  }

  const channel = existing?.channel ?? ctx.channel;
  if (!channel) return { state: { ...state, announced }, actions };

  if (!existing) {
    // A third channel dismisses the oldest card.
    while (cards.size >= VOICE_JOIN_MAX_CARDS) {
      const oldest = cards.keys().next().value as string;
      cards.delete(oldest);
      actions.push({
        kind: "dismiss",
        id: voiceJoinToastId(oldest),
        channelId: oldest,
      });
    }
  }
  const card: VoiceJoinCard = { channel, people };
  cards.set(channelId, card);
  actions.push(cardAction(existing ? "update" : "show", card, ctx));
  return { state: { cards, announced }, actions };
}

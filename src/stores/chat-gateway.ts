import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
} from "@/lib/auth-state";
import {
  getAppSessionState,
  noteSessionSignedOut,
  recheckAppSession,
} from "@/lib/app-session-recovery";
import { SIGNED_OUT_ELSEWHERE_CLOSE_REASON } from "@ralph/protocol";
import { emitProfileBoardUpdate } from "@/lib/profile-board-events";
import type {
  ChatAction,
  ChatState,
  VoiceChannelMember,
} from "@/lib/chat-reducer";
import { clog } from "@/lib/console-logger";
import {
  notificationSettingKey,
  shouldNotify,
} from "@/lib/notification-levels";
import {
  effectiveSettingsFor,
  type NotificationTarget,
} from "@/lib/notification-settings-client";
import { getCurrentPresencePlatform, wsUrl } from "@/lib/platform";
import {
  noteRealtimeOpened,
  realtimeFailedBeforeOpen,
  realtimePath,
} from "@/lib/realtime-path";
import {
  normalizePresencePlatforms,
  type PresencePlatform,
} from "@/lib/presence-platform";
import {
  decodeChatGatewayServerFrame,
  GatewayCloseCode,
  GatewayOp,
  parseGameActivity,
  readReplaySeq,
  type ChatGatewayServerMessage,
  type GameActivity,
} from "@/lib/gateway-protocol";
import {
  CHAT_SOCKET_POLICY,
  RealtimeSocket,
  type OutboundFrame,
} from "@/lib/realtime-socket";
import { fetchSocketProtocols } from "@/lib/voice/socket-ticket-client";
import { dropStandbysOnServer } from "@/lib/voice/standby-registry";
import { voiceMoveGrantFor } from "@/lib/voice/voice-move-grants";
import { hasVoiceSessionOn } from "@/lib/voice/voice-server";
import {
  areReconnectSoundsSuppressed,
  beginReconnectSoundSuppression,
  getVoiceChannelPresenceSound,
} from "@/lib/reconnect-sound-guard";
import {
  playCallConnect,
  playCallEnd,
  playNotification,
  playOutgoingRingStart,
  playOutgoingRingStop,
  playRingStart,
  playRingStop,
  playVoiceJoin,
  playVoiceLeave,
} from "@/lib/sounds";
import type {
  Channel,
  Notification as AppNotification,
  Message,
  Role,
  Server,
} from "@/lib/types";
import type { ChatRestActions } from "./chat-actions";
import { historyToRefresh } from "./chat-history";
import { toast } from "@/components/ui/toast";
import {
  callUserOfVoiceMember,
  isVoiceMemberReconnecting,
} from "@/lib/voice-presence";
import { sayIncomingCallFirst } from "@/components/chat/incoming-call-first";
import { applyVoiceJoinAction } from "@/components/chat/voice-join-toast";
import { CALL_BLOCKED_COPY, blockedUserIds, hasBlocked } from "@/lib/blocks";
import {
  closeVoiceJoinCard,
  EMPTY_VOICE_JOIN_STATE,
  planVoiceJoin,
  type VoiceJoinChannel,
  type VoiceJoinState,
} from "@/lib/voice-join-notify";
import { applyVoiceJoinNotifyUpdate } from "@/lib/voice-join-setting-sync";
import { useSoundSettingsStore } from "./useSoundSettingsStore";
import {
  dmNotAcceptingCall,
  isDmPermission,
  RING_NOT_ACCEPTING_REASON,
} from "@/lib/dm-permission";
import { useCallStore } from "./useCallStore";
import { useDmBlockStore } from "./useDmBlockStore";

const chatLog = clog("ChatGW");

/**
 * How long a sent op 36 may hold back another press while its answer is
 * out. An answer that never comes must not disable the call button.
 */
const CALL_ANSWER_WAIT_MS = 10_000;

/** The server ends every ring after 30 s: one still up past this is stuck. */
const RING_LIMIT_MS = 40_000;

/** "busy": either person, this one on another device perhaps, is in a ring. */
const CALL_BUSY_COPY =
  "One of you is already in a call. Try again in a moment.";
const CALL_UNAVAILABLE_COPY =
  "They can't be reached right now. Try again later.";

/** A DM call's voice room: both user ids, sorted, as the server builds it. */
function dmCallRoomSlug(userId: string, peerId: string): string {
  const [a, b] = [userId, peerId].sort();
  return `dm-call-${a}-${b}`;
}

export interface ChatGatewayActions {
  initGateway: (userId: string | null | undefined) => void;
  disconnectGateway: () => void;
  /** Page visible again or back online: retry now, or probe the open socket. */
  wake: () => void;
  /**
   * The user asked to try again (the banner's "Retry now"): like wake, and
   * also reconnects a socket that was stopped, when a user id is known.
   */
  retry: () => void;
  setGatewayUserId: (userId: string | null | undefined) => void;
  getSessionId: () => string | null;
  subscribeChannel: (channelId: string) => void;
  unsubscribeChannel: (channelId: string) => void;
  subscribeServer: (serverId: string) => void;
  sendVoiceChannelJoin: (
    channelId: string,
    selfMute?: boolean,
    startedAt?: number | null,
  ) => void;
  sendVoiceChannelLeave: (channelId?: string) => void;
  sendVoiceStateUpdate: (data: {
    self_mute?: boolean;
    self_deaf?: boolean;
    self_video?: boolean;
    self_stream?: boolean;
    self_stream_audio?: boolean;
    stream_preview_url?: string | null;
    spatial_audio_enabled?: boolean;
    spatial_audio_high_fidelity?: boolean;
    spatial_audio_state?: import("@/lib/voice/spatial-audio").SharedSpatialAudioState;
  }) => void;
  sendGateway: (msg: OutboundFrame) => void;
  /** Rings, or joins their running call. `leaveVoice` runs only if it does. */
  sendCallInitiate: (
    targetUserId: string,
    channelId: string,
    leaveVoice?: () => void,
  ) => void;
  sendCallAccept: (callId: string) => void;
  sendCallDecline: (callId: string) => void;
  sendCallEnd: (callId: string) => void;
  /** Ends the ring this tab has out, if any: another call is being joined. */
  leaveOwnRing: () => void;
  /**
   * This session's game activity (null clears it). Kept and sent again
   * after every Ready or Resumed: the server drops it when the socket closes.
   */
  setGameActivity: (activity: GameActivity | null) => void;
}

/**
 * A presence entry's `game_activity`: undefined when the field is absent
 * (status-only updates, older servers), null when cleared or not valid.
 */
function readGameActivity(value: unknown): GameActivity | null | undefined {
  if (value === undefined) return undefined;
  return parseGameActivity(value) ?? null;
}

/** Only an explicit offline reading counts; an unknown one is online. */
function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function createChatGateway(
  get: () => ChatState,
  dispatch: (action: ChatAction) => void,
  actions: ChatRestActions,
): ChatGatewayActions {
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Identify was sent on the current socket. */
  let identified = false;
  let gatewayOwner: AbortSignal | undefined;
  let appUserId: string | null | undefined = null;
  /** The last user id the gateway had (survives the id going null). */
  let lastUserId: string | null = null;
  let gatewaySessionId: string | null = null;
  let lastReceivedSeq = 0;
  let resumeInFlight = false;
  const subscribedServerIds = new Set<string>();
  let subscribedChannelId: string | null = null;
  /** This session's game activity, re-sent on every Ready and Resumed. */
  let gameActivity: GameActivity | null = null;
  /** An activity was ever set: Ready/Resumed then always restate it (null too). */
  let gameActivityUsed = false;

  /** SET_GATEWAY_FAILURE "auth" is on screen. */
  let authFailureShown = false;

  // The server sends a call's ring, CALL_RINGING and CALL_RING_STOP to every
  // session of both users, without saying which one answered. Only the tab
  // that started the call (op 36) or answered it (op 37) joins its room.
  /**
   * The DM this tab rang (op 36), until its CALL_RINGING, a refusal, or a
   * Resumed or Ready that came without that CALL_RINGING.
   */
  let initiatingChannelId: string | null = null;
  /** Another call was joined since: that ring ends once its answer names it. */
  let initiatingLeft = false;
  /** When that op 36 went out (monotonic). */
  let initiateSentAt = 0;
  /** The same on the wall clock, which goes on while the computer sleeps. */
  let initiateSentDate = 0;
  /** The call this tab started or answered. */
  let ownCallId: string | null = null;
  /** The ring on screen and when it is over without a stop (wall clock). */
  let ringDeadline = { callId: "", at: 0 };
  let ringTimer: ReturnType<typeof setTimeout> | null = null;

  const endRing = () => {
    playRingStop();
    playOutgoingRingStop();
    useCallStore.getState().endCall("disconnected");
  };

  /** Ends the ring on screen once its time is up; true if it did. */
  const endOverdueRing = () => {
    const { status, callId } = useCallStore.getState();
    if (status !== "ringing_incoming" && status !== "ringing_outgoing") {
      return false;
    }
    if (callId !== ringDeadline.callId || Date.now() < ringDeadline.at) {
      return false;
    }
    // A late "accepted" must not open the microphone long after the ring.
    ownCallId = null;
    // Should it still ring over there (the press got through late), it ends.
    if (status === "ringing_outgoing" && callId) {
      sendWhenReady({ op: GatewayOp.CallEnd, d: { call_id: callId } });
    }
    endRing();
    return true;
  };

  // Left running when the gateway stops: no stop can come after that.
  const startRingDeadline = (callId: string, since: number) => {
    if (ringTimer !== null) clearTimeout(ringTimer);
    ringDeadline = { callId, at: since + RING_LIMIT_MS };
    ringTimer = setTimeout(
      () => {
        // It may fire a moment early, or the clock was set back meanwhile.
        ringDeadline.at = 0;
        endOverdueRing();
      },
      Math.min(ringDeadline.at - Date.now(), RING_LIMIT_MS),
    );
  };

  // The socket's lifecycle (tickets, reconnects, heartbeat, wake); this
  // store keeps the protocol.
  const socket: RealtimeSocket<ChatGatewayServerMessage> = new RealtimeSocket({
    label: "ChatGW",
    policy: CHAT_SOCKET_POLICY,
    decode: decodeChatGatewayServerFrame,
    acquireTicket: async (signal) => ({
      url: wsUrl(realtimePath("/api/gateway")),
      protocols: await fetchSocketProtocols({ audience: "global" }, signal),
    }),
    // A desktop session without a user id never identifies: do not retry it.
    shouldRetry: () =>
      Boolean(appUserId && gatewayOwner && accountIsCurrent(gatewayOwner)),
    hooks: {
      attemptStarted: () => {
        if (!hasConnectedBefore)
          dispatch({ type: "SET_CONNECT_STEP", step: 0 });
      },
      ticketReady: () => {
        if (authFailureShown) {
          authFailureShown = false;
          dispatch({ type: "SET_GATEWAY_FAILURE", failure: null });
        }
        if (!hasConnectedBefore)
          dispatch({ type: "SET_CONNECT_STEP", step: 1 });
      },
      ticketFailed: (error) => {
        chatLog.warn("Could not obtain gateway ticket", error);
      },
      // The session is gone: say so. The socket now only tries again slowly;
      // signing in (a new initGateway) or the page coming back (wake) tries at
      // once. A Kova outage is a 503, not this, and backs off as usual.
      authFailed: () => {
        authFailureShown = true;
        dispatch({ type: "SET_GATEWAY_FAILURE", failure: "auth" });
      },
      opened: (ticket) => {
        noteRealtimeOpened(ticket.url);
        dispatch({ type: "SET_CONNECTED", connected: true });
        dispatch({ type: "SET_RECONNECT_ATTEMPT", attempt: 0 });
        if (!hasConnectedBefore)
          dispatch({ type: "SET_CONNECT_STEP", step: 2 });
      },
      failedBeforeOpen: (ticket, { code }) =>
        realtimeFailedBeforeOpen(ticket.url, code),
      // The replay cursor is read from every well-formed frame, whatever its
      // opcode and whether or not its payload decodes.
      frame: (frame) => {
        const seq = readReplaySeq(frame);
        if (seq !== undefined) lastReceivedSeq = Math.max(lastReceivedSeq, seq);
      },
      message: (msg) => handleGatewayMessage(msg),
      closed: ({ code, reason, next }) => {
        chatLog.info("Disconnected", { code });
        if (next === "signed-out") {
          // The server ended this session: signed out now, with no mint and
          // no reconnect.
          if (gatewayOwner && accountIsCurrent(gatewayOwner))
            void noteSessionSignedOut(
              reason === SIGNED_OUT_ELSEWHERE_CLOSE_REASON,
            );
          authFailureShown = true;
          dispatch({ type: "SET_GATEWAY_FAILURE", failure: "auth" });
        }
        dispatch({ type: "SET_CONNECTED", connected: false });
        identified = false;
        resumeInFlight = false;
        resetSubscriptions();
        // A call this tab started stays ours: a Resume replays its
        // CALL_RINGING if the server took the op 36 (handleGatewayReady).
      },
      // The slow auth retry is not a reconnect attempt: the strip keeps
      // showing "Signed out", so only backoff retries count here.
      retryScheduled: (attempt) => {
        dispatch({ type: "SET_RECONNECT_ATTEMPT", attempt });
      },
    },
  });

  const resetSubscriptions = () => {
    subscribedServerIds.clear();
    subscribedChannelId = null;
    socket.dropQueued(
      ({ op }) =>
        op === GatewayOp.ChannelSubscribe ||
        op === GatewayOp.ChannelUnsubscribe ||
        op === GatewayOp.ServerSubscribe,
    );
  };

  const openDm = (channelId: string) => {
    const { activeServerId, activeChannelId } = get();
    if (activeServerId === "@me" && activeChannelId === channelId) return;
    dispatch({ type: "SWITCH_SERVER", serverId: "@me", channelId });
  };

  const sendGateway = (msg: OutboundFrame) => {
    socket.sendJson(msg);
  };

  /**
   * Whether a message there should ding or toast here, by the user's level
   * and mute (notification-levels). `addressed`: a mention or a reply.
   */
  const wantsNotification = (
    target: NotificationTarget,
    addressed: boolean,
  ) => {
    const state = get();
    return shouldNotify(
      effectiveSettingsFor(
        state.notificationSettings,
        target,
        Math.max(Date.now(), state.notificationSettingsNow),
      ),
      addressed,
    );
  };

  // Voice-join cards (lib/voice-join-notify.ts). The first snapshot of a
  // session is not a join, so cards wait for it.
  let voiceSnapshotSeen = false;
  let voiceSnapshotTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The server always sends VOICE_CHANNEL_STATES after Ready and Resume
   * (empty when quiet; realtime/meeting-room.ts sendVoiceChannelStates).
   * Older servers sent it only when some visible voice channel had people
   * in it, so a quiet one never opened the gate by itself. After this window
   * the snapshot is taken as empty.
   */
  const VOICE_SNAPSHOT_QUIET_MS = 5000;
  const clearVoiceSnapshotTimer = () => {
    if (voiceSnapshotTimer !== null) clearTimeout(voiceSnapshotTimer);
    voiceSnapshotTimer = null;
  };
  let voiceJoinState: VoiceJoinState = EMPTY_VOICE_JOIN_STATE;

  const showVoiceJoinCard = (
    channelId: string,
    prevMembers: VoiceChannelMember[],
    nextMembers: VoiceChannelMember[],
    myId: string | null | undefined,
  ) => {
    if (typeof document === "undefined") return;
    const state = get();
    const channel = Object.entries(state.channelsByServerId)
      .flatMap(([serverId, list]) =>
        list.map((candidate) => ({ serverId, candidate })),
      )
      .find(({ candidate }) => candidate.id === channelId);
    const serverId = channel?.candidate.server_id ?? channel?.serverId ?? null;
    const voiceChannel: VoiceJoinChannel | null =
      channel && channel.candidate.channel_type === "voice"
        ? {
            id: channelId,
            name: channel.candidate.name,
            serverId,
            serverName:
              state.servers.find((server) => server.id === serverId)?.name ??
              null,
          }
        : null;
    const inVoice =
      !!myId &&
      Object.values(state.voiceChannelStates).some((members) =>
        members.some((member) => member.user_id === myId),
      );
    const plan = planVoiceJoin(
      prevMembers,
      nextMembers,
      {
        selfId: myId,
        enabled: useSoundSettingsStore.getState().getSettings(myId)
          .voiceChannelJoins,
        replay: areReconnectSoundsSuppressed() || !voiceSnapshotSeen,
        // Only a tab the user is looking at gets new cards; the tree shows
        // the join on return. Leaves still reach a card that is up.
        visible: document.visibilityState === "visible",
        ownStatus: state.user?.status,
        activeChannelId: state.activeChannelId,
        activeServerId: state.activeServerId,
        inCall: inVoice || useCallStore.getState().status === "active",
        blockedIds: blockedUserIds(state.relationships),
        channel: voiceChannel,
        channelSetting:
          state.notificationSettings[
            notificationSettingKey("channel", channelId)
          ],
        serverSetting: serverId
          ? state.notificationSettings[
              notificationSettingKey("server", serverId)
            ]
          : undefined,
        now: Date.now(),
      },
      voiceJoinState,
      channelId,
    );
    voiceJoinState = plan.state;
    for (const action of plan.actions) {
      applyVoiceJoinAction(action, (closedId) => {
        voiceJoinState = closeVoiceJoinCard(voiceJoinState, closedId);
      });
    }
  };

  /**
   * This account lost `serverId`. Only what is in that server ends: a DM call
   * or a call elsewhere carries on. Several events can report one removal, so
   * a second pass finds nothing left to end.
   */
  const loseServer = (serverId: string) => {
    const state = get();
    if (state.activeChannelId && state.activeServerId === serverId) {
      unsubscribeChannel(state.activeChannelId);
    }
    if (hasVoiceSessionOn(serverId)) {
      sendGateway({ op: GatewayOp.VoiceChannelLeave, d: {} });
      window.dispatchEvent(new CustomEvent("force-voice-disconnect"));
    }
    dropStandbysOnServer(serverId);
    dispatch({ type: "REMOVE_SERVER", serverId });
  };

  const handleDispatch = (d: { event: string; data?: any; seq?: number }) => {
    if (import.meta.env.DEV) chatLog.info(`Event: ${d.event}`, d.data);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("chat-gateway-event", { detail: d }),
      );
    }
    switch (d.event) {
      case "MESSAGE_CREATE": {
        const msg = d.data as Message;
        dispatch({ type: "APPEND_MESSAGE", message: msg });
        // The other person wrote in a DM whose "who can DM you" setting
        // refused us: the server now lets us reply, so the composer opens.
        if (msg.author_id && msg.author_id !== get().user?.id) {
          useDmBlockStore.getState().clearNotAccepting(msg.channel_id);
        }
        dispatch({
          type: "CLEAR_TYPING",
          channelId: msg.channel_id,
          userId: msg.author_id,
        });
        dispatch({
          type: "UPDATE_LAST_MESSAGE",
          channelId: msg.channel_id,
          timestamp: msg.created_at,
        });

        const state = get();
        const isKnown =
          state.channels.some((c) => c.id === msg.channel_id) ||
          state.dmChannels.some((d) => d.id === msg.channel_id);
        if (!isKnown) {
          actions.loadDmChannels();
        }

        // Only the mounted chat view knows whether the reader saw this row.
        break;
      }
      case "MESSAGE_UPDATE":
        dispatch({
          type: "UPDATE_MESSAGE",
          id: d.data.id,
          content: d.data.content,
          updated_at: d.data.updated_at,
          content_revision: d.data.content_revision,
          embeds: d.data.embeds,
        });
        break;
      case "MESSAGE_DELETE":
        dispatch({ type: "DELETE_MESSAGE", id: d.data.id });
        break;
      case "TYPING_START": {
        const { channel_id, user_id: uid } = d.data;
        if (!uid) break;
        // Someone we blocked types unseen.
        if (hasBlocked(get().relationships, uid)) break;

        dispatch({ type: "SET_TYPING", channelId: channel_id, userId: uid });
        const timerKey = `${channel_id}:${uid}`;
        const existing = typingTimers.get(timerKey);
        if (existing) clearTimeout(existing);
        typingTimers.set(
          timerKey,
          setTimeout(() => {
            dispatch({
              type: "CLEAR_TYPING",
              channelId: channel_id,
              userId: uid,
            });
            typingTimers.delete(timerKey);
          }, 8000),
        );
        break;
      }
      case "REACTION_ADD":
        dispatch({
          type: "ADD_REACTION",
          messageId: d.data.message_id,
          emoji: d.data.emoji,
          userId: d.data.user_id,
        });
        break;
      case "REACTION_REMOVE":
        dispatch({
          type: "REMOVE_REACTION",
          messageId: d.data.message_id,
          emoji: d.data.emoji,
          userId: d.data.user_id,
        });
        break;
      case "PRESENCE_UPDATE":
        dispatch({
          type: "UPDATE_USER_STATUS",
          userId: d.data.user_id,
          status: d.data.status,
          customStatus: d.data.custom_status,
          platforms: d.data.platforms
            ? normalizePresencePlatforms(d.data.platforms)
            : undefined,
          gameActivity: readGameActivity(d.data.game_activity),
        });
        if (d.data.status === "offline") {
          dispatch({ type: "USER_OFFLINE", userId: d.data.user_id });
          // A ring goes on: they may only be invisible, and the server ends
          // it (CALL_RING_STOP) once nobody is left to answer or cancel it.
        } else {
          dispatch({ type: "USER_ONLINE", userId: d.data.user_id });
        }
        break;
      case "PRESENCE_LIST":
        if (Array.isArray(d.data.users)) {
          dispatch({
            type: "SET_PRESENCE_USERS",
            users: d.data.users.map(
              (user: {
                user_id: string;
                status?: "online" | "idle" | "dnd" | "offline";
                custom_status?: string | null;
                platforms?: PresencePlatform[];
                game_activity?: unknown;
              }) => ({
                userId: user.user_id,
                status: user.status ?? "online",
                customStatus: user.custom_status,
                platforms: normalizePresencePlatforms(user.platforms),
                gameActivity: readGameActivity(user.game_activity),
              }),
            ),
          });
        } else {
          dispatch({
            type: "SET_ONLINE_USERS",
            userIds: d.data.user_ids ?? [],
          });
        }
        break;
      case "GUILD_MEMBER_ADD":
        if (d.data.user?.id === get().user?.id && d.data.server_id) {
          sendWhenReady({
            op: GatewayOp.ServerSubscribe,
            d: { server_id: d.data.server_id },
          });
          void actions.loadServers();
          void actions.loadChannels(d.data.server_id, { force: true });
          void actions.loadMembers(d.data.server_id, { force: true });
        }
        dispatch({
          type: "ADD_MEMBER",
          serverId: d.data.server_id,
          member: { user: d.data.user, roles: d.data.roles ?? [] },
        });
        // Presence events alone say who is connected.
        break;
      case "GUILD_MEMBER_REMOVE": {
        const removedUserId = d.data.user_id;
        const removedServerId = d.data.server_id;
        const state = get();

        if (removedUserId === state.user?.id) {
          loseServer(removedServerId);
        } else {
          dispatch({
            type: "REMOVE_MEMBER",
            serverId: removedServerId,
            userId: removedUserId,
          });
        }
        break;
      }
      case "GUILD_MEMBER_UPDATE": {
        const p = d.data as {
          server_id: string;
          user_id: string;
          roles?: Role[];
        };
        dispatch({
          type: "UPDATE_MEMBER_ROLES",
          serverId: p.server_id,
          userId: p.user_id,
          roles: p.roles,
        });
        break;
      }
      case "USER_SERVERS_UPDATE": {
        const payload = d.data as {
          action?: "upsert" | "remove" | "refresh";
          server?: Server;
          server_id?: string;
        };
        const serverId = payload.server?.id ?? payload.server_id ?? null;

        if (payload.action === "remove" && serverId) {
          loseServer(serverId);
          break;
        }

        if (payload.server) {
          dispatch({ type: "ADD_SERVER", server: payload.server });
        }

        if (serverId) {
          sendWhenReady({
            op: GatewayOp.ServerSubscribe,
            d: { server_id: serverId },
          });
          void actions.loadChannels(serverId, { force: true });
          void actions.loadMembers(serverId, { force: true });
        }

        void actions.loadServers();
        break;
      }
      case "USER_PROFILE_UPDATE": {
        const p = d.data as {
          user_id: string;
          username?: string;
          display_name?: string;
          avatar_url?: string;
          avatar_display?:
            | import("@/lib/avatar-display").AvatarDisplay
            | string
            | null;
          banner_url?: string;
          banner_content_type?: string;
          nameplate_url?: string;
          nameplate_content_type?: string;
          profile_accent_color?: string | null;
          profile_background_color?: string | null;
          profile_banner_color?: string | null;
          display_name_style?:
            | import("@/lib/profile-customization").DisplayNameStyle
            | string
            | null;
          theme_preference?: string | null;
          theme_sync_enabled?: boolean;
          theme_family?: string | null;
          theme_mode?: string | null;
          media_content_filter?:
            | import("@/lib/media-content-filter").MediaContentFilter
            | null;
          bio?: string | null;
          pronouns?: string | null;
          /** Own sessions only (the profile route sends it to the user). */
          share_activity?: boolean;
          /** Own sessions only, like share_activity. */
          voice_join_notify?: boolean;
          /** Own sessions only, like share_activity. */
          dm_permission?: string;
          updated_at?: string;
        };
        if (p.voice_join_notify !== undefined && p.user_id === get().user?.id) {
          applyVoiceJoinNotifyUpdate(p.user_id, p.voice_join_notify);
        }
        dispatch({
          type: "UPDATE_MEMBER_PROFILE",
          userId: p.user_id,
          username: p.username,
          display_name: p.display_name,
          avatar_url: p.avatar_url,
          avatar_display: p.avatar_display,
          banner_url: p.banner_url,
          banner_content_type: p.banner_content_type,
          nameplate_url: p.nameplate_url,
          nameplate_content_type: p.nameplate_content_type,
          profile_accent_color: p.profile_accent_color,
          profile_background_color: p.profile_background_color,
          profile_banner_color: p.profile_banner_color,
          display_name_style: p.display_name_style,
          theme_preference: p.theme_preference,
          theme_sync_enabled: p.theme_sync_enabled,
          theme_family: p.theme_family,
          theme_mode: p.theme_mode,
          media_content_filter: p.media_content_filter,
          bio: p.bio ?? undefined,
          pronouns: p.pronouns ?? undefined,
          share_activity:
            typeof p.share_activity === "boolean"
              ? p.share_activity
              : undefined,
          dm_permission: isDmPermission(p.dm_permission)
            ? p.dm_permission
            : undefined,
          updated_at: p.updated_at,
        });
        break;
      }
      case "PROFILE_BOARD_UPDATE":
        emitProfileBoardUpdate(d.data);
        break;
      case "GUILD_UPDATE":
        dispatch({
          type: "UPDATE_SERVER",
          serverId: d.data.id,
          updates: d.data,
        });
        break;
      case "GUILD_DELETE":
        loseServer(d.data.id);
        break;
      case "CHANNEL_UPDATE": {
        const { server_id, channel } = d.data as {
          server_id?: string;
          channel?: Channel;
        };
        if (channel?.id) {
          dispatch({ type: "UPSERT_CHANNEL", channel });
        } else if (server_id) {
          actions.loadChannels(server_id, { force: true });
        }
        break;
      }
      case "CHANNEL_DELETE": {
        const { id, server_id } = d.data;
        const state = get();
        dispatch({ type: "REMOVE_CHANNEL", channelId: id });
        if (state.activeServerId === server_id) {
          if (state.activeChannelId === id) {
            dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: null });
          }
        }
        break;
      }
      case "RELATIONSHIP_ADD":
        dispatch({ type: "ADD_RELATIONSHIP", relationship: d.data });
        break;
      case "RELATIONSHIP_REMOVE":
        dispatch({ type: "REMOVE_RELATIONSHIP", userId: d.data.user_id });
        break;
      case "DM_CHANNEL_CREATE":
        dispatch({ type: "ADD_DM_CHANNEL", dmChannel: d.data });
        break;
      case "READ_STATE_UPDATE":
        actions.receiveReadState(
          d.data.channel_id,
          d.data.last_read_at,
          d.data.mark_unread === true,
        );
        break;
      case "NOTIFICATIONS_READ":
        dispatch({
          type: "MARK_NOTIFICATIONS_READ",
          ids: Array.isArray(d.data.ids) ? d.data.ids : undefined,
          all: !!d.data.all,
        });
        break;
      case "NOTIFICATION_SETTINGS_UPDATE":
        actions.applyNotificationSetting(d.data);
        break;
      case "NOTIFICATIONS_CLEAR":
        dispatch({
          type: "CLEAR_NOTIFICATIONS",
          clearedAt:
            typeof d.data.cleared_at === "string"
              ? d.data.cleared_at
              : undefined,
        });
        break;
      case "MESSAGE_PIN":
        dispatch({
          type: "PIN_MESSAGE",
          messageId: d.data.id,
          pinned: true,
          fullMessage: d.data,
        });
        break;
      case "MESSAGE_UNPIN":
        dispatch({
          type: "PIN_MESSAGE",
          messageId: d.data.id,
          pinned: false,
          channelId: d.data.channel_id,
        });
        break;
      case "VOICE_CHANNEL_STATES":
        voiceSnapshotSeen = true;
        clearVoiceSnapshotTimer();
        dispatch({
          type: "SET_VOICE_CHANNEL_STATES",
          states: d.data.voice_states ?? {},
          startedAt: d.data.voice_started_at ?? {},
          spatialStates: d.data.spatial_audio_states ?? {},
        });
        break;
      case "VOICE_CHANNEL_STATE_UPDATE": {
        const prevMembers = get().voiceChannelStates[d.data.channel_id] ?? [];
        const nextMembers = d.data.members ?? [];
        dispatch({
          type: "UPDATE_VOICE_CHANNEL_STATE",
          channelId: d.data.channel_id,
          members: nextMembers,
          startedAt: d.data.started_at ?? null,
          spatialAudioState: d.data.spatial_audio_state,
        });

        const myId = get().user?.id ?? appUserId;

        showVoiceJoinCard(d.data.channel_id, prevMembers, nextMembers, myId);

        // Ignore state replays while we are rebuilding after a normal gateway reconnect.
        if (!areReconnectSoundsSuppressed()) {
          const sound = getVoiceChannelPresenceSound(
            prevMembers,
            nextMembers,
            myId,
          );
          if (sound === "join") playVoiceJoin();
          else if (sound === "leave") playVoiceLeave();
        }

        break;
      }
      case "NOTIFICATION_CREATE": {
        const notif = d.data as AppNotification;
        const clearedAt = get().notificationsClearedAt;
        if (
          clearedAt &&
          typeof notif.created_at === "string" &&
          notif.created_at <= clearedAt
        ) {
          break;
        }
        if (get().notifications.some((existing) => existing.id === notif.id)) {
          break;
        }
        dispatch({ type: "ADD_NOTIFICATION", notification: notif });

        // The server already filters the inbox by level and mute; this
        // covers a change made since it decided (another device, a mute
        // that just started).
        const wanted = wantsNotification(
          notif.server_id
            ? {
                kind: "channel",
                channelId: notif.channel_id,
                serverId: notif.server_id,
              }
            : { kind: "dm", channelId: notif.channel_id },
          notif.type === "mention" || notif.type === "reply",
        );
        if (!wanted) break;

        // Play notification sound
        if (!areReconnectSoundsSuppressed()) playNotification();

        break;
      }

      // ── Call Events ──────────────────────────────────────────────────

      case "CALL_RING": {
        // Incoming call
        const {
          call_id,
          caller_id,
          caller_name,
          caller_username,
          caller_display_name,
          caller_avatar,
          channel_id,
        } = d.data;
        const callState = useCallStore.getState();
        const currentUser = get().user;

        // Automatically reject if we are already in another active call
        if (callState.status === "active" && callState.callId !== call_id) {
          sendWhenReady({ op: GatewayOp.CallDecline, d: { call_id } });
          return;
        }

        // Prefer the identified gateway user: the slug must match the
        // server's (socket-ticket getAuthorizedDmCallRoomSlug checks the
        // authenticated user), and the store user can lag or go stale on an
        // account switch.
        const myId = appUserId || currentUser?.id;
        if (!myId) {
          chatLog.warn("Ignoring CALL_RING before the user id is known", {
            call_id,
          });
          break;
        }
        const voiceRoomId = dmCallRoomSlug(myId, caller_id);

        playRingStart();
        callState.setIncomingCall({
          callId: call_id,
          remoteUser: {
            id: caller_id,
            username: caller_username ?? caller_name,
            display_name: caller_display_name ?? caller_name,
            avatar_url: caller_avatar,
          },
          channelId: channel_id,
          voiceRoomId,
        });
        startRingDeadline(call_id, Date.now());

        break;
      }
      case "CALL_RINGING": {
        // Outgoing call is officially ringing on their end
        const {
          call_id,
          callee_id,
          callee_name,
          callee_username,
          callee_display_name,
          callee_avatar,
          channel_id,
        } = d.data;
        // Another session of ours placed the call: it rings and joins
        // there, not here.
        if (initiatingChannelId !== channel_id) break;
        initiatingChannelId = null;
        if (initiatingLeft) {
          sendWhenReady({ op: GatewayOp.CallEnd, d: { call_id } });
          break;
        }
        ownCallId = call_id;
        const callState = useCallStore.getState();
        const currentUser = get().user;

        const myId = appUserId || currentUser?.id;
        if (!myId) {
          chatLog.warn("Ignoring CALL_RINGING before the user id is known", {
            call_id,
          });
          break;
        }
        const voiceRoomId = dmCallRoomSlug(myId, callee_id);

        callState.setOutgoingCall({
          callId: call_id,
          remoteUser: {
            id: callee_id,
            username: callee_username ?? callee_name,
            display_name: callee_display_name ?? callee_name,
            avatar_url: callee_avatar,
          },
          channelId: channel_id,
          voiceRoomId,
        });
        playOutgoingRingStart();
        // From the op 36: this frame may be a replay from long ago.
        startRingDeadline(call_id, initiateSentDate);

        // Navigate caller to the DM channel (replaces the old OutgoingCallModal overlay)
        openDm(channel_id);
        break;
      }
      case "CALL_RING_STOP": {
        const { call_id, reason } = d.data;
        const callState = useCallStore.getState();

        // A stop for a different call (e.g. the ring we auto-declined while
        // busy) must not touch the call we are in.
        if (callState.callId && call_id && callState.callId !== call_id) {
          break;
        }

        // Timers stand still while the computer sleeps, so look here too.
        if (call_id && endOverdueRing()) break;

        // A call joined again after a reload has no id, so a stop that names
        // one is about another ring, unless this tab started that ring.
        // Without a channel there is no call, only a leftover state to clear.
        if (
          callState.status === "active" &&
          !callState.callId &&
          callState.channelId &&
          call_id &&
          call_id !== ownCallId
        ) {
          break;
        }

        // A null id is our op 36 being refused (busy, unavailable, blocked,
        // or the callee's "who can DM you" setting, which sends its sentence).
        // It never rang, so whatever is on screen is another ring or call.
        if (call_id === null) {
          const left = initiatingChannelId !== null && initiatingLeft;
          initiatingChannelId = null;
          if (left) break;
          if (reason === "busy") {
            toast.error(CALL_BUSY_COPY, { account: true });
          } else if (reason === "unavailable") {
            toast.error(CALL_UNAVAILABLE_COPY, { account: true });
          } else if (reason === "blocked") {
            toast.error(CALL_BLOCKED_COPY, { account: true });
          } else if (reason === RING_NOT_ACCEPTING_REASON) {
            const message = (d.data as { message?: unknown }).message;
            toast.error(
              typeof message === "string" && message.trim()
                ? message
                : dmNotAcceptingCall(null),
              { account: true },
            );
          }
          break;
        }

        playRingStop();
        playOutgoingRingStop();

        // Accepted: the call goes on. A caller whose ring timed out or was
        // declined is already in the call room and stays there, so they can
        // retry or leave manually.
        const callGoesOn =
          reason === "accepted" ||
          (callState.status === "ringing_outgoing" &&
            (reason === "timeout" || reason === "declined"));
        const ours =
          callState.hasJoinedSFU || (call_id !== null && call_id === ownCallId);
        if (callGoesOn && ours) {
          // Active: the duration timer starts, the remoteUser stays for the
          // lobby UI, and CallVoiceManager joins the room.
          if (reason === "accepted") playCallConnect();
          // A server voice channel joined since the ring went out ends here.
          if (callState.status === "ringing_outgoing") {
            window.dispatchEvent(new CustomEvent("force-voice-disconnect"));
          }
          callState.acceptCall();
        } else if (callGoesOn) {
          // Another session of ours answered or placed it: the ring ends
          // here without joining (no microphone, no tones).
          if (
            callState.status === "ringing_incoming" ||
            callState.status === "ringing_outgoing"
          ) {
            callState.endCall(
              reason === "accepted" ? "answered_elsewhere" : reason,
            );
          }
        } else {
          // Otherwise, the ring was cancelled, declined (for callee), or timed out (for callee).
          const wasActive = callState.status !== "idle";

          if (
            wasActive &&
            reason !== "busy" &&
            reason !== "unavailable" &&
            reason !== "blocked" &&
            reason !== RING_NOT_ACCEPTING_REASON &&
            reason !== "invalid" &&
            reason !== "declined"
          ) {
            playCallEnd();
          }
          callState.endCall(reason);
        }
        break;
      }
    }
  };

  let hasConnectedBefore = false;
  let releaseReconnectSoundSuppression: (() => void) | null = null;

  const sendIdentify = () => {
    if (!appUserId) return;
    sendGateway({
      op: GatewayOp.Identify,
      d: {
        name: "ChatClient",
        platform: getCurrentPresencePlatform(),
        supports_voice_state_deltas: true,
      },
    });
    identified = true;
  };

  const handleGatewayReady = (sessionId?: string) => {
    // The voice snapshot comes again after every Ready, unless nobody is in
    // a voice channel; then the quiet window opens the gate.
    voiceSnapshotSeen = false;
    clearVoiceSnapshotTimer();
    voiceSnapshotTimer = setTimeout(() => {
      voiceSnapshotTimer = null;
      voiceSnapshotSeen = true;
    }, VOICE_SNAPSHOT_QUIET_MS);
    if (sessionId) {
      gatewaySessionId = sessionId;
      lastReceivedSeq = 0;
    }
    resumeInFlight = false;
    identified = true;
    dispatch({ type: "SET_CONNECT_STEP", step: 3 });
    const currentStatus = get().user?.status;
    if (currentStatus && currentStatus !== "online") {
      sendGateway({
        op: GatewayOp.PresenceUpdate,
        d: { status: currentStatus },
      });
    }
    if (gameActivityUsed) {
      sendGateway({
        op: GatewayOp.ActivityUpdate,
        d: { game_activity: gameActivity },
      });
    }
    socket.markReady();
    // A Resumed comes after the replayed frames, so the CALL_RINGING of an
    // op 36 the server took has been taken up by now; a Ready starts a
    // session it never reaches. One still awaited was lost with the old
    // socket, and waiting on would take up a later call another session of
    // ours places in that DM.
    initiatingChannelId = null;
    // The stop of a ring from the old session may be lost with it. One that
    // still rings us comes again after this Ready.
    const { status, callId } = useCallStore.getState();
    const ringingOut = status === "ringing_outgoing";
    if (sessionId && (ringingOut || status === "ringing_incoming")) {
      if (ringingOut && callId) {
        // They may have answered it just now. An answer of ours to a ring
        // that comes again still counts.
        ownCallId = null;
        sendGateway({ op: GatewayOp.CallEnd, d: { call_id: callId } });
      }
      endRing();
    }

    const servers = get().servers;
    for (const server of servers) {
      subscribeServer(server.id);
    }

    const activeChannel = get().activeChannelId;
    if (activeChannel) {
      subscribeChannel(activeChannel);
    }

    if (hasConnectedBefore) {
      chatLog.info("Reconnected — reloading data");
      dispatch({ type: "MARK_MESSAGE_CACHES_STALE" });
      releaseReconnectSoundSuppression?.();
      const release = beginReconnectSoundSuppression();
      releaseReconnectSoundSuppression = release;

      const history = activeChannel && historyToRefresh(activeChannel);
      void Promise.allSettled([
        actions.bootstrapChat({ deferNonCritical: true }),
        history instanceof Promise
          ? history
          : !activeChannel
            ? Promise.resolve()
            : history
              ? actions.loadMessages(activeChannel, undefined, { history })
              : actions.loadMessages(activeChannel),
      ]).finally(() => {
        release();
        if (releaseReconnectSoundSuppression === release) {
          releaseReconnectSoundSuppression = null;
        }
      });
    }
    hasConnectedBefore = true;
  };

  const handleGatewayMessage = (msg: ChatGatewayServerMessage) => {
    switch (msg.op) {
      case GatewayOp.Hello: {
        // The lifecycle has started the heartbeat from this Hello.
        if (gatewaySessionId && hasConnectedBefore) {
          resumeInFlight = true;
          sendGateway({
            op: GatewayOp.Resume,
            d: { session_id: gatewaySessionId, seq_ack: lastReceivedSeq },
          });
        } else {
          sendIdentify();
        }
        break;
      }
      case GatewayOp.Ready: {
        handleGatewayReady(msg.d.participant_id);
        break;
      }
      case GatewayOp.Dispatch: {
        handleDispatch(msg.d);
        break;
      }
      case GatewayOp.Resumed:
        handleGatewayReady();
        break;
      case GatewayOp.Error: {
        const { code, op } = msg.d;
        if (
          code === GatewayCloseCode.RateLimited &&
          op === GatewayOp.CallInitiate
        ) {
          initiatingChannelId = null;
          toast.error("Too many calls in a row. Try again in a minute.", {
            account: true,
          });
        } else if (resumeInFlight && code === GatewayCloseCode.SessionInvalid) {
          // Unknown session or continuity lost: Identify and reconcile.
          resumeInFlight = false;
          gatewaySessionId = null;
          lastReceivedSeq = 0;
          identified = false;
          sendIdentify();
        } else if (
          resumeInFlight &&
          code === GatewayCloseCode.AdmissionRejected
        ) {
          resumeInFlight = false;
          gatewaySessionId = null;
          lastReceivedSeq = 0;
        }
        break;
      }
    }
  };

  /**
   * The page came back (visible again, or the network returned). Timers were
   * throttled or frozen while it was away, so do not wait for them: reconnect
   * now if a retry is pending, and probe an open socket that may have died
   * while the tab slept.
   */
  const wake = () => {
    // A refused session (signed out, or Kova was unreachable when it was
    // refused) is checked again first: it is what brings the user id back.
    if (isOffline()) return;
    void recheckAppSession().then((token) => {
      if (!token || !appUserId) return;
      if (gatewayOwner && accountIsCurrent(gatewayOwner)) socket.wake();
      // A new sign-in replaced the account this socket was bound to.
      else initGateway(appUserId);
    });
  };

  const retry = () => {
    if (isOffline()) return;
    void recheckAppSession().then((token) => {
      if (!token || !appUserId) return;
      if (!gatewayOwner || !accountIsCurrent(gatewayOwner)) {
        initGateway(appUserId);
        return;
      }
      if (socket.isStopped) socket.connect();
      else socket.wake();
    });
  };

  const disconnectGateway = () => {
    socket.stop();
    initiatingChannelId = null;
    clearVoiceSnapshotTimer();
    releaseReconnectSoundSuppression?.();
    releaseReconnectSoundSuppression = null;
    resetSubscriptions();
    identified = false;
    gatewaySessionId = null;
    lastReceivedSeq = 0;
    resumeInFlight = false;
    dispatch({ type: "SET_CONNECTED", connected: false });
    dispatch({ type: "SET_RECONNECT_ATTEMPT", attempt: 0 });
    authFailureShown = false;
    dispatch({ type: "SET_GATEWAY_FAILURE", failure: null });
    // connectStep stays at 3 once Ready has been seen: the store keeps its
    // data, so coming back to /chat is a reconnect (the strip), not a cold
    // load. A first load that never got there starts over from step 0.
    if (!hasConnectedBefore) dispatch({ type: "SET_CONNECT_STEP", step: 0 });
  };

  /**
   * Losing the user id (the session was refused and is being recovered, or
   * is gone) is not a different user: what is on screen is still theirs,
   * and their next Ready is a reconnect that reloads it. Only another user
   * id starts over.
   */
  const noteUser = (userId: string | null | undefined) => {
    if (!userId) return;
    if (lastUserId && userId !== lastUserId) {
      hasConnectedBefore = false;
      // A different user: nothing on screen is theirs, so the next connect
      // is a cold load again.
      dispatch({ type: "SET_CONNECT_STEP", step: 0 });
      gatewaySessionId = null;
      lastReceivedSeq = 0;
      resumeInFlight = false;
    }
    lastUserId = userId;
  };

  const initGateway = (userId: string | null | undefined) => {
    const current = readAuthState();
    if (
      getAppSessionState() === "storage-unavailable" ||
      getAppSessionState() === "signed-out" ||
      (current?.userId && current.userId !== userId) ||
      // A new account generation nobody has named yet (a wake, a retry) is
      // not bound as the account the socket had: the chat names it first.
      (gatewayOwner !== undefined &&
        gatewayOwner !== accountSignal() &&
        !current?.userId)
    )
      return;
    const owner = accountSignal();
    if (gatewayOwner !== owner) {
      gatewayOwner = owner;
      owner.addEventListener(
        "abort",
        () => {
          if (gatewayOwner !== owner) return;
          disconnectGateway();
          // A confirmed sign-out ends the socket: say so, as a refusal would.
          if (getAppSessionState() === "signed-out" && !authFailureShown) {
            authFailureShown = true;
            dispatch({ type: "SET_GATEWAY_FAILURE", failure: "auth" });
          }
        },
        { once: true },
      );
    }
    if (appUserId !== userId && socket.isActive) {
      disconnectGateway();
    }
    noteUser(userId);
    appUserId = userId;
    if (!isOffline()) socket.connect();
  };

  const setGatewayUserId = (userId: string | null | undefined) => {
    // The id going missing while the session is not known to be signed out
    // (the SDK still loading or refetching, or the route answering "web" on a
    // client rerun) is not a sign-out: keep the socket and the user it is
    // for. A real sign-out ends at "signed-out", or leaves the page.
    if (
      !userId &&
      appUserId &&
      gatewayOwner &&
      accountIsCurrent(gatewayOwner) &&
      getAppSessionState() !== "signed-out"
    ) {
      chatLog.info("Keeping the gateway user through a missing user id");
      return;
    }
    if (appUserId !== userId) {
      if (socket.isActive) {
        disconnectGateway();
      } else {
        // A retry pending for the previous user is not wanted any more.
        socket.stop();
      }
    }
    noteUser(userId);
    appUserId = userId;
    if (userId && !identified && socket.isOpen) {
      chatLog.info("Sending identify after the user id became available", {
        userId,
        gatewayReady: socket.isReady,
      });
      sendGateway({
        op: GatewayOp.Identify,
        d: {
          name: "ChatClient",
          platform: getCurrentPresencePlatform(),
          supports_voice_state_deltas: true,
        },
      });
      identified = true;
    }
  };

  /** Sends now or queues for the next Ready; false only if a send failed. */
  const sendWhenReady = (msg: OutboundFrame) => socket.sendWhenReady(msg);

  const subscribeChannel = (channelId: string) => {
    if (subscribedChannelId === channelId) return;
    if (subscribedChannelId) {
      sendWhenReady({
        op: GatewayOp.ChannelUnsubscribe,
        d: { channel_id: subscribedChannelId },
      });
    }
    subscribedChannelId = channelId;
    sendWhenReady({
      op: GatewayOp.ChannelSubscribe,
      d: { channel_id: channelId },
    });
  };

  const unsubscribeChannel = (channelId: string) => {
    if (subscribedChannelId !== channelId) return;
    subscribedChannelId = null;
    sendWhenReady({
      op: GatewayOp.ChannelUnsubscribe,
      d: { channel_id: channelId },
    });
  };

  const subscribeServer = (serverId: string) => {
    if (subscribedServerIds.has(serverId)) return;
    subscribedServerIds.add(serverId);
    sendWhenReady({
      op: GatewayOp.ServerSubscribe,
      d: { server_id: serverId },
    });
  };

  return {
    initGateway,
    disconnectGateway,
    wake,
    retry,
    setGatewayUserId,
    getSessionId: () => gatewaySessionId,
    subscribeChannel,
    unsubscribeChannel,
    subscribeServer,
    sendVoiceChannelJoin: (
      channelId: string,
      selfMute?: boolean,
      startedAt?: number | null,
    ) =>
      sendWhenReady({
        op: GatewayOp.VoiceChannelJoin,
        d: {
          channel_id: channelId,
          self_mute: selfMute ?? true,
          started_at: startedAt ?? undefined,
          // Moved here by a moderator: the grant stands in for CONNECT.
          move_grant: voiceMoveGrantFor(channelId),
        },
      }),
    sendVoiceChannelLeave: (channelId?: string) =>
      sendWhenReady({
        op: GatewayOp.VoiceChannelLeave,
        d: { channel_id: channelId },
      }),
    sendVoiceStateUpdate: (data) =>
      sendWhenReady({ op: GatewayOp.VoiceStateUpdate, d: data }),
    sendGateway,
    // Every way to start a call comes through here. The call this tab is in
    // makes room for the new one, as the switch dialog says.
    sendCallInitiate: (targetUserId, channelId, leaveVoice) => {
      // Without a fresh roster nobody knows whether they are in the call.
      if (!socket.isReady || !voiceSnapshotSeen) {
        toast.error("Not connected. Try calling again in a moment.", {
          id: "start-call",
          account: true,
        });
        return;
      }
      const current = useCallStore.getState();
      // Starting another call would drop the ring here without an answer.
      if (current.status === "ringing_incoming") {
        sayIncomingCallFirst();
        return;
      }
      // A second press while the first ring waits for its answer: the server
      // would refuse it ("busy"), and that would end the first one here.
      if (
        initiatingChannelId !== null &&
        performance.now() - initiateSentAt < CALL_ANSWER_WAIT_MS
      ) {
        return;
      }
      const ringingOut = current.status === "ringing_outgoing";
      const inCall = ringingOut || current.status === "active";
      // The other person, if they are in the DM's call now.
      const there = get().voiceChannelStates[channelId]?.find(
        (member) =>
          member.user_id === targetUserId && !isVoiceMemberReconnecting(member),
      );
      if (inCall && current.channelId === channelId) {
        if (ringingOut) return;
        // Both are in it. Alone in it (a ring they declined or missed), this
        // is the way to ring them again.
        if (current.hasJoinedSFU && there) return;
      }
      leaveVoice?.();
      // The server refuses a second ring ("busy") while the first one is up.
      if (ringingOut && current.callId) {
        sendWhenReady({
          op: GatewayOp.CallEnd,
          d: { call_id: current.callId },
        });
      }
      const leaveCurrent = () => {
        if (!inCall) return;
        if (ringingOut) playOutgoingRingStop();
        // They may have answered the old ring just now.
        ownCallId = null;
        current.endCall("switched");
      };
      // They are in the call already: join it, as "Join voice" does. Their
      // app declines a ring for it, which would read as a declined call.
      const myId = appUserId || get().user?.id;
      if (there && myId) {
        // An answer to an earlier ring that comes this late is not ours.
        initiatingChannelId = null;
        leaveCurrent();
        current.joinRunningCall({
          remoteUser: callUserOfVoiceMember(there),
          channelId,
          voiceRoomId: dmCallRoomSlug(myId, targetUserId),
          joinedAt: Date.now(),
        });
        openDm(channelId);
        return;
      }
      initiatingChannelId = channelId;
      initiatingLeft = false;
      initiateSentAt = performance.now();
      initiateSentDate = Date.now();
      const sent = sendWhenReady({
        op: GatewayOp.CallInitiate,
        d: { target_user_id: targetUserId, channel_id: channelId },
      });
      if (!sent) {
        initiatingChannelId = null;
        return;
      }
      leaveCurrent();
    },
    sendCallAccept: (callId: string) => {
      // An own call that has not rung yet gives way to this one.
      initiatingLeft = true;
      ownCallId = callId;
      sendWhenReady({ op: GatewayOp.CallAccept, d: { call_id: callId } });
    },
    sendCallDecline: (callId: string) => {
      // Accepted before, perhaps: that reply is nothing to us any more.
      if (ownCallId === callId) ownCallId = null;
      sendWhenReady({ op: GatewayOp.CallDecline, d: { call_id: callId } });
    },
    sendCallEnd: (callId: string) =>
      sendWhenReady({ op: GatewayOp.CallEnd, d: { call_id: callId } }),
    leaveOwnRing: () => {
      initiatingLeft = true;
      const { status, callId, endCall } = useCallStore.getState();
      if (status !== "ringing_outgoing") return;
      if (callId) {
        sendWhenReady({ op: GatewayOp.CallEnd, d: { call_id: callId } });
      }
      playOutgoingRingStop();
      // They may have answered it just now.
      ownCallId = null;
      endCall("switched");
    },
    setGameActivity: (activity: GameActivity | null) => {
      if (activity === null && gameActivity === null) return;
      gameActivity = activity;
      gameActivityUsed = true;
      // Ready and Resumed send it when the socket is not ready yet.
      if (socket.isReady) {
        sendGateway({
          op: GatewayOp.ActivityUpdate,
          d: { game_activity: activity },
        });
      }
    },
  };
}

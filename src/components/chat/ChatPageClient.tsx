import ChannelSidebar from "@/components/chat/ChannelSidebar";
import ThemePreferenceBootstrap from "@/components/ThemePreferenceBootstrap";
import { SidePanel } from "@/components/ui/side-panel";
import { isMobileViewport } from "@/hooks/useMediaQuery";
import { WebAppTitleBar } from "@/components/chat/AppTitleBar";
import { SiteAnnouncementBanner } from "@/components/chat/SiteAnnouncementBanner";
import { AppConnectionBanner } from "@/components/chat/ConnectionBanner";
import { EmptyState } from "@/components/ui/empty-state";
import ChatArea from "@/components/chat/ChatArea";
import DMSidebar from "@/components/chat/DMSidebar";
import FriendsView from "@/components/chat/FriendsView";
import ProfileModalHost from "@/components/chat/ProfileModalHost";
import ProfileStudioHost from "@/components/chat/ProfileStudioHost";
import { MobileNavigationSheet } from "@/components/chat/MobileNavigationSheet";
import ServerList from "@/components/chat/ServerList";
import UserPanel from "@/components/chat/UserPanel";
import { VoiceStandbyLauncher } from "@/components/chat/VoiceStandbyLauncher";
import { loadVoiceChannelView } from "@/components/chat/voice-channel-view-chunk";
import {
  silentPush,
  useChatPageLogic,
} from "@/components/chat/useChatPageLogic";
import {
  shouldShowStartCallModal,
  shouldShowVoiceSwitchModal,
} from "@/components/chat/voice-confirmation-preferences";
import { useBackButton } from "@/hooks/useBackButton";
import { cancelUnadoptedEarlyPromote } from "@/lib/voice/standby-registry";
import { promoteVoiceRowOnActivation } from "@/components/chat/voice-row-activation";
import {
  VOICE_JOIN_ACTION_EVENT,
  type VoiceJoinActionDetail,
} from "@/lib/voice-join-notify";
import { createNotificationMuteLookup } from "@/lib/notification-settings-client";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import {
  resolveStreamPreviewAutomation,
  type StreamPreviewAutomationState,
} from "@/lib/stream-preview-automation";
import { resumeSoundContext } from "@/lib/sounds";
import type { User } from "@/lib/types";
import { cn } from "@/lib/utils";
import { prewarmAudioContext } from "@/lib/voice/prewarm-audio-context";
import { useFollowVoiceMove } from "./useFollowVoiceMove";
import { REQUEST_JOIN_CALL_EVENT, type JoinCallRequest } from "./join-dm-call";
import { useJoinVoiceAfterLeave } from "./useJoinVoiceAfterLeave";
import { useChatActions, useChatStore } from "@/stores/chat-store";
import { useCallStore } from "@/stores/useCallStore";
import { useVoiceSettingsStore } from "@/stores/useVoiceSettingsStore";
import { warmLazyPanels } from "./lazy-panels";
import { getPersistentVoiceViewIdentity } from "./voice-session-view";
import { SoundBlockedDialog } from "./SoundBlockedDialog";
import { VoiceSurface } from "./VoiceSurface";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { lazy } from "@/lib/recoverable-lazy";
import { useShallow } from "zustand/shallow";

const CallVoiceManager = lazy(() =>
  import("@/components/chat/CallVoiceManager").then((mod) => ({
    default: mod.CallVoiceManager,
  })),
);
const FloatingStreamPreview = lazy(() => import("./FloatingStreamPreview"));
const IncomingCallModal = lazy(() =>
  import("@/components/chat/IncomingCallModal").then((mod) => ({
    default: mod.IncomingCallModal,
  })),
);
const InviteModal = lazy(() => import("@/components/chat/InviteModal"));
const ServerSettingsModal = lazy(
  () => import("@/components/chat/ServerSettingsModal"),
);
const StartCallModal = lazy(() =>
  import("@/components/chat/StartCallModal").then((mod) => ({
    default: mod.StartCallModal,
  })),
);
const VoiceChannelView = lazy(loadVoiceChannelView);
const VoiceSwitchModal = lazy(() =>
  import("@/components/chat/VoiceSwitchModal").then((mod) => ({
    default: mod.VoiceSwitchModal,
  })),
);
const VoiceAppsModal = lazy(() =>
  import("@/components/chat/VoiceAppsModal").then((mod) => ({
    default: mod.VoiceAppsModal,
  })),
);
const VoiceMediaManager = lazy(() =>
  import("@/components/chat/VoiceMediaManager").then((mod) => ({
    default: mod.VoiceMediaManager,
  })),
);

// The shop tab is not on screen when the shell first paints, so it does not
// ship with it.
const ShopView = lazy(() => import("@/components/chat/ShopView"));

function FloatingStreamPreviewHost(
  props: ComponentProps<typeof FloatingStreamPreview>,
) {
  return (
    <Suspense fallback={null}>
      <FloatingStreamPreview {...props} />
    </Suspense>
  );
}

const EMPTY_GRID_ITEMS: never[] = [];
const TAILWIND_SPACING_UNIT_PX = 4;
const SERVER_RAIL_SPACING_UNITS = 15;
const SERVER_RAIL_WIDTH_PX =
  SERVER_RAIL_SPACING_UNITS * TAILWIND_SPACING_UNIT_PX;
const CHANNEL_SIDEBAR_MIN_SPACING_UNITS = 52;
const CHANNEL_SIDEBAR_DEFAULT_SPACING_UNITS = 66;
const CHANNEL_SIDEBAR_MAX_SPACING_UNITS = 92;
const CHANNEL_SIDEBAR_RESIZE_STEP_PX = TAILWIND_SPACING_UNIT_PX * 2;
const CHANNEL_SIDEBAR_MIN_WIDTH_PX =
  CHANNEL_SIDEBAR_MIN_SPACING_UNITS * TAILWIND_SPACING_UNIT_PX;
const CHANNEL_SIDEBAR_DEFAULT_WIDTH_PX =
  CHANNEL_SIDEBAR_DEFAULT_SPACING_UNITS * TAILWIND_SPACING_UNIT_PX;
const CHANNEL_SIDEBAR_MAX_WIDTH_PX =
  CHANNEL_SIDEBAR_MAX_SPACING_UNITS * TAILWIND_SPACING_UNIT_PX;

function clampChannelSidebarWidth(width: number) {
  return Math.min(
    CHANNEL_SIDEBAR_MAX_WIDTH_PX,
    Math.max(CHANNEL_SIDEBAR_MIN_WIDTH_PX, width),
  );
}

function collectUnreadNotificationIds<
  T extends { id: string; is_read: boolean },
>(
  notifications: readonly T[],
  predicate: (notification: T) => boolean,
): string[] {
  const notificationIds: string[] = [];
  for (const notification of notifications) {
    if (!notification.is_read && predicate(notification)) {
      notificationIds.push(notification.id);
    }
  }
  return notificationIds;
}

export default function ChatPage() {
  const {
    servers,
    activeServerId,
    activeChannelId,
    dmHomeView,
    channels,
    categories,
    members,
    user,
    readStates,
    lastMessageAt,
    voiceChannelStates,
    channelsByServerId,
    dmChannels,
    serverMentionCounts,
    channelMentionCounts,
    relationships,
    notifications,
    notificationSettings,
    notificationSettingsNow,
  } = useChatStore(
    useShallow((s) => ({
      notificationSettings: s.notificationSettings,
      notificationSettingsNow: s.notificationSettingsNow,
      servers: s.servers,
      activeServerId: s.activeServerId,
      activeChannelId: s.activeChannelId,
      dmHomeView: s.dmHomeView,
      channels: s.channels,
      categories: s.categories,
      members: s.members,
      user: s.user,
      readStates: s.readStates,
      lastMessageAt: s.lastMessageAt,
      voiceChannelStates: s.voiceChannelStates,
      channelsByServerId: s.channelsByServerId,
      dmChannels: s.dmChannels,
      serverMentionCounts: s.serverMentionCounts,
      channelMentionCounts: s.channelMentionCounts,
      relationships: s.relationships,
      notifications: s.notifications,
    })),
  );
  const { dispatch, markChannelRead, markNotificationsRead, openDm } =
    useChatActions();

  const {
    ui,
    uiDispatch,
    voiceState,
    setVoiceState: _setVoiceState,
    localStreamState,
    setLocalStreamState,
    handleSelectServer,
    handleSelectChannel,
    closeVoiceTextChat,
    handleToggleVoiceTextChat,
    onVoiceJoin,
    onVoiceLeave,
    isDmMode,
    shouldSyncTheme,
    bootstrapSettled,
    setProfileUser,
  } = useChatPageLogic();
  useEffect(() => warmLazyPanels(), []);

  // ── Unified audio interaction modal ──────────────────────────────────────
  const [voiceAppsModal, setVoiceAppsModal] = useState<null | "activities">(
    null,
  );
  const [channelSidebarWidth, setChannelSidebarWidth] = useState(
    CHANNEL_SIDEBAR_DEFAULT_WIDTH_PX,
  );
  const [isChannelSidebarResizing, setIsChannelSidebarResizing] =
    useState(false);
  const channelSidebarResizeStateRef = useRef<{
    startWidth: number;
    startX: number;
  } | null>(null);

  const channelSidebarStyle = useMemo(
    () =>
      ({
        "--channel-sidebar-width": `${channelSidebarWidth}px`,
        "--left-nav-width": `${SERVER_RAIL_WIDTH_PX + channelSidebarWidth}px`,
      }) as CSSProperties,
    [channelSidebarWidth],
  );

  const {
    sidebarOpen,
    activeModal,
    showMembers,
    showVoiceTextChat,
    voiceJoinOnSelectChannelId,
    pendingJump,
  } = ui;

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeServerId),
    [servers, activeServerId],
  );
  const activeChannel = useMemo(
    () => (isDmMode ? null : channels.find((c) => c.id === activeChannelId)),
    [isDmMode, channels, activeChannelId],
  );
  const isVoiceChannel = activeChannel?.channel_type === "voice";

  const activeDm = useMemo(
    () => (isDmMode ? dmChannels.find((d) => d.id === activeChannelId) : null),
    [isDmMode, dmChannels, activeChannelId],
  );
  const channelDisplayName = isDmMode
    ? (activeDm?.recipient?.display_name ??
      activeDm?.recipient?.username ??
      activeDm?.name ??
      "")
    : (activeChannel?.name ?? "");
  const channelUsername = isDmMode
    ? (activeDm?.recipient?.username ?? "")
    : undefined;

  const currentUserPermissions = useMemo(
    () =>
      members
        .find((m) => m.user.id === user?.id)
        ?.roles?.reduce((total, r) => total | r.permissions, 0) ?? 0,
    [members, user?.id],
  );
  const localScreenItem = useMemo(
    () =>
      localStreamState?.gridItems.find(
        (item) => item.isLocal && item.type === "screen",
      ) ?? null,
    [localStreamState?.gridItems],
  );
  const watchedRemoteScreenItems = useMemo(
    () =>
      (localStreamState?.gridItems ?? []).filter(
        (item) =>
          item.type === "screen" &&
          !item.isLocal &&
          !!localStreamState?.watchedStreams?.[item.userId],
      ),
    [localStreamState?.gridItems, localStreamState?.watchedStreams],
  );
  const floatingPreviewUserId = user?.id ?? localScreenItem?.userId ?? "me";
  const floatingPreviewStream = localScreenItem?.stream ?? null;
  const floatingPreviewDisplayName =
    localScreenItem?.name ?? user?.display_name ?? user?.username ?? "You";
  const resolveVoiceContextUser = useCallback(
    (targetUserId: string): User | null => {
      if (targetUserId === user?.id && user) {
        return user;
      }

      const memberUser = members.find(
        (member) => member.user.id === targetUserId,
      )?.user;
      if (memberUser) {
        return memberUser;
      }

      const voiceParticipant = voiceState.channelId
        ? (voiceChannelStates[voiceState.channelId] ?? []).find(
            (member) => member.user_id === targetUserId,
          )
        : null;
      if (voiceParticipant) {
        return {
          id: targetUserId,
          username:
            voiceParticipant.username ??
            voiceParticipant.display_name ??
            voiceParticipant.name ??
            targetUserId,
          display_name:
            voiceParticipant.display_name ?? voiceParticipant.name ?? null,
          avatar_url: voiceParticipant.avatar_url ?? null,
          avatar_display: voiceParticipant.avatar_display ?? null,
        };
      }

      const gridItem = localStreamState?.gridItems.find(
        (item) => item.userId === targetUserId,
      );
      if (gridItem) {
        const baseName = gridItem.name.replace(/'s Stream$/, "");
        return {
          id: targetUserId,
          username: baseName || targetUserId,
          display_name: baseName || null,
          avatar_url: gridItem.avatar ?? null,
          avatar_display: gridItem.avatarDisplay ?? null,
        };
      }

      return {
        id: targetUserId,
        username: targetUserId,
      };
    },
    [
      localStreamState?.gridItems,
      members,
      user,
      voiceChannelStates,
      voiceState.channelId,
    ],
  );
  const handleOpenVoiceProfile = useCallback(
    (targetUserId: string) => {
      const targetUser = resolveVoiceContextUser(targetUserId);
      if (targetUser) {
        setProfileUser(targetUser);
      }
    },
    [resolveVoiceContextUser, setProfileUser],
  );
  const handleOpenVoiceMessage = useCallback(
    (targetUserId: string) => {
      void openDm(targetUserId);
    },
    [openDm],
  );
  const setClampedChannelSidebarWidth = useCallback((nextWidth: number) => {
    setChannelSidebarWidth(clampChannelSidebarWidth(nextWidth));
  }, []);

  const voiceChannelName = voiceState.channelName ?? "Voice";
  const voiceServerName = useMemo(
    () => servers.find((s) => s.id === voiceState.serverId)?.name ?? "Server",
    [servers, voiceState.serverId],
  );
  const voiceSettings = useVoiceSettingsStore((s) => s.getSettings(user?.id));
  const alwaysShowStreamPreview = !!voiceSettings.alwaysShowStreamPreview;

  const callStatus = useCallStore((s) => s.status);
  const callActive = callStatus === "active";
  const isViewingCurrentVoiceChannel =
    voiceState.joined && voiceState.channelId === activeChannelId;
  const showVoiceAsMain =
    !!(isVoiceChannel && activeChannelId && activeServerId && !callActive) &&
    (!voiceState.joined || isViewingCurrentVoiceChannel);
  // Whether the current call's stage is the main view, so the call strip
  // collapses to its status line: a DM call's tiles sit in its conversation,
  // a channel call's on its stage.
  const callChannelId = useCallStore((s) => s.channelId);
  const callRemoteName = useCallStore(
    (s) => s.remoteUser?.display_name || s.remoteUser?.username || null,
  );
  const callStageOnScreen = callActive
    ? !!activeChannelId && activeChannelId === callChannelId
    : !!showVoiceAsMain && voiceState.joined;
  const shouldAutoJoinVoice =
    !!showVoiceAsMain && voiceJoinOnSelectChannelId === activeChannelId;
  const persistentVoiceViewIdentity = getPersistentVoiceViewIdentity({
    joined: voiceState.joined,
    activeServerId,
    activeChannelId,
    voiceServerId: voiceState.serverId,
    voiceChannelId: voiceState.channelId,
  });
  const shouldRenderFloatingStreamPreview = !!(
    voiceState.joined &&
    localStreamState?.isScreenSharing &&
    !showVoiceAsMain
  );
  const shouldRenderWatchedStreamPreviews = !!(
    voiceState.joined &&
    watchedRemoteScreenItems.length > 0 &&
    !showVoiceAsMain
  );
  const pendingStreamFocusRef = useRef<{
    channelId: string;
    userId: string;
  } | null>(null);
  const isAppInactiveRef = useRef(false);
  const previewAutomationStateRef =
    useRef<StreamPreviewAutomationState>("idle");

  const previewToggleInFlightRef = useRef(false);

  // ── Voice Switch Confirmation ─────────────────────────────────────────────
  // When a user is already in a voice channel or call and tries to join/switch
  // to another, we show a confirmation modal before proceeding.
  type PendingSwitch =
    | {
        type: "voice";
        channelId: string;
        channelName: string;
        /** Opens the channel now (a sidebar click). */
        select?: () => void;
      }
    | {
        type: "call";
        /** Who is called, whichever chat is open. */
        targetName: string;
        /** The running call this joins; once it is empty or joined, no question. */
        joinsChannelId?: string;
        action: () => void;
      };
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(
    null,
  );
  const pendingSwitchRef = useRef(pendingSwitch);
  useEffect(() => {
    pendingSwitchRef.current = pendingSwitch;
  }, [pendingSwitch]);

  /** True when the user is currently in an active voice session (VC or call) */
  const isInVoiceSession = voiceState.joined || callActive;

  const leaveCurrentVoiceSession = useCallback(() => {
    if (callActive) {
      useCallStore.getState().endCall("switched");
    }

    if (voiceState.joined && localStreamState) {
      localStreamState.handleLeave();
    }
  }, [callActive, localStreamState, voiceState.joined]);

  const joinVoiceChannel = useCallback(
    (channelId: string) =>
      handleSelectChannel(channelId, { forceVoiceJoin: true }),
    [handleSelectChannel],
  );
  const joinVoiceAfterLeave = useJoinVoiceAfterLeave({
    activeChannelId,
    voiceJoined: voiceState.joined,
    joinChannel: joinVoiceChannel,
  });

  /**
   * Leaves the current session for voice channel `channelId`. `select` opens
   * the channel right away; the join waits until the old session has left,
   * since that leave clears the auto-join flag a select sets.
   */
  const switchVoiceChannel = useCallback(
    (channelId: string, select?: () => void) => {
      leaveCurrentVoiceSession();
      select?.();
      joinVoiceAfterLeave(channelId);
    },
    [joinVoiceAfterLeave, leaveCurrentVoiceSession],
  );

  /**
   * Wraps `handleSelectChannel` — if the target is a voice channel and we are
   * already in a voice session, shows a confirmation modal first.
   */
  const guardedSelectChannel = useCallback(
    (channelId: string, options?: { forceVoiceJoin?: boolean }) => {
      const targetChannel = channels.find((c) => c.id === channelId);
      const isTargetVoice = targetChannel?.channel_type === "voice";
      // A promotion whose view has not taken it over yet belongs to the row
      // activated before this one: it ends (this click then goes on as any).
      cancelUnadoptedEarlyPromote(
        isTargetVoice && targetChannel?.server_id
          ? { channelId, serverId: targetChannel.server_id }
          : undefined,
      );

      // Only guard voice-channel targets while already in a voice session
      if (isTargetVoice && isInVoiceSession) {
        // Don't prompt if switching to the same channel we're already in
        if (voiceState.channelId === channelId) {
          handleSelectChannel(channelId, options);
          return;
        }

        const select = () => handleSelectChannel(channelId, options);
        if (shouldShowVoiceSwitchModal()) {
          setPendingSwitch({
            type: "voice",
            channelId,
            channelName: targetChannel?.name ?? "Voice",
            select,
          });
        } else {
          switchVoiceChannel(channelId, select);
        }
        return;
      }

      // A completed activation that opens the voice stage with a warm
      // standby behind it promotes now; the view takes the session over.
      promoteVoiceRowOnActivation({
        channel: targetChannel,
        userId: user?.id,
        callActive,
        activeChannelId,
        forceVoiceJoin: options?.forceVoiceJoin,
      });
      handleSelectChannel(channelId, options);
    },
    [
      channels,
      user?.id,
      callActive,
      activeChannelId,
      isInVoiceSession,
      voiceState.channelId,
      handleSelectChannel,
      switchVoiceChannel,
    ],
  );

  const pendingJoinId =
    pendingSwitch?.type === "call" ? pendingSwitch.joinsChannelId : undefined;
  const pendingJoinEnded = useChatStore(
    (s) =>
      pendingJoinId !== undefined &&
      !s.voiceChannelStates[pendingJoinId]?.length,
  );
  const pendingJoinDone = callActive && callChannelId === pendingJoinId;
  if (pendingJoinEnded || pendingJoinDone) setPendingSwitch(null);

  const pendingSwitchName =
    pendingSwitch?.type === "call"
      ? pendingSwitch.targetName || "call"
      : pendingSwitch?.channelName;
  // Keep the name through the exit animation, after `pendingSwitch` clears.
  const [switchName, setSwitchName] = useState("");
  if (pendingSwitchName !== undefined && pendingSwitchName !== switchName) {
    setSwitchName(pendingSwitchName);
  }

  /**
   * Wraps the call initiation — if the user is in a voice session, shows
   * a confirmation modal first.
   */
  const guardedCallInitiate = useCallback(
    (targetName: string, action: () => void) => {
      if (isInVoiceSession && shouldShowVoiceSwitchModal()) {
        setPendingSwitch({ type: "call", targetName, action });
        return;
      }
      action();
    },
    [isInVoiceSession],
  );

  // "Join voice" in a DM whose call runs without us (DMCallRegion).
  useEffect(() => {
    const onJoinCall = (event: Event) => {
      const { channelId, name, join } = (event as CustomEvent<JoinCallRequest>)
        .detail;
      const sameCall = callActive && callChannelId === channelId;
      if (!isInVoiceSession || sameCall || !shouldShowVoiceSwitchModal()) {
        return;
      }
      event.preventDefault();
      setPendingSwitch({
        type: "call",
        targetName: name,
        joinsChannelId: channelId,
        action: join,
      });
    };
    window.addEventListener(REQUEST_JOIN_CALL_EVENT, onJoinCall);
    return () =>
      window.removeEventListener(REQUEST_JOIN_CALL_EVENT, onJoinCall);
  }, [isInVoiceSession, callActive, callChannelId]);

  const handleVoiceDisconnect = useCallback(() => {
    if (localStreamState) {
      localStreamState.handleLeave();
    } else {
      window.dispatchEvent(new CustomEvent("force-voice-disconnect"));
      onVoiceLeave();
    }
  }, [localStreamState, onVoiceLeave]);

  // ── Moved by a moderator ──────────────────────────────────────────────────
  const channelIds = useMemo(() => channels.map((c) => c.id), [channels]);
  const switchServerForMove = useCallback(
    (serverId: string, channelId: string) => {
      dispatch({ type: "SWITCH_SERVER", serverId, channelId });
    },
    [dispatch],
  );
  // A voice-join card (lib/voice-join-notify.ts): its body opens the channel
  // (the view, no call), its Join does what clicking the channel in the tree
  // does. Another server's channel switches to that server first.
  useEffect(() => {
    const onVoiceJoinAction = (event: Event) => {
      const { channelId, serverId, join } = (
        event as CustomEvent<VoiceJoinActionDetail>
      ).detail;
      if (serverId && serverId !== activeServerId) {
        switchServerForMove(serverId, channelId);
        if (join) {
          uiDispatch({ type: "SET_VOICE_JOIN_ON_SELECT", channelId });
        }
        return;
      }
      if (join) guardedSelectChannel(channelId, { forceVoiceJoin: true });
      else handleSelectChannel(channelId, { isJump: true });
    };
    window.addEventListener(VOICE_JOIN_ACTION_EVENT, onVoiceJoinAction);
    return () =>
      window.removeEventListener(VOICE_JOIN_ACTION_EVENT, onVoiceJoinAction);
  }, [
    activeServerId,
    guardedSelectChannel,
    handleSelectChannel,
    switchServerForMove,
    uiDispatch,
  ]);
  useFollowVoiceMove({
    activeServerId,
    channelIds,
    voiceJoined: voiceState.joined,
    disconnect: handleVoiceDisconnect,
    switchServer: switchServerForMove,
    joinChannel: joinVoiceChannel,
  });

  const handleVoiceNavigate = useCallback(() => {
    if (voiceState.channelId && voiceState.serverId) {
      if (activeServerId !== voiceState.serverId) {
        dispatch({
          type: "SWITCH_SERVER",
          serverId: voiceState.serverId,
          channelId: voiceState.channelId,
        });
      } else {
        // Back to the call, not a pick: a chat opened there is still open.
        handleSelectChannel(voiceState.channelId, { isJump: true });
      }
    }
  }, [
    activeServerId,
    dispatch,
    handleSelectChannel,
    voiceState.channelId,
    voiceState.serverId,
  ]);

  const attemptPendingStreamFocus = useCallback(() => {
    const pendingStreamFocus = pendingStreamFocusRef.current;
    if (!pendingStreamFocus || !localStreamState?.watchAndFocusStreamByUserId)
      return;
    if (localStreamState.channelId !== pendingStreamFocus.channelId) return;

    if (
      localStreamState.watchAndFocusStreamByUserId(pendingStreamFocus.userId)
    ) {
      queueMicrotask(() => {
        const currentPendingStreamFocus = pendingStreamFocusRef.current;
        if (
          currentPendingStreamFocus?.channelId ===
            pendingStreamFocus.channelId &&
          currentPendingStreamFocus.userId === pendingStreamFocus.userId
        ) {
          pendingStreamFocusRef.current = null;
        }
      });
    }
  }, [localStreamState]);

  const handleVoiceNavigateToStream = useCallback(
    (userId: string) => {
      if (!voiceState.channelId) {
        handleVoiceNavigate();
        return;
      }

      pendingStreamFocusRef.current = {
        channelId: voiceState.channelId,
        userId,
      };
      handleVoiceNavigate();
      attemptPendingStreamFocus();
    },
    [attemptPendingStreamFocus, handleVoiceNavigate, voiceState.channelId],
  );

  const syncPreviewAutomation = useCallback(() => {
    if (!localStreamState?.togglePreviewHidden) {
      previewAutomationStateRef.current = "idle";
      return;
    }

    const resolution = resolveStreamPreviewAutomation({
      isScreenSharing: !!localStreamState.isScreenSharing,
      isPreviewHidden: !!localStreamState.isPreviewHidden,
      shouldRenderMiniPreview: shouldRenderFloatingStreamPreview,
      isAppInactive: isAppInactiveRef.current,
      alwaysShowPreview: alwaysShowStreamPreview,
      automationState: previewAutomationStateRef.current,
    });

    previewAutomationStateRef.current = resolution.nextAutomationState;

    if (resolution.action === "none" || previewToggleInFlightRef.current) {
      return;
    }

    previewToggleInFlightRef.current = true;
    void Promise.resolve(localStreamState.togglePreviewHidden())
      .catch((error) => {
        console.error("Failed to update stream preview visibility", error);
      })
      .finally(() => {
        previewToggleInFlightRef.current = false;
      });
  }, [
    alwaysShowStreamPreview,
    localStreamState,
    shouldRenderFloatingStreamPreview,
  ]);

  useEffect(() => {
    const updateHidden = () => {
      isAppInactiveRef.current = document.hidden || !document.hasFocus();
      syncPreviewAutomation();
    };

    updateHidden();
    document.addEventListener("visibilitychange", updateHidden);
    window.addEventListener("focus", updateHidden);
    window.addEventListener("blur", updateHidden);
    return () => {
      document.removeEventListener("visibilitychange", updateHidden);
      window.removeEventListener("focus", updateHidden);
      window.removeEventListener("blur", updateHidden);
    };
  }, [syncPreviewAutomation]);

  useEffect(() => {
    syncPreviewAutomation();
  }, [syncPreviewAutomation]);

  useEffect(() => {
    attemptPendingStreamFocus();
  }, [attemptPendingStreamFocus]);

  useEffect(() => {
    if (!isChannelSidebarResizing) return;

    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    const stopResizing = () => {
      setIsChannelSidebarResizing(false);
      channelSidebarResizeStateRef.current = null;
    };
    const handlePointerMove = (event: PointerEvent) => {
      const currentResizeState = channelSidebarResizeStateRef.current;
      if (!currentResizeState) return;

      setClampedChannelSidebarWidth(
        currentResizeState.startWidth +
          event.clientX -
          currentResizeState.startX,
      );
    };

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResizing);
    window.addEventListener("pointercancel", stopResizing);
    window.addEventListener("blur", stopResizing);

    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResizing);
      window.removeEventListener("pointercancel", stopResizing);
      window.removeEventListener("blur", stopResizing);
    };
  }, [isChannelSidebarResizing, setClampedChannelSidebarWidth]);

  const handleWatchLiveStream = useCallback(
    (channelId: string, userId: string) => {
      pendingStreamFocusRef.current = { channelId, userId };
      guardedSelectChannel(channelId, { forceVoiceJoin: true });
      attemptPendingStreamFocus();
    },
    [attemptPendingStreamFocus, guardedSelectChannel],
  );

  const handleChannelSidebarResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;

      event.preventDefault();
      channelSidebarResizeStateRef.current = {
        startWidth: channelSidebarWidth,
        startX: event.clientX,
      };
      setIsChannelSidebarResizing(true);
    },
    [channelSidebarWidth],
  );

  const handleChannelSidebarResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          setClampedChannelSidebarWidth(
            channelSidebarWidth - CHANNEL_SIDEBAR_RESIZE_STEP_PX,
          );
          return;
        case "ArrowRight":
          event.preventDefault();
          setClampedChannelSidebarWidth(
            channelSidebarWidth + CHANNEL_SIDEBAR_RESIZE_STEP_PX,
          );
          return;
        case "Home":
          event.preventDefault();
          setChannelSidebarWidth(CHANNEL_SIDEBAR_MIN_WIDTH_PX);
          return;
        case "End":
          event.preventDefault();
          setChannelSidebarWidth(CHANNEL_SIDEBAR_MAX_WIDTH_PX);
          return;
        default:
          return;
      }
    },
    [channelSidebarWidth, setClampedChannelSidebarWidth],
  );

  const handleSwitchConfirm = useCallback(() => {
    const ps = pendingSwitchRef.current;
    if (!ps) return;
    setPendingSwitch(null);

    if (ps.type === "voice") {
      switchVoiceChannel(ps.channelId, ps.select);
    } else {
      ps.action();
    }
  }, [switchVoiceChannel]);

  const handleSwitchCancel = useCallback(() => {
    setPendingSwitch(null);
  }, []);

  // ── Start call confirmation modal ─────────────────────────────────────────
  // Context menus fire `request-start-call` events → we show a confirmation.
  type PendingCallTarget = {
    userId: string;
    displayName: string;
    channelId: string;
  };
  const [pendingCallTarget, setPendingCallTarget] =
    useState<PendingCallTarget | null>(null);
  // Keep the name through the exit animation, as for the switch question.
  const pendingCallName = pendingCallTarget?.displayName;
  const [callName, setCallName] = useState("");
  if (pendingCallName !== undefined && pendingCallName !== callName) {
    setCallName(pendingCallName);
  }

  const executeStartCall = useCallback(
    (target: PendingCallTarget) => {
      const doCall = () => {
        prewarmAudioContext();
        resumeSoundContext();
        const gateway = useChatStore.getState().gateway;
        gateway?.sendCallInitiate(target.userId, target.channelId, () => {
          // Leave current voice channel if needed
          if (voiceState.joined) localStreamState?.handleLeave();
        });
      };

      // If already in a voice session, use the switch guard. Ringing someone
      // again from their own call leaves nothing behind.
      const sameCall = callActive && callChannelId === target.channelId;
      if (isInVoiceSession && !sameCall && shouldShowVoiceSwitchModal()) {
        setPendingSwitch({
          type: "call",
          targetName: target.displayName,
          action: doCall,
        });
      } else {
        doCall();
      }
    },
    [
      voiceState.joined,
      localStreamState,
      isInVoiceSession,
      callActive,
      callChannelId,
    ],
  );

  const executeStartCallRef = useRef(executeStartCall);
  useEffect(() => {
    executeStartCallRef.current = executeStartCall;
  }, [executeStartCall]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as PendingCallTarget;
      if (!detail) return;

      // Check for skip-confirmation preference
      if (!shouldShowStartCallModal()) {
        // Execute immediately (still guard voice session)
        executeStartCallRef.current(detail);
        return;
      }
      setPendingCallTarget(detail);
    };
    window.addEventListener("request-start-call", handler);
    return () => window.removeEventListener("request-start-call", handler);
  }, []);

  const handleCallConfirm = useCallback(() => {
    const target = pendingCallTarget;
    setPendingCallTarget(null);
    if (target) executeStartCall(target);
  }, [pendingCallTarget, executeStartCall]);

  const handleCallCancel = useCallback(() => {
    setPendingCallTarget(null);
  }, []);

  // Join on a voice channel opened while another session runs. That view's
  // own join would not survive: once the old session has left, the session
  // view replaces it, so the join goes there.
  const handleEphemeralVoiceBeforeJoin = useCallback(() => {
    if (!activeChannelId) return;
    if (shouldShowVoiceSwitchModal()) {
      setPendingSwitch({
        type: "voice",
        channelId: activeChannelId,
        channelName: channelDisplayName,
      });
      return;
    }
    switchVoiceChannel(activeChannelId);
  }, [activeChannelId, channelDisplayName, switchVoiceChannel]);

  // Compute homepage badge: unread DMs + pending friend requests
  const unreadDms = useMemo(() => {
    // Build per-DM unread notification counts
    const dmNotifCounts: Record<string, number> = {};
    for (const n of notifications) {
      if (n.is_read) continue;
      if (!n.server_id) {
        dmNotifCounts[n.channel_id] = (dmNotifCounts[n.channel_id] ?? 0) + 1;
      }
    }
    const dms: Array<{
      channelId: string;
      recipient: {
        id: string;
        username: string;
        display_name?: string | null;
        avatar_url?: string | null;
      };
      unreadCount: number;
    }> = [];
    const mutes = createNotificationMuteLookup(
      notificationSettings,
      notificationSettingsNow,
    );
    for (const dm of dmChannels) {
      // A muted DM shows no unread, so it stays off the rail.
      if (mutes.isDmMuted(dm.id)) continue;
      const lastMsg = lastMessageAt[dm.id];
      if (!lastMsg) continue;
      const lastRead = readStates[dm.id];
      if (!lastRead || lastMsg > lastRead) {
        dms.push({
          channelId: dm.id,
          recipient: dm.recipient,
          unreadCount: dmNotifCounts[dm.id] ?? 1,
        });
      }
    }
    return dms;
  }, [
    dmChannels,
    readStates,
    lastMessageAt,
    notifications,
    notificationSettings,
    notificationSettingsNow,
  ]);

  const pendingFriendCount = useMemo(
    () => relationships.filter((r) => r.type === 2).length,
    [relationships],
  );
  // Home badge: only count overflow DMs (beyond the 3 visible avatars) + pending friend requests
  const homeBadgeCount = Math.max(0, unreadDms.length - 3) + pendingFriendCount;
  const railChannels = useMemo(
    () =>
      Object.values(channelsByServerId).flatMap(
        (serverChannels) => serverChannels,
      ),
    [channelsByServerId],
  );

  const onSelectDm = useCallback(
    (channelId: string) => {
      // Switch to @me mode first if not already there, then select the DM channel
      if (activeServerId !== "@me") {
        handleSelectServer("@me");
      }
      dispatch({ type: "SET_ACTIVE_CHANNEL", channelId });
      // Mark any notifications for this DM channel as read
      const dmNotifIds = collectUnreadNotificationIds(
        notifications,
        (notification) => notification.channel_id === channelId,
      );
      if (dmNotifIds.length > 0) {
        markNotificationsRead(dmNotifIds);
      }
      uiDispatch({ type: "SET_SIDEBAR", open: false });
    },
    [
      activeServerId,
      handleSelectServer,
      dispatch,
      uiDispatch,
      markNotificationsRead,
      notifications,
    ],
  );

  const renderNavigationContent = () => {
    if (isDmMode) {
      return (
        <DMSidebar
          activeChannelId={activeChannelId}
          activeView={dmHomeView}
          onSelectDm={onSelectDm}
          onShowFriends={() => {
            dispatch({ type: "SET_DM_HOME_VIEW", view: "friends" });
            uiDispatch({ type: "SET_SIDEBAR", open: false });
            dispatch({ type: "SET_ACTIVE_SERVER", serverId: "@me" });
            dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: null });
          }}
          onShowShop={() => {
            dispatch({ type: "SET_DM_HOME_VIEW", view: "shop" });
            uiDispatch({ type: "SET_SIDEBAR", open: false });
            dispatch({ type: "SET_ACTIVE_SERVER", serverId: "@me" });
            dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: null });
          }}
        />
      );
    }

    if (!activeServerId) {
      return (
        <div className="flex h-full flex-col bg-ply-1">
          <EmptyState
            size="sm"
            className="flex-1"
            title="No server open"
            description="Pick a server from the rail, or open Direct messages."
          />
        </div>
      );
    }

    return (
      <ChannelSidebar
        channels={channels}
        categories={categories}
        activeChannelId={activeChannelId}
        serverId={activeServerId}
        serverName={activeServer?.name ?? "Server"}
        currentUserId={user?.id ?? null}
        onSelect={guardedSelectChannel}
        onInviteClick={() =>
          uiDispatch({ type: "OPEN_MODAL", modal: "invite" })
        }
        onSettingsClick={() =>
          uiDispatch({ type: "OPEN_MODAL", modal: "settings" })
        }
        readStates={readStates}
        lastMessageAt={lastMessageAt}
        voiceChannelStates={voiceChannelStates}
        localVoiceChannelId={voiceState.channelId}
        localVoiceConnected={voiceState.joined}
        localVoiceSessionId={
          localStreamState?.sfu?.getParticipantId?.() ?? null
        }
        localVoiceRoomSlug={localStreamState?.roomSlug ?? null}
        channelMentionCounts={channelMentionCounts}
        streamPreviewChannelId={localStreamState?.channelId ?? null}
        streamThumbnails={localStreamState?.streamThumbnails ?? {}}
        onWatchStream={handleWatchLiveStream}
        canReorder={
          hasPermission(currentUserPermissions, PERMISSIONS.MANAGE_CHANNELS) ||
          hasPermission(currentUserPermissions, PERMISSIONS.ADMINISTRATOR)
        }
        canManageChannels={
          hasPermission(currentUserPermissions, PERMISSIONS.MANAGE_CHANNELS) ||
          hasPermission(currentUserPermissions, PERMISSIONS.ADMINISTRATOR)
        }
      />
    );
  };

  useBackButton(
    useCallback(() => {
      // Hardware back button behavior for the base layer (behind all modals/panels).
      // If we are on desktop, don't intercept standard back behavior (browser back).
      if (!isMobileViewport()) {
        return false;
      }

      if (sidebarOpen) {
        // If we are ON the sidebar, we want the back button to exit the application.
        // Return false to NOT consume the event, letting the browser go back.
        return false;
      } else {
        // If we are in the main chat area (sidebar closed), pressing back should open the sidebar.
        uiDispatch({ type: "SET_SIDEBAR", open: true });
        return true; // Consume event
      }
    }, [sidebarOpen, uiDispatch]),
    true, // Always register this base handler
  );

  // A voice channel that is open while you are in another one or in a call.
  const showVoiceLanding =
    !showVoiceAsMain && isVoiceChannel && !!activeChannelId && !!activeServerId;
  // The open voice channel's text chat, beside its stage or its landing. One
  // element for both, so it stays as it is when one becomes the other.
  const voiceTextChat = activeChannelId ? (
    <SidePanel
      open={showVoiceTextChat}
      onOpenChange={(next) => {
        if (!next) closeVoiceTextChat();
      }}
      title="Voice chat"
      hideHeader
      dockClassName="flex-none"
    >
      <ChatArea
        channelId={activeChannelId}
        channelName={channelDisplayName}
        onMenuClick={() => uiDispatch({ type: "SET_SIDEBAR", open: true })}
        showMembers={false}
        isDM={isDmMode}
        jumpToMessageId={
          pendingJump?.channelId === activeChannelId
            ? pendingJump.messageId
            : null
        }
        onJumped={() => uiDispatch({ type: "SET_PENDING_JUMP", jump: null })}
        onClose={closeVoiceTextChat}
      />
    </SidePanel>
  ) : null;

  return (
    <div
      className="flex h-full flex-col overflow-hidden bg-ply-0"
      data-app-layout="true"
    >
      {shouldSyncTheme && <ThemePreferenceBootstrap />}
      <WebAppTitleBar />
      <SiteAnnouncementBanner />
      <div
        className="flex flex-1 overflow-hidden relative"
        style={channelSidebarStyle}
      >
        {/* Desktop shell grid (talk-tree-spec §3): a 60px rail on ply-0 that
            runs the full height, then the 264px tree panel on ply-1 with a
            1px seam on its right. The account row (and the call strip above
            it during a call) docks at the bottom of the tree panel. */}
        <div className="hidden h-full shrink-0 md:flex md:w-[var(--left-nav-width)]">
          <div className="z-10 hidden w-15 shrink-0 flex-col items-center overflow-y-auto bg-ply-0 scrollbar-none md:flex">
            <ServerList
              servers={servers}
              activeServerId={activeServerId}
              activeChannelId={activeChannelId}
              onSelect={handleSelectServer}
              channels={railChannels}
              channelsByServerId={channelsByServerId}
              readStates={readStates}
              lastMessageAt={lastMessageAt}
              voiceChannelStates={voiceChannelStates}
              localVoiceServerId={
                voiceState.joined ? voiceState.serverId : null
              }
              serverMentionCounts={serverMentionCounts}
              homeBadgeCount={homeBadgeCount}
              unreadDms={unreadDms}
              onSelectDm={onSelectDm}
              onMarkServerRead={(serverId) => {
                // Mark all channels in this server as read
                const serverChannels = channels.filter(
                  (c) => c.server_id === serverId,
                );
                for (const ch of serverChannels) {
                  const lastMsg = lastMessageAt[ch.id];
                  const lastRead = readStates[ch.id];
                  if (lastMsg && (!lastRead || lastMsg > lastRead)) {
                    markChannelRead(ch.id);
                  }
                }
                // Mark server notifications as read
                const serverNotifIds = collectUnreadNotificationIds(
                  notifications,
                  (notification) => notification.server_id === serverId,
                );
                if (serverNotifIds.length > 0) {
                  markNotificationsRead(serverNotifIds);
                }
              }}
              onMarkAllRead={() => {
                markNotificationsRead();
                // Mark all channels as read
                for (const ch of channels) {
                  const lastMsg = lastMessageAt[ch.id];
                  const lastRead = readStates[ch.id];
                  if (lastMsg && (!lastRead || lastMsg > lastRead)) {
                    markChannelRead(ch.id);
                  }
                }
                for (const dm of dmChannels) {
                  const lastMsg = lastMessageAt[dm.id];
                  const lastRead = readStates[dm.id];
                  if (lastMsg && (!lastRead || lastMsg > lastRead)) {
                    markChannelRead(dm.id);
                  }
                }
              }}
            />
          </div>

          <div className="relative hidden h-full min-w-0 shrink-0 flex-col overflow-hidden border-r border-line bg-ply-1 md:flex md:w-[var(--channel-sidebar-width)] md:min-w-[calc(var(--spacing)*52)] md:max-w-[calc(var(--spacing)*92)]">
            <div className="min-h-0 flex-1 overflow-hidden">
              {renderNavigationContent()}
            </div>

            <div className="shrink-0">
              <UserPanel
                user={user}
                serverId={voiceState.serverId ?? activeServerId}
                serverName={voiceServerName}
                voiceConnected={voiceState.joined}
                voiceChannelId={voiceState.channelId}
                voiceChannelName={voiceChannelName}
                onVoiceDisconnect={handleVoiceDisconnect}
                onVoiceNavigate={handleVoiceNavigate}
                isScreenSharing={localStreamState?.isScreenSharing}
                isStreamingAudio={localStreamState?.isStreamingAudio}
                screenQuality={localStreamState?.screenQuality}
                currentScreenSource={localStreamState?.currentScreenSource}
                availableQualities={localStreamState?.availableQualities}
                onStopStreaming={() => localStreamState?.toggleScreenShare()}
                onToggleStreamAudio={() =>
                  localStreamState?.toggleStreamAudio()
                }
                onChangeStreamSource={() => {
                  localStreamState?.openScreenShareModal();
                }}
                onStartScreenShare={({
                  quality,
                  withAudio,
                  sourceId,
                  captureId,
                  sourceName,
                  sourceKind,
                  sourceAppName,
                  sourceIcon,
                }) =>
                  localStreamState?.toggleScreenShare({
                    quality,
                    withAudio,
                    sourceId,
                    captureId,
                    sourceName,
                    sourceKind,
                    sourceAppName,
                    sourceIcon,
                    changeSource: true,
                  })
                }
                onStreamQualityChange={(q: string) =>
                  localStreamState?.toggleScreenShare({ quality: q })
                }
                isCameraActive={localStreamState?.isCameraActive}
                hasCamera={localStreamState?.hasCamera}
                hasMicrophone={localStreamState?.hasMicrophone}
                onToggleCamera={() => localStreamState?.toggleCamera()}
                onToggleMic={() => localStreamState?.toggleMic()}
                onToggleDeafen={() => localStreamState?.toggleDeafen()}
                sfu={localStreamState?.sfu ?? null}
                gridItems={localStreamState?.gridItems ?? []}
                watchersByStreamer={localStreamState?.watchersByStreamer ?? {}}
                spatialAudioState={localStreamState?.spatialAudioState}
                onUpdateSpatialAudioState={
                  localStreamState?.updateSharedSpatialAudioState
                }
                voiceSettingsUserId={localStreamState?.settingsUserId}
                roomSlug={localStreamState?.roomSlug}
                voiceSessionId={localStreamState?.voiceSessionId}
                onOpenActivities={() => setVoiceAppsModal("activities")}
                sidebarWidthPx={channelSidebarWidth}
                stageOnScreen={callStageOnScreen}
              />
              <div
                className="shrink-0"
                style={{
                  height: "calc(8px + var(--safe-area-bottom, 0px))",
                }}
                aria-hidden="true"
              />
            </div>

            <button
              type="button"
              className={cn(
                "group absolute inset-y-0 right-0 z-20 hidden w-3 translate-x-1/2 cursor-col-resize items-center justify-center border-0 bg-transparent p-0 outline-none md:flex",
                isChannelSidebarResizing && "translate-x-1/2",
              )}
              onPointerDown={handleChannelSidebarResizeStart}
              onKeyDown={handleChannelSidebarResizeKeyDown}
              role="separator"
              aria-label="Resize sidebar"
              aria-orientation="vertical"
              aria-valuemin={CHANNEL_SIDEBAR_MIN_WIDTH_PX}
              aria-valuemax={CHANNEL_SIDEBAR_MAX_WIDTH_PX}
              aria-valuenow={channelSidebarWidth}
            >
              <span
                className={cn(
                  // Grows with scaleY, not height (10.2).
                  "pointer-events-none h-20 w-px origin-center rounded-full transition-[scale,background-color] duration-(--dur-2) ease-out",
                  isChannelSidebarResizing
                    ? "scale-y-140 bg-accent-ink"
                    : "bg-line-strong pointer-fine:group-hover:scale-y-140 pointer-fine:group-hover:bg-ink-3 group-focus-visible:scale-y-140 group-focus-visible:bg-accent-ink",
                )}
              />
            </button>
          </div>
        </div>

        <MobileNavigationSheet
          open={sidebarOpen}
          onClose={() => uiDispatch({ type: "SET_SIDEBAR", open: false })}
          onSelectDm={onSelectDm}
          serverList={
            <ServerList
              servers={servers}
              activeServerId={activeServerId}
              activeChannelId={activeChannelId}
              onSelect={(serverId) => {
                handleSelectServer(serverId);
              }}
              channels={railChannels}
              channelsByServerId={channelsByServerId}
              readStates={readStates}
              lastMessageAt={lastMessageAt}
              voiceChannelStates={voiceChannelStates}
              localVoiceServerId={
                voiceState.joined ? voiceState.serverId : null
              }
              serverMentionCounts={serverMentionCounts}
              homeBadgeCount={homeBadgeCount}
              unreadDms={unreadDms}
              onSelectDm={onSelectDm}
              onMarkServerRead={(serverId) => {
                const serverChannels = channels.filter(
                  (channel) => channel.server_id === serverId,
                );
                for (const channel of serverChannels) {
                  const lastMessage = lastMessageAt[channel.id];
                  const lastRead = readStates[channel.id];
                  if (lastMessage && (!lastRead || lastMessage > lastRead)) {
                    markChannelRead(channel.id);
                  }
                }
              }}
            />
          }
          current={
            <div className="h-full min-h-0 overflow-hidden bg-ply-1">
              {renderNavigationContent()}
            </div>
          }
        />

        {/* Main content */}
        <div className="flex-1 flex flex-col min-w-0 bg-ply-0 overflow-hidden relative chat-main-content">
          {/* Connection drops (chat link, DM call): one strip in the flow,
              never a full-screen overlay (talk-tree-spec §3 rule 4). It
              renders in ChatArea's slot under the header; here only for a
              view without one. On the voice stage its slot carries both. */}
          <AppConnectionBanner stageOnScreen={!!showVoiceAsMain} />
          {/* Warm sessions for the server's occupied voice channels, from any
              route: a join from a text channel claims one instead of dialing. */}
          <VoiceStandbyLauncher
            bootstrapSettled={bootstrapSettled}
            standby={{
              serverId: activeServerId,
              joinedChannelId: voiceState.joined ? voiceState.channelId : null,
              activeChannelId,
              channels,
              voiceChannelStates,
              user,
            }}
          />
          {/* Unified Voice Session: survives navigation by staying mounted (hidden when not active) */}
          {(voiceState.joined || showVoiceAsMain || showVoiceLanding) && (
            <div
              className={cn(
                "relative flex min-h-0 flex-1 min-w-0",
                !showVoiceAsMain && !showVoiceLanding && "hidden",
              )}
            >
              {(voiceState.joined || showVoiceAsMain) && (
                <div className={showVoiceAsMain ? "contents" : "hidden"}>
                  <Suspense fallback={null}>
                    <VoiceChannelView
                      key={persistentVoiceViewIdentity.key}
                      channelId={persistentVoiceViewIdentity.channelId!}
                      channelName={
                        showVoiceAsMain ? channelDisplayName : voiceChannelName
                      }
                      serverId={persistentVoiceViewIdentity.serverId!}
                      standby={{
                        serverId: activeServerId,
                        joinedChannelId: voiceState.joined
                          ? voiceState.channelId
                          : null,
                        activeChannelId,
                        channels,
                        voiceChannelStates,
                        user,
                      }}
                      onToggleTextChat={handleToggleVoiceTextChat}
                      showTextChat={showVoiceTextChat}
                      onOpenActivities={() => setVoiceAppsModal("activities")}
                      onJoined={onVoiceJoin}
                      onLeft={onVoiceLeave}
                      onStreamStateUpdate={setLocalStreamState}
                      autoJoin={shouldAutoJoinVoice}
                      onOpenProfileUser={handleOpenVoiceProfile}
                      onOpenMessageUser={handleOpenVoiceMessage}
                      onMenuClick={() =>
                        uiDispatch({ type: "SET_SIDEBAR", open: true })
                      }
                    />
                  </Suspense>
                </div>
              )}
              {showVoiceLanding && (
                <Suspense fallback={null}>
                  <VoiceChannelView
                    key={`ephemeral-vc-${activeChannelId}`}
                    channelId={activeChannelId}
                    channelName={channelDisplayName}
                    serverId={activeServerId}
                    onToggleTextChat={handleToggleVoiceTextChat}
                    showTextChat={showVoiceTextChat}
                    onOpenActivities={() => setVoiceAppsModal("activities")}
                    onJoined={onVoiceJoin}
                    onLeft={onVoiceLeave}
                    onStreamStateUpdate={setLocalStreamState}
                    autoJoin={false}
                    onOpenProfileUser={handleOpenVoiceProfile}
                    onOpenMessageUser={handleOpenVoiceMessage}
                    onMenuClick={() =>
                      uiDispatch({ type: "SET_SIDEBAR", open: true })
                    }
                    onBeforeJoin={
                      isInVoiceSession
                        ? handleEphemeralVoiceBeforeJoin
                        : undefined
                    }
                  />
                </Suspense>
              )}
              {(showVoiceAsMain || showVoiceLanding) && voiceTextChat}
            </div>
          )}

          {/* Regular Chat/Friends Area: shown when not in full-screen voice */}
          {!showVoiceAsMain &&
            !showVoiceLanding &&
            (isDmMode && !activeChannelId ? (
              dmHomeView === "shop" ? (
                <Suspense fallback={null}>
                  <ShopView
                    onMenuClick={() =>
                      uiDispatch({ type: "SET_SIDEBAR", open: true })
                    }
                  />
                </Suspense>
              ) : (
                <FriendsView
                  onMenuClick={() =>
                    uiDispatch({ type: "SET_SIDEBAR", open: true })
                  }
                  onSelectDm={onSelectDm}
                />
              )
            ) : (
              <ChatArea
                channelId={activeChannelId}
                channelName={channelDisplayName}
                onMenuClick={() =>
                  uiDispatch({ type: "SET_SIDEBAR", open: true })
                }
                onMembersClick={() => uiDispatch({ type: "TOGGLE_MEMBERS" })}
                showMembers={showMembers}
                isDM={isDmMode}
                jumpToMessageId={
                  pendingJump?.channelId === activeChannelId
                    ? pendingJump.messageId
                    : null
                }
                onJumped={() =>
                  uiDispatch({ type: "SET_PENDING_JUMP", jump: null })
                }
                onInviteClick={
                  activeServerId && !isDmMode
                    ? () => uiDispatch({ type: "OPEN_MODAL", modal: "invite" })
                    : undefined
                }
                serverId={activeServerId}
                onCall={
                  isDmMode && activeDm?.recipient?.id && activeChannelId
                    ? () => {
                        // Prewarm AudioContext during this user gesture
                        prewarmAudioContext();
                        resumeSoundContext();

                        // If there's already an active call for this DM channel, rejoin instead of starting a new one
                        const callState = useCallStore.getState();
                        if (
                          callState.status === "active" &&
                          callState.channelId === activeChannelId
                        ) {
                          // Rejoin the existing call SFU
                          window.dispatchEvent(
                            new CustomEvent("force-voice-disconnect"),
                          );
                          callState.joinSFU();
                          return;
                        }

                        const doCall = () => {
                          const gateway = useChatStore.getState().gateway;
                          if (
                            gateway &&
                            activeDm?.recipient?.id &&
                            activeChannelId
                          ) {
                            gateway.sendCallInitiate(
                              activeDm.recipient.id,
                              activeChannelId,
                              () => {
                                // Mutual exclusion: leave voice channel before calling
                                if (voiceState.joined)
                                  localStreamState?.handleLeave();
                              },
                            );
                          }
                        };

                        // Guard with confirmation if already in a voice session
                        guardedCallInitiate(channelDisplayName, doCall);
                      }
                    : undefined
                }
                dmUsername={isDmMode ? channelUsername : undefined}
              />
            ))}
        </div>

        {shouldRenderFloatingStreamPreview && localStreamState && (
          <FloatingStreamPreviewHost
            userId={floatingPreviewUserId}
            channelName={voiceChannelName}
            displayName={floatingPreviewDisplayName}
            previewStream={floatingPreviewStream}
            slotIndex={0}
            isPreviewPaused={!!localStreamState.isPreviewHidden}
            pausedTitle="Your stream is still running!"
            pausedDescription="We've paused this preview to save your resources."
            primaryActionTooltip="Stop streaming"
            primaryActionAriaLabel="Stop streaming"
            onPrimaryAction={() => localStreamState.toggleScreenShare()}
            onNavigateToVoiceChannel={handleVoiceNavigate}
            menuProps={{
              isStreaming: true,
              onToggleScreenShare: localStreamState.toggleScreenShare,
              currentScreenQuality: localStreamState.screenQuality,
              currentScreenSource: localStreamState.currentScreenSource,
              availableQualities: localStreamState.availableQualities,
              isStreamingAudio: localStreamState.isStreamingAudio,
              onToggleStreamAudio: localStreamState.toggleStreamAudio,
              onChangeSource: localStreamState.openScreenShareModal,
              showDisconnect: false,
              alwaysShowStreamPreview: localStreamState.alwaysShowStreamPreview,
              onToggleAlwaysShowStreamPreview:
                localStreamState.onToggleAlwaysShowStreamPreview,
            }}
          />
        )}

        {shouldRenderWatchedStreamPreviews &&
          localStreamState &&
          watchedRemoteScreenItems.map((item, index) => (
            <FloatingStreamPreviewHost
              key={`watched-stream-preview-${item.userId}`}
              userId={item.userId}
              channelName={voiceChannelName}
              displayName={item.name.replace(/'s Stream$/, "")}
              previewStream={item.stream}
              slotIndex={(localStreamState.isScreenSharing ? 1 : 0) + index}
              pausedTitle={`${item.name.replace(/'s Stream$/, "")} is still live`}
              pausedDescription="We're waiting for this stream preview to be available again."
              primaryActionTooltip="Stop watching"
              primaryActionAriaLabel={`Stop watching ${item.name.replace(/'s Stream$/, "")}`}
              onPrimaryAction={() =>
                localStreamState.onToggleWatch(item.userId)
              }
              onNavigateToVoiceChannel={() =>
                handleVoiceNavigateToStream(item.userId)
              }
              menuProps={{
                isStreaming: true,
                watchedStreams: localStreamState.watchedStreams,
                onToggleWatch: localStreamState.onToggleWatch,
                onOpenProfileUser: handleOpenVoiceProfile,
                onOpenMessageUser: handleOpenVoiceMessage,
                showDisconnect: false,
                serverId: voiceState.serverId ?? activeServerId,
                localUserId: user?.id ?? null,
              }}
            />
          ))}

        {(localStreamState?.sfu ?? null) && (
          <Suspense fallback={null}>
            <VoiceMediaManager
              sfu={localStreamState?.sfu ?? null}
              serverId={voiceState.serverId ?? activeServerId}
              channelId={localStreamState?.channelId ?? voiceState.channelId}
              roomSlug={localStreamState?.roomSlug}
              voiceSessionId={localStreamState?.voiceSessionId}
              localUserId={user?.id}
            />
          </Suspense>
        )}

        <VoiceSurface open={voiceAppsModal !== null}>
          <VoiceAppsModal
            isOpen={!!voiceAppsModal}
            initialTab={voiceAppsModal ?? "activities"}
            onClose={() => setVoiceAppsModal(null)}
            sfu={localStreamState?.sfu ?? null}
            serverId={voiceState.serverId ?? activeServerId}
            channelId={localStreamState?.channelId ?? voiceState.channelId}
            localUserId={user?.id}
            gridItems={localStreamState?.gridItems ?? EMPTY_GRID_ITEMS}
          />
        </VoiceSurface>

        {activeServerId && activeServer ? (
          <Suspense fallback={null}>
            <InviteModal
              open={activeModal === "invite"}
              serverId={activeServerId}
              serverName={activeServer.name}
              onClose={() => uiDispatch({ type: "CLOSE_MODAL" })}
            />
          </Suspense>
        ) : null}

        {activeServerId && activeServer ? (
          <Suspense fallback={null}>
            <ServerSettingsModal
              open={activeModal === "settings"}
              key={activeServer.name}
              serverId={activeServerId}
              ownerId={activeServer.owner_id}
              serverName={activeServer.name}
              iconUrl={activeServer.icon_url ?? null}
              allowPublicShares={activeServer.allow_public_shares ?? true}
              showSourceInShares={activeServer.show_source_in_shares ?? false}
              allowShareIndexing={activeServer.allow_share_indexing ?? false}
              userPermissions={currentUserPermissions}
              onClose={() => uiDispatch({ type: "CLOSE_MODAL" })}
              onUpdated={(updates) => {
                dispatch({
                  type: "UPDATE_SERVER",
                  serverId: activeServerId!,
                  updates,
                });
              }}
              onDeleted={() => {
                dispatch({
                  type: "REMOVE_SERVER",
                  serverId: activeServerId!,
                });
                uiDispatch({ type: "CLOSE_MODAL" });
                silentPush("/chat");
              }}
            />
          </Suspense>
        ) : null}

        <ProfileModalHost />
        <ProfileStudioHost />

        <SoundBlockedDialog />

        {/* Call Modals + SFU Manager */}
        <VoiceSurface open={callActive}>
          <CallVoiceManager />
        </VoiceSurface>
        <VoiceSurface open={callStatus === "ringing_incoming"}>
          <IncomingCallModal />
        </VoiceSurface>

        {/* Voice Switch Confirmation */}
        <VoiceSurface open={pendingSwitch != null}>
          <VoiceSwitchModal
            open={pendingSwitch != null}
            targetName={switchName}
            currentType={callActive ? "call" : "voice"}
            currentName={
              callActive
                ? callRemoteName
                  ? `the call with ${callRemoteName}`
                  : undefined
                : voiceState.joined
                  ? (voiceState.channelName ?? undefined)
                  : undefined
            }
            onConfirm={handleSwitchConfirm}
            onCancel={handleSwitchCancel}
          />
        </VoiceSurface>

        {/* Start call Confirmation */}
        <VoiceSurface open={pendingCallTarget != null}>
          <StartCallModal
            open={pendingCallTarget != null}
            targetName={callName}
            onConfirm={handleCallConfirm}
            onCancel={handleCallCancel}
          />
        </VoiceSurface>
      </div>
    </div>
  );
}

import { clog } from "@/lib/console-logger";
import { startMediaPass } from "@/lib/media-pass";
import { readMap, readStoredJson, readString } from "@/lib/persisted-guard";
import type { Channel } from "@/lib/types";
import type { VoiceSessionStreamState } from "@/components/chat/VoiceChannelView";
import {
  getDesktopAuthHandoffToken,
  subscribeDesktopTokenChanges,
} from "@/lib/desktop-auth";
import { prewarmAudioContext } from "@/lib/voice/prewarm-audio-context";
import { sayJumpFailed } from "./jumpToast";
import type { StartupPlace } from "@/stores/chat-actions";
import { useChatActions, useChatStore } from "@/stores/chat-store";
import { useCallStore } from "@/stores/useCallStore";
import { useUser } from "@kova/react";
import { useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useShallow } from "zustand/shallow";

const log = clog("ChatPage");

const MEMBER_PANEL_DEFAULT_QUERY = "(min-width: 1280px)";

export function silentPush(path: string) {
  if (typeof window === "undefined") return;

  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (current !== path) {
    window.history.replaceState(null, "", path);
  }
}

function buildChatUrl(
  serverId: string,
  channelId: string | null,
  messageId?: string | null,
): string {
  const path = channelId
    ? `/chat/${encodeURIComponent(serverId)}/${encodeURIComponent(channelId)}`
    : `/chat/${encodeURIComponent(serverId)}`;

  if (!messageId) return path;

  const params = new URLSearchParams({ message: messageId });
  return `${path}?${params.toString()}`;
}

const LEGACY_LAST_ACTIVE_CHANNELS_KEY = "lastActiveChannels";
const lastActiveChannelsKey = (userId: string) =>
  `lastActiveChannels:${userId}`;

/**
 * A path segment of the address bar, decoded (the pathname is read raw, not
 * through the router). Null when it is absent or not valid percent-encoding.
 */
function decodeSegment(segment: string | undefined): string | null {
  if (!segment) return null;
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Where this load opens: the URL's server and channel, or the channel last
 * used in that server. The startup request reads that place's data. A URL
 * that does not decode is no place: the first server opens.
 */
function startupPlace(
  slug: readonly string[],
  userId: string | undefined,
): StartupPlace {
  const serverId = decodeSegment(slug[0]);
  const urlChannel = decodeSegment(slug[1]);
  const unknown = { serverId: null, channelId: null };
  if (serverId === null) return unknown;
  if (slug[1] && urlChannel === null) return unknown;
  if (serverId === "@me" || serverId === "%40me") {
    return { serverId: "@me", channelId: null };
  }
  if (urlChannel) return { serverId, channelId: urlChannel };
  const stored = userId
    ? readStoredJson(
        localStorage.getItem(lastActiveChannelsKey(userId)),
        readMap(readString),
      )
    : undefined;
  return { serverId, channelId: stored?.[serverId] ?? null };
}

function deriveUsername(user: any) {
  const email = typeof user?.email === "string" ? user.email : null;
  const localPart = email?.split("@")[0];
  const candidate =
    user?.username ||
    localPart ||
    (typeof user?.name === "string" ? user.name : null) ||
    (typeof user?.fullName === "string" ? user.fullName : null);

  const normalized = candidate
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "");
  return (
    normalized || (user?.id ? `user_${String(user.id).slice(-6)}` : "user")
  );
}

/** Says nothing about whether the chat, or a message in it, exists. */
const CHAT_NOT_AVAILABLE = "That chat isn't available.";
const COULD_NOT_JUMP = "Couldn't jump to that message.";

interface UIState {
  sidebarOpen: boolean;
  activeModal: "none" | "invite" | "settings";
  showMembers: boolean;
  /** The voice channel whose text chat was opened; see `showVoiceTextChat`. */
  voiceTextChannelId: string | null;
  voiceJoinOnSelectChannelId: string | null;
  pendingJump: { channelId: string; messageId: string } | null;
}

type UIAction =
  | { type: "SET_SIDEBAR"; open: boolean }
  | { type: "OPEN_MODAL"; modal: "invite" | "settings" }
  | { type: "CLOSE_MODAL" }
  | { type: "TOGGLE_MEMBERS" }
  | { type: "SET_MEMBERS"; show: boolean }
  | { type: "SET_VOICE_TEXT"; channelId: string | null }
  | { type: "SET_VOICE_JOIN_ON_SELECT"; channelId: string | null }
  | {
      type: "SET_PENDING_JUMP";
      jump: { channelId: string; messageId: string } | null;
    };

function uiReducer(state: UIState, action: UIAction): UIState {
  switch (action.type) {
    case "SET_SIDEBAR":
      return { ...state, sidebarOpen: action.open };
    case "OPEN_MODAL":
      return { ...state, activeModal: action.modal };
    case "CLOSE_MODAL":
      return { ...state, activeModal: "none" };
    case "TOGGLE_MEMBERS":
      return { ...state, showMembers: !state.showMembers };
    case "SET_MEMBERS":
      return { ...state, showMembers: action.show };
    case "SET_VOICE_TEXT":
      return { ...state, voiceTextChannelId: action.channelId };
    case "SET_VOICE_JOIN_ON_SELECT":
      return { ...state, voiceJoinOnSelectChannelId: action.channelId };
    case "SET_PENDING_JUMP":
      return { ...state, pendingJump: action.jump };
    default:
      return state;
  }
}

export function useChatPageLogic() {
  const {
    chatUser,
    servers,
    activeServerId,
    activeChannelId,
    channels: stateChannels,
    dmChannels,
    dmChannelsUserId,
  } = useChatStore(
    useShallow((s) => ({
      chatUser: s.user,
      servers: s.servers,
      activeServerId: s.activeServerId,
      activeChannelId: s.activeChannelId,
      channels: s.channels,
      dmChannels: s.dmChannels,
      dmChannelsUserId: s.dmChannelsUserId,
    })),
  );
  // Until this account's list was read, a conversation missing from it may
  // well exist.
  const dmChannelsLoaded =
    dmChannelsUserId !== null && dmChannelsUserId === chatUser?.id;
  const navigate = useNavigate();
  const {
    bootstrapChat,
    peekVerifiedBootstrapSession,
    subscribeVerifiedBootstrap,
    reverifyThemeSession,
    loadChannels,
    loadMembers,
    subscribeChannel,
    unsubscribeChannel,
    subscribeServer,
    resetReadStateTracking,
    setProfileUser,
    dispatch,
  } = useChatActions();
  const { user } = useUser();

  const [uiState, uiDispatch] = useReducer(uiReducer, {
    sidebarOpen: false,
    activeModal: "none",
    showMembers: true,
    voiceTextChannelId: null,
    voiceJoinOnSelectChannelId: null,
    pendingJump: null,
  });
  // An opened chat belongs to its channel: it shows only while that is open.
  const { voiceTextChannelId, ...shownUi } = uiState;
  const showVoiceTextChat =
    voiceTextChannelId !== null && voiceTextChannelId === activeChannelId;
  const ui = { ...shownUi, showVoiceTextChat };

  const [voiceState, setVoiceState] = useState({
    channelId: null as string | null,
    serverId: null as string | null,
    channelName: null as string | null,
    joined: false,
  });
  const lastActiveChannels = useRef<Record<string, string>>({});

  const [localStreamState, setLocalStreamState] =
    useState<VoiceSessionStreamState | null>(null);
  const handleLocalStreamStateUpdate = useCallback(
    (state: VoiceSessionStreamState) => {
      if (!state.joined) return;
      setLocalStreamState(state);
    },
    [],
  );

  const slug = useMemo(
    () =>
      typeof window !== "undefined"
        ? window.location.pathname.split("/").filter(Boolean).slice(1)
        : [],
    [],
  );
  const initializedRef = useRef(false);
  const [bootstrapSettled, setBootstrapSettled] = useState(false);

  // Disable context menu
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", handleContextMenu);

    // The member panel shows by default from 1280 up (talk-tree-spec §3);
    // below that it starts closed and the header toggle opens it.
    if (
      typeof window.matchMedia !== "function" ||
      !window.matchMedia(MEMBER_PANEL_DEFAULT_QUERY).matches
    ) {
      uiDispatch({ type: "SET_MEMBERS", show: false });
    }

    return () => window.removeEventListener("contextmenu", handleContextMenu);
  }, []);

  // Initialize user-scoped channel recents from localStorage.
  useEffect(() => {
    if (!chatUser?.id) return;

    // Corrupt or hand-edited storage falls back to "no recents".
    lastActiveChannels.current =
      readStoredJson(
        localStorage.getItem(lastActiveChannelsKey(chatUser.id)),
        readMap(readString),
      ) ?? {};

    // Remove the pre-auth-migration global cache once we have a known user.
    localStorage.removeItem(LEGACY_LAST_ACTIVE_CHANNELS_KEY);
  }, [chatUser?.id]);

  const [authToken, setAuthToken] = useState(getDesktopAuthHandoffToken);
  const authReady = !!authToken;
  const previousThemeToken = useRef(authToken);
  const themeUserId = user?.id ?? chatUser?.id;

  const getRestorableChannelId = useCallback(
    (serverId: string, candidateId: string | null) => {
      if (!candidateId) return null;
      if (serverId === "@me") {
        return !dmChannelsLoaded ||
          dmChannels.some((channel) => channel.id === candidateId)
          ? candidateId
          : null;
      }
      const candidate = stateChannels.find(
        (channel) => channel.id === candidateId,
      );
      return candidate?.channel_type === "text" ? candidateId : null;
    },
    [dmChannels, dmChannelsLoaded, stateChannels],
  );

  // Signed in: hold the media pass third-party images load through.
  useEffect(() => {
    if (!authReady) return;
    return startMediaPass();
  }, [authReady]);

  useEffect(() => {
    if (!authReady) return;
    let current = true;
    void bootstrapChat({
      expectedUserId: user?.id,
      deferNonCritical: slug[0] !== "@me",
      startup: startupPlace(slug, user?.id),
    })
      .catch((error) => log.error("Startup load failed", error))
      .then(() => {
        // A load the next one replaced did not settle anything.
        if (current) setBootstrapSettled(true);
      });
    return () => {
      current = false;
    };
  }, [authReady, bootstrapChat, slug, user?.id]);

  useEffect(() => {
    const check = () => setAuthToken(getDesktopAuthHandoffToken());
    const unsubscribe = subscribeDesktopTokenChanges(check);
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    check();
    return () => {
      unsubscribe();
      window.removeEventListener("storage", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  useEffect(() => {
    const previous = previousThemeToken.current;
    previousThemeToken.current = authToken;
    if (previous && authToken && previous !== authToken && themeUserId)
      void reverifyThemeSession(themeUserId);
  }, [authToken, reverifyThemeSession, themeUserId]);

  // Whether chat bootstrap has verified this profile's session. Read through
  // a subscription, so render never touches the store's proof handling.
  const shouldSyncTheme = useSyncExternalStore(
    subscribeVerifiedBootstrap,
    () => !!themeUserId && !!peekVerifiedBootstrapSession(themeUserId),
    () => false,
  );

  useEffect(() => {
    resetReadStateTracking(user?.id ?? chatUser?.id ?? null);
    if (!user) return;
    const existingAvatar = chatUser?.avatar_url;
    const isR2Avatar = existingAvatar?.startsWith("/api/avatars/");

    const newUserState = {
      ...(chatUser ?? {}),
      id: user.id,
      username: chatUser?.username || deriveUsername(user),
      display_name:
        chatUser?.display_name ||
        (user.unsafeMetadata?.displayName as string) ||
        user.fullName ||
        user.username ||
        deriveUsername(user) ||
        undefined,
      avatar_url: isR2Avatar
        ? existingAvatar
        : existingAvatar || user.imageUrl || undefined,
      bio: chatUser?.bio,
      pronouns: chatUser?.pronouns,
      presence_platforms: chatUser?.presence_platforms,
      status:
        chatUser?.status ||
        (typeof window !== "undefined"
          ? (localStorage.getItem("user-status") as any)
          : null) ||
        "online",
      custom_status: chatUser?.custom_status,
    };

    if (JSON.stringify(chatUser) !== JSON.stringify(newUserState)) {
      dispatch({ type: "SET_USER", user: newUserState });
    }
  }, [user, chatUser, dispatch, resetReadStateTracking]);

  // A jump into a server whose channels may not be loaded yet: once they are, a
  // voice channel shows its text chat, which starts the jump over. It is over
  // when another channel opens first.
  const jumpToUnknownChannel = useRef<UIState["pendingJump"]>(null);
  const showJumpInVoiceChat = useCallback(() => {
    const jump = jumpToUnknownChannel.current;
    if (!jump) return;
    // From the store: the page load has switched since this render.
    const open = useChatStore.getState();
    const serverId = open.activeServerId ?? "@me";
    const isOpen = open.activeChannelId === jump.channelId;
    const loaded =
      open.channels.length > 0 || open.channelsLoadedByServerId[serverId];
    if (isOpen && !loaded) return;
    jumpToUnknownChannel.current = null;
    const channel = open.channels.find((c) => c.id === jump.channelId);
    // The list names no direct messages.
    if (!isOpen || (!channel && serverId !== "@me"))
      uiDispatch({ type: "SET_PENDING_JUMP", jump: null });
    if (!isOpen || channel?.channel_type !== "voice") return;
    uiDispatch({ type: "SET_PENDING_JUMP", jump });
    uiDispatch({ type: "SET_VOICE_TEXT", channelId: jump.channelId });
  }, []);
  useEffect(showJumpInVoiceChat, [
    stateChannels,
    activeChannelId,
    showJumpInVoiceChat,
  ]);

  useEffect(() => {
    if (initializedRef.current) return;

    let currentSlug = slug;
    if (currentSlug.length === 0 && typeof window !== "undefined") {
      const parts = window.location.pathname.split("/").filter(Boolean);
      if (parts[0] === "chat" && parts.length > 1) {
        currentSlug = parts.slice(1);
      }
    }

    const urlServer = decodeSegment(currentSlug[0]);
    const urlChannel = decodeSegment(currentSlug[1]);
    const urlMessage =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("message")
        : null;
    const isDM = urlServer === "@me" || urlServer === "%40me";
    const hasServers = servers.length > 0;

    let shouldInit = false;
    if (isDM) shouldInit = true;
    else if (urlServer) {
      if (hasServers) shouldInit = true;
    } else if (hasServers) shouldInit = true;

    if (!shouldInit) return;

    initializedRef.current = true;

    if (isDM) {
      const cachedId = lastActiveChannels.current["@me"];
      const targetId = urlChannel || getRestorableChannelId("@me", cachedId);
      dispatch({ type: "SWITCH_SERVER", serverId: "@me", channelId: targetId });
      if (urlMessage && targetId) {
        uiDispatch({
          type: "SET_PENDING_JUMP",
          jump: { channelId: targetId, messageId: urlMessage },
        });
      }
    } else if (urlServer && servers.some((s) => s.id === urlServer)) {
      const targetId =
        urlChannel || lastActiveChannels.current[urlServer] || null;
      dispatch({
        type: "SWITCH_SERVER",
        serverId: urlServer,
        channelId: targetId,
      });
      if (urlMessage && targetId) {
        const jump = { channelId: targetId, messageId: urlMessage };
        uiDispatch({ type: "SET_PENDING_JUMP", jump });
        jumpToUnknownChannel.current = jump;
        showJumpInVoiceChat();
      }
    } else if (hasServers) {
      const firstServer = servers[0].id;
      const targetId = lastActiveChannels.current[firstServer] || null;
      dispatch({
        type: "SWITCH_SERVER",
        serverId: firstServer,
        channelId: targetId,
      });
    }
  }, [servers, slug, dispatch, getRestorableChannelId, showJumpInVoiceChat]);

  useEffect(() => {
    if (!activeServerId || activeServerId === "@me") return;
    loadChannels(activeServerId);
    loadMembers(activeServerId);
  }, [activeServerId, loadChannels, loadMembers]);

  const channelsLoadedForServer = useRef<string | null>(null);
  useEffect(() => {
    if (
      !activeServerId ||
      activeServerId === "@me" ||
      stateChannels.length === 0 ||
      activeChannelId
    )
      return;
    if (channelsLoadedForServer.current === activeServerId) return;
    channelsLoadedForServer.current = activeServerId;

    const lastId = getRestorableChannelId(
      activeServerId,
      lastActiveChannels.current[activeServerId],
    );
    if (lastId && stateChannels.some((c) => c.id === lastId)) {
      dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: lastId });
      return;
    }

    const firstText = stateChannels.find((c) => c.channel_type === "text");
    if (firstText) {
      dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: firstText.id });
    }
  }, [
    stateChannels,
    activeServerId,
    activeChannelId,
    dispatch,
    getRestorableChannelId,
  ]);

  useEffect(() => {
    if (chatUser?.id && activeServerId && activeChannelId) {
      const shouldPersist =
        activeServerId === "@me" ||
        stateChannels.find((channel) => channel.id === activeChannelId)
          ?.channel_type === "text";
      if (shouldPersist) {
        lastActiveChannels.current[activeServerId] = activeChannelId;
        localStorage.setItem(
          lastActiveChannelsKey(chatUser.id),
          JSON.stringify(lastActiveChannels.current),
        );
      }
    }
  }, [chatUser?.id, activeServerId, activeChannelId, stateChannels]);

  // Validate active server channel exists after channels load
  useEffect(() => {
    if (activeServerId && activeServerId !== "@me" && activeChannelId) {
      if (
        stateChannels.length > 0 &&
        !stateChannels.some((c) => c.id === activeChannelId)
      ) {
        const firstText = stateChannels.find((c) => c.channel_type === "text");
        dispatch({
          type: "SET_ACTIVE_CHANNEL",
          channelId: firstText ? firstText.id : null,
        });
      }
    }
  }, [stateChannels, activeServerId, activeChannelId, dispatch]);

  useEffect(() => {
    if (
      !chatUser?.id ||
      !activeServerId ||
      activeServerId === "@me" ||
      !activeChannelId ||
      stateChannels.length === 0
    ) {
      return;
    }
    const activeChannel = stateChannels.find(
      (channel) => channel.id === activeChannelId,
    );
    const savedLastId = lastActiveChannels.current[activeServerId];
    if (
      activeChannel?.channel_type === "voice" &&
      savedLastId === activeChannelId
    ) {
      const firstText = stateChannels.find(
        (channel) => channel.channel_type === "text",
      );
      dispatch({
        type: "SET_ACTIVE_CHANNEL",
        channelId: firstText?.id ?? null,
      });
      if (firstText) {
        lastActiveChannels.current[activeServerId] = firstText.id;
        localStorage.setItem(
          lastActiveChannelsKey(chatUser.id),
          JSON.stringify(lastActiveChannels.current),
        );
      }
    }
  }, [chatUser?.id, stateChannels, activeServerId, activeChannelId, dispatch]);

  // Validate active DM channel exists after DM channels load.
  // Handles stale URLs / localStorage pointing to channels that no longer exist
  // (e.g. after a DB wipe). Clears to the friends view if invalid.
  useEffect(() => {
    if (activeServerId !== "@me" || !activeChannelId) return;
    if (!dmChannelsLoaded) return;
    if (!dmChannels.some((d) => d.id === activeChannelId)) {
      // Not the one to come back to either.
      if (chatUser?.id && lastActiveChannels.current["@me"]) {
        delete lastActiveChannels.current["@me"];
        localStorage.setItem(
          lastActiveChannelsKey(chatUser.id),
          JSON.stringify(lastActiveChannels.current),
        );
      }
      dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: null });
    }
  }, [
    dmChannels,
    dmChannelsLoaded,
    activeServerId,
    activeChannelId,
    chatUser?.id,
    dispatch,
  ]);

  /** The messages the address has named for a jump. */
  const jumpedTo = useRef(new Set<string | null>());
  useEffect(() => {
    if (!activeServerId) return;
    const pendingMessageId =
      activeChannelId && ui.pendingJump?.channelId === activeChannelId
        ? ui.pendingJump.messageId
        : null;
    if (pendingMessageId) jumpedTo.current.add(pendingMessageId);
    const path = buildChatUrl(
      activeServerId,
      activeChannelId,
      pendingMessageId,
    );
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (current !== path) {
      void navigate({ to: path as any, replace: true } as any).catch(() => {
        silentPush(path);
      });
    }

    // Back and Forward do not switch chats, they only bring an older address
    // with them: put the open chat's there, without a jump that is done. The
    // router hears of a Back first, and of this replace as well.
    const keepAddress = () => {
      const { pathname, search } = window.location;
      if (pathname !== "/chat" && !pathname.startsWith("/chat/")) return;
      const [open] = path.split("?");
      const message = new URLSearchParams(search).get("message");
      const jumpDone = !pendingMessageId && jumpedTo.current.has(message);
      if (decodeSegment(pathname) === decodeSegment(open) && !jumpDone) return;
      window.history.replaceState(window.history.state, "", path);
    };
    window.addEventListener("popstate", keepAddress);
    return () => window.removeEventListener("popstate", keepAddress);
  }, [activeServerId, activeChannelId, navigate, ui.pendingJump]);

  const isDmMode = activeServerId === "@me" || activeServerId === "%40me";

  // Subscribe to all servers for message delivery (Op 35)
  // This runs when the server list changes (e.g. after initial load or joining a new server)
  const subscribedServersRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (servers.length === 0) return;
    for (const server of servers) {
      if (!subscribedServersRef.current.has(server.id)) {
        subscribeServer(server.id);
        subscribedServersRef.current.add(server.id);
      }
    }
  }, [servers, subscribeServer]);

  // Subscribe to the active channel only (for typing indicators & presence)
  const activeChannelSubRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeChannelId) return;

    // Unsub from previous active channel
    if (
      activeChannelSubRef.current &&
      activeChannelSubRef.current !== activeChannelId
    ) {
      unsubscribeChannel(activeChannelSubRef.current);
    }

    // Sub to new active channel
    subscribeChannel(activeChannelId);
    activeChannelSubRef.current = activeChannelId;
  }, [activeChannelId, subscribeChannel, unsubscribeChannel]);

  const handleSelectServer = (serverId: string) => {
    if (serverId === activeServerId) return;

    if (serverId === "@me") {
      const lastDmId = lastActiveChannels.current["@me"];
      const targetDmId = getRestorableChannelId("@me", lastDmId);
      dispatch({
        type: "SWITCH_SERVER",
        serverId: "@me",
        channelId: targetDmId,
      });
      return;
    }

    channelsLoadedForServer.current = null;
    const lastId = lastActiveChannels.current[serverId];

    dispatch({ type: "SWITCH_SERVER", serverId, channelId: lastId || null });
  };

  const handleSelectChannel = useCallback(
    (
      channelId: string,
      options?: { isJump?: boolean; forceVoiceJoin?: boolean },
    ) => {
      const targetChannel = stateChannels.find(
        (channel) => channel.id === channelId,
      );
      const shouldAutoJoinVoice =
        !!targetChannel &&
        targetChannel.channel_type === "voice" &&
        !options?.isJump;
      if (shouldAutoJoinVoice) prewarmAudioContext();

      if (channelId === activeChannelId) {
        uiDispatch({ type: "SET_SIDEBAR", open: false });
        if (options?.forceVoiceJoin && shouldAutoJoinVoice) {
          uiDispatch({ type: "SET_SIDEBAR", open: false });
          uiDispatch({ type: "SET_VOICE_JOIN_ON_SELECT", channelId });

          if (!options.isJump) {
            uiDispatch({ type: "SET_PENDING_JUMP", jump: null });
          }
        }

        if (!options?.isJump) {
          uiDispatch({ type: "SET_PENDING_JUMP", jump: null });
        }
        return;
      }

      dispatch({ type: "SET_ACTIVE_CHANNEL", channelId });
      uiDispatch({ type: "SET_SIDEBAR", open: false });
      uiDispatch({
        type: "SET_VOICE_JOIN_ON_SELECT",
        channelId: shouldAutoJoinVoice ? channelId : null,
      });

      if (!options?.isJump) {
        uiDispatch({ type: "SET_VOICE_TEXT", channelId: null });
        uiDispatch({ type: "SET_PENDING_JUMP", jump: null });
      }
    },
    [activeChannelId, dispatch, stateChannels],
  );

  /** The newest jump: an older one still looking for its channel is over. */
  const lastJump = useRef<unknown>(null);
  useEffect(() => {
    // Our list can miss a channel, as one a changed role has opened to us, or
    // not be here yet. If it cannot be read then, the jump tries without it.
    const lookForChannel = async (
      detail: unknown,
      serverId: string,
      channelId: string,
    ) => {
      const listOf = () => useChatStore.getState().channelsByServerId[serverId];
      const before = listOf();
      await loadChannels(serverId, { force: true });
      const open = useChatStore.getState();
      if (
        lastJump.current !== detail ||
        open.activeServerId !== activeServerId ||
        open.activeChannelId !== activeChannelId
      )
        return;
      const list = listOf();
      if (!list || list.some((c) => c.id === channelId))
        window.dispatchEvent(new CustomEvent("navigate-channel", { detail }));
      else sayJumpFailed(list === before ? COULD_NOT_JUMP : CHAT_NOT_AVAILABLE);
    };
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const channelId = typeof detail === "string" ? detail : detail.channelId;
      const messageId = typeof detail === "object" ? detail.messageId : null;
      // null: a direct message. Left out: a channel of the open server.
      const serverId = detail.serverId === null ? "@me" : detail.serverId;
      const switches = !!serverId && serverId !== activeServerId;
      // A server we are no longer in has nothing to open. An empty list may
      // just not be here yet.
      if (
        switches &&
        serverId !== "@me" &&
        !servers.some((s) => s.id === serverId)
      ) {
        return sayJumpFailed(
          servers.length > 0 ? CHAT_NOT_AVAILABLE : COULD_NOT_JUMP,
        );
      }
      // Nor has a chat missing from its list. Until we know, nothing changes.
      const place = serverId ?? activeServerId;
      const lists = useChatStore.getState().channelsByServerId;
      const list =
        place !== "@me" ? lists[place] : dmChannelsLoaded ? dmChannels : null;
      const isMissing = list
        ? (switches || channelId !== activeChannelId) &&
          list.every((c) => c.id !== channelId)
        : switches && place !== "@me" && !!activeServerId;
      if (isMissing && place === "@me")
        return sayJumpFailed(CHAT_NOT_AVAILABLE);
      const hasLooked = lastJump.current === detail;
      lastJump.current = detail;
      if (isMissing && !hasLooked)
        return void lookForChannel(detail, place, channelId);

      if (channelId) {
        const targetChannels: Channel[] | undefined = switches
          ? useChatStore.getState().channelsByServerId[serverId]
          : stateChannels;
        const targetChannel = targetChannels?.find((c) => c.id === channelId);
        const isTargetVoice = targetChannel?.channel_type === "voice";

        if (messageId) {
          uiDispatch({
            type: "SET_PENDING_JUMP",
            jump: { channelId, messageId },
          });
          if (isTargetVoice) {
            uiDispatch({ type: "SET_VOICE_TEXT", channelId });
          }
          jumpToUnknownChannel.current = targetChannels
            ? null
            : { channelId, messageId };
        }

        if (switches) {
          dispatch({ type: "SWITCH_SERVER", serverId, channelId });
          uiDispatch({ type: "SET_SIDEBAR", open: false });
          uiDispatch({ type: "SET_VOICE_JOIN_ON_SELECT", channelId: null });
        } else {
          handleSelectChannel(channelId, { isJump: !!messageId });
        }

        if (messageId && channelId === activeChannelId) {
          const event = new CustomEvent("jump-to-message", {
            detail: { channelId, messageId },
          });
          window.dispatchEvent(event);
        }
      }
    };
    window.addEventListener("navigate-channel", handler);
    return () => window.removeEventListener("navigate-channel", handler);
  }, [
    handleSelectChannel,
    stateChannels,
    servers,
    dmChannels,
    dmChannelsLoaded,
    loadChannels,
    activeServerId,
    activeChannelId,
    dispatch,
  ]);

  const closeVoiceTextChat = useCallback(
    () => uiDispatch({ type: "SET_VOICE_TEXT", channelId: null }),
    [],
  );
  const handleToggleVoiceTextChat = useCallback(
    () =>
      uiDispatch({
        type: "SET_VOICE_TEXT",
        channelId: showVoiceTextChat ? null : activeChannelId,
      }),
    [showVoiceTextChat, activeChannelId],
  );

  const onVoiceJoin = useCallback(() => {
    const { status } = useCallStore.getState();
    if (status === "active") {
      useCallStore.getState().endCall("switched");
    }
    uiDispatch({ type: "SET_VOICE_JOIN_ON_SELECT", channelId: null });
    // Resolve the channel name now, while `channels` still belongs to the correct server
    const name =
      stateChannels.find((c) => c.id === activeChannelId)?.name ?? null;
    setVoiceState({
      channelId: activeChannelId,
      serverId: activeServerId,
      channelName: name,
      joined: true,
    });
  }, [activeChannelId, activeServerId, stateChannels]);

  const onVoiceLeave = useCallback(() => {
    uiDispatch({ type: "SET_VOICE_JOIN_ON_SELECT", channelId: null });
    setVoiceState({
      channelId: null,
      serverId: null,
      channelName: null,
      joined: false,
    });
    setLocalStreamState(null);
  }, []);

  return {
    ui,
    uiDispatch,
    voiceState,
    setVoiceState,
    localStreamState,
    setLocalStreamState: handleLocalStreamStateUpdate,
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
  };
}

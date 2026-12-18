import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { lazy } from "@/lib/recoverable-lazy";
import {
  getStandbyIntent,
  isStandbyGateOpen,
  noteStandbyPageLoad,
  subscribeStandbyGate,
} from "@/lib/voice/standby-gate";
import {
  rememberJoinedVoiceChannel,
  selectStandbyChannelIds,
  type OccupiedVoiceStandbyInput,
} from "@/lib/voice/voice-standby-targets";
import { useChatStore } from "@/stores/chat-store";
import { loadVoiceStandbyHost } from "./voice-standby-host-chunk";
import { prefetchVoiceChannelViewOnce } from "./voice-view-prefetch";

const VoiceStandbyHost = lazy(loadVoiceStandbyHost);

/** Longest the shell waits for an idle moment before warming standby. */
const IDLE_TIMEOUT_MS = 4_000;

function subscribeVerified(listener: () => void) {
  return useChatStore.getState().actions.subscribeVerifiedBootstrap(listener);
}

/** Runs `callback` on the page's next idle moment; returns its cancel. */
function onIdle(callback: () => void): () => void {
  let done = false;
  const run = () => {
    done = true;
    callback();
  };
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    return () => {
      if (!done) cancelIdleCallback(handle);
    };
  }
  const handle = setTimeout(run, 1_500);
  return () => clearTimeout(handle);
}

/**
 * True once the page has had an idle moment since `enabled` last turned on:
 * each time it turns off, the next warm-up waits for an idle moment again.
 */
function useIdleAfter(enabled: boolean): boolean {
  const [ready, setReady] = useState(false);
  if (!enabled && ready) setReady(false);
  useEffect(() => {
    if (!enabled || ready) return;
    return onIdle(() => setReady(true));
  }, [enabled, ready]);
  return enabled && ready;
}

/**
 * Warms the active server's most likely voice channel (the occupied one
 * open here, else the one last joined) from any route, so the first join
 * finds a session already negotiated. It waits for the chat bootstrap, an
 * idle moment and the signed-in account's verified session, and only while
 * the tab is visible and was used in the last minute (`standby-gate`; the
 * page load itself counts once, on an idle moment after the bootstrap). It
 * drops everything the moment any of that stops holding: the host, and with
 * it the warm session, only exists while all of it does.
 */
export function VoiceStandbyLauncher({
  standby,
  bootstrapSettled,
}: {
  standby: OccupiedVoiceStandbyInput;
  bootstrapSettled: boolean;
}) {
  const joinedChannelId = standby.joinedChannelId;
  const joinedUserId = standby.user?.id;
  const joinedServerId = joinedChannelId
    ? standby.channels.find((channel) => channel.id === joinedChannelId)
        ?.server_id
    : undefined;
  useEffect(() => {
    if (joinedUserId && joinedChannelId && joinedServerId) {
      rememberJoinedVoiceChannel(joinedUserId, joinedServerId, joinedChannelId);
    }
  }, [joinedUserId, joinedChannelId, joinedServerId]);
  // Nothing (not even the interaction listeners) before the bootstrap.
  if (!bootstrapSettled) return null;
  return <SettledStandbyLauncher standby={standby} />;
}

function SettledStandbyLauncher({
  standby,
}: {
  standby: OccupiedVoiceStandbyInput;
}) {
  const userId = standby.user?.id;
  const verified = useSyncExternalStore(
    subscribeVerified,
    () =>
      !!userId &&
      !!useChatStore.getState().actions.peekVerifiedBootstrapSession(userId),
    () => false,
  );
  // A visible load counts as use of the page, so an occupied server warms
  // right after boot. Only after the bootstrap, for a verified account, and
  // on an idle moment so it never competes with the first render.
  useEffect(() => {
    if (!verified) return;
    return onIdle(noteStandbyPageLoad);
  }, [verified]);
  // The voice stage's chunks, ahead of the first join: after the verified
  // bootstrap, on an idle moment, and only for a server that has a voice
  // channel to join (occupied or not).
  const hasVoiceChannel =
    !!standby.serverId &&
    standby.serverId !== "@me" &&
    standby.channels.some(
      (channel) =>
        channel.server_id === standby.serverId &&
        channel.channel_type === "voice",
    );
  useEffect(() => {
    if (!verified || !hasVoiceChannel) return;
    return onIdle(prefetchVoiceChannelViewOnce);
  }, [verified, hasVoiceChannel]);
  const gateOpen = useSyncExternalStore(
    subscribeStandbyGate,
    isStandbyGateOpen,
    () => false,
  );
  const intent = useSyncExternalStore(
    subscribeStandbyGate,
    getStandbyIntent,
    () => null,
  );
  const [target] = selectStandbyChannelIds(standby, intent);
  const wanted = verified && gateOpen && target !== undefined;
  const idle = useIdleAfter(wanted);
  // A voice row pointed at, focused or pressed is about to be joined: warm
  // (or keep) its session now, not on the next idle moment.
  const pointedAt =
    !!intent &&
    intent.userId === userId &&
    intent.serverId === standby.serverId &&
    target === intent.channelId;
  if (!wanted || !(idle || pointedAt)) return null;
  return (
    <Suspense fallback={null}>
      <VoiceStandbyHost standby={standby} />
    </Suspense>
  );
}

import {
  lazy,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  isStandbyGateOpen,
  subscribeStandbyGate,
} from "@/lib/voice/standby-gate";
import {
  rememberJoinedVoiceChannel,
  selectStandbyChannelIds,
  type OccupiedVoiceStandbyInput,
} from "@/lib/voice/voice-standby-targets";
import { useChatStore } from "@/stores/chat-store";

const VoiceStandbyHost = lazy(() => import("./VoiceStandbyHost"));

/** Longest the shell waits for an idle moment before warming standby. */
const IDLE_TIMEOUT_MS = 4_000;

function subscribeVerified(listener: () => void) {
  return useChatStore.getState().actions.subscribeVerifiedBootstrap(listener);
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
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(() => setReady(true), {
        timeout: IDLE_TIMEOUT_MS,
      });
      return () => cancelIdleCallback(handle);
    }
    const handle = setTimeout(() => setReady(true), 1_500);
    return () => clearTimeout(handle);
  }, [enabled, ready]);
  return enabled && ready;
}

/**
 * Warms the active server's most likely voice channel (the occupied one
 * open here, else the one last joined) from any route, so the first join
 * finds a session already negotiated. It waits for the chat bootstrap, an
 * idle moment and the signed-in account's verified session, and only while
 * the tab is visible and was used in the last minute (`standby-gate`). It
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
  const gateOpen = useSyncExternalStore(
    subscribeStandbyGate,
    isStandbyGateOpen,
    () => false,
  );
  const wanted =
    verified && gateOpen && selectStandbyChannelIds(standby).length > 0;
  const idle = useIdleAfter(wanted);
  if (!wanted || !idle) return null;
  return (
    <Suspense fallback={null}>
      <VoiceStandbyHost standby={standby} />
    </Suspense>
  );
}

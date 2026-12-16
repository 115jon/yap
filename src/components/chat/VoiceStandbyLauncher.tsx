import {
  lazy,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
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

/** True once the page has had an idle moment after `enabled` first held. */
function useIdleAfter(enabled: boolean): boolean {
  const [ready, setReady] = useState(false);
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
  return ready;
}

/**
 * Warms the active server's occupied voice channels from any route, so the
 * first join finds a session already negotiated. It waits for the chat
 * bootstrap, an idle moment and the signed-in account's verified session, and
 * it drops everything the moment the account or session changes: the host,
 * and with it every warm session, only exists while all of them hold.
 */
export function VoiceStandbyLauncher({
  standby,
  bootstrapSettled,
}: {
  standby: OccupiedVoiceStandbyInput;
  bootstrapSettled: boolean;
}) {
  const userId = standby.user?.id;
  const verified = useSyncExternalStore(
    subscribeVerified,
    () =>
      !!userId &&
      !!useChatStore.getState().actions.peekVerifiedBootstrapSession(userId),
    () => false,
  );
  const wanted =
    bootstrapSettled && verified && selectStandbyChannelIds(standby).length > 0;
  const idle = useIdleAfter(wanted);
  if (!wanted || !idle) return null;
  return (
    <Suspense fallback={null}>
      <VoiceStandbyHost standby={standby} />
    </Suspense>
  );
}

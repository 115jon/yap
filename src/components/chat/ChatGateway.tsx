import {
  ACCOUNT_CHECK_LIMIT_MS,
  readAuthState,
  subscribeAuthState,
} from "@/lib/auth-state";
import { useAppSessionState } from "@/lib/app-session-recovery";
import { getDesktopAuthHandoffToken } from "@/lib/desktop-auth";
import { noteSignedInUser } from "@/lib/identity-switch";
import { onPageWake } from "@/lib/realtime-socket/page-wake";
import { useChatStore } from "@/stores/chat-store";
import { useAuth } from "@kova/react";
import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Headless component that initializes and manages the
 * Chat WebSocket Gateway connection upon mount.
 *
 * Invite deep links (yap://invite/:code) are handled once, by
 * DesktopDeepLinkBridge in src/routes/__root.tsx.
 */
/**
 * How long a disconnect waits, so a remount right after an unmount (strict
 * mode, or the chat layout moving in the tree) keeps the live socket.
 */
const DISCONNECT_GRACE_MS = 500;

/**
 * The disconnect the last unmount scheduled. Module-wide, not per instance:
 * the instance that mounts next is a different one and must be able to
 * cancel it.
 */
let pendingDisconnect: ReturnType<typeof setTimeout> | null = null;

type ChatGatewayProps = {
  authenticatedUserId?: string | null;
  /**
   * The account behind the chat is being checked: keep the socket as it is
   * (the same account keeps it without a reconnect) until the check settles,
   * for at most ACCOUNT_CHECK_LIMIT_MS. A sign-out still ends it at once.
   */
  hold?: boolean;
};

export function ChatGateway({
  authenticatedUserId,
  hold = false,
}: ChatGatewayProps) {
  const { userId, isLoaded } = useAuth();
  const initGateway = useChatStore((s) => s.gateway.initGateway);
  const disconnectGateway = useChatStore((s) => s.gateway.disconnectGateway);

  const sessionState = useAppSessionState();
  const account = useSyncExternalStore(
    subscribeAuthState,
    readAuthState,
    () => null,
  );
  const tokenReady = isLoaded || !!getDesktopAuthHandoffToken();
  const routeUserId =
    authenticatedUserId === "web" || authenticatedUserId === "oauth-callback"
      ? null
      : authenticatedUserId;
  // Wait for auth to settle before the first connect: the DO needs a real
  // Kova user id for Identify.
  const knownUserId =
    account?.userId ?? (tokenReady ? (userId ?? routeUserId ?? null) : null);
  // Once connected, the id going missing (the SDK loading or refetching, the
  // route rerunning on the client as "web") keeps the socket. Only a session
  // that is really gone lets it go.
  const [keptUserId, setKeptUserId] = useState<string | null>(null);
  // A signed-out session ends the socket even while the SDK still reports
  // the user it had (it does not hear of a sign-out in another tab).
  const gatewayUserId =
    sessionState === "signed-out" || sessionState === "storage-unavailable"
      ? null
      : (knownUserId ?? keptUserId);
  if (gatewayUserId !== keptUserId) setKeptUserId(gatewayUserId);

  // The connection as it stood when a hold began: neither a new user id nor a
  // new record moves it until the hold ends.
  const live = { userId: gatewayUserId, nonce: account?.nonce };
  const [held, setHeld] = useState(live);
  if (!hold && (held.userId !== live.userId || held.nonce !== live.nonce))
    setHeld(live);
  const [holdExpired, setHoldExpired] = useState(false);
  if (!hold && holdExpired) setHoldExpired(false);
  useEffect(() => {
    if (!hold) return;
    const timer = setTimeout(
      () => setHoldExpired(true),
      ACCOUNT_CHECK_LIMIT_MS,
    );
    return () => clearTimeout(timer);
  }, [hold]);
  const socket = !hold
    ? live
    : // A sign-out, or a check that never settled, lets the socket go.
      {
        userId: live.userId && !holdExpired ? held.userId : null,
        nonce: held.nonce,
      };
  const socketUserId = socket.userId;

  useEffect(() => {
    if (!socketUserId) return;

    // If a previous instance's unmount left a disconnect pending, cancel it.
    if (pendingDisconnect) {
      clearTimeout(pendingDisconnect);
      pendingDisconnect = null;
    }

    useChatStore.getState().gateway.setGatewayUserId(socketUserId);
    initGateway(socketUserId);

    return () => {
      // Components unmount and remount at once in strict mode, and when the
      // layout above moves in the tree. We delay the actual disconnect
      // slightly so that if a gateway mounts within that window, we preserve
      // the active WebSocket session.
      if (pendingDisconnect) clearTimeout(pendingDisconnect);
      pendingDisconnect = setTimeout(() => {
        pendingDisconnect = null;
        disconnectGateway();
      }, DISCONNECT_GRACE_MS);
    };
  }, [initGateway, disconnectGateway, socketUserId, socket.nonce]);

  useEffect(() => {
    // Another user replacing the one on screen: start clean as them (the
    // gateway still switches, in case the reload does not happen).
    noteSignedInUser(socketUserId);
    useChatStore.getState().gateway.setGatewayUserId(socketUserId);
  }, [socketUserId]);

  // A backgrounded tab or a sleeping phone throttles or freezes timers, so a
  // pending retry can sit for its whole backoff (up to 30s) after the user is
  // back, and a socket that died in the background is only noticed after
  // three missed heartbeats. Wake the gateway the moment the page returns.
  // (Each SFUClient wakes its call sockets from the same page-wake source.)
  useEffect(() => onPageWake(() => useChatStore.getState().gateway.wake()), []);

  return null;
}

import { getDesktopAuthHandoffToken } from "@/lib/desktop-auth";
import { onPageWake } from "@/lib/realtime-socket/page-wake";
import { useChatStore } from "@/stores/chat-store";
import { useAuth } from "@kova/react";
import { useEffect } from "react";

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
};

export function ChatGateway({ authenticatedUserId }: ChatGatewayProps) {
  const { userId, isLoaded } = useAuth();
  const initGateway = useChatStore((s) => s.gateway.initGateway);
  const _setGatewayUserId = useChatStore((s) => s.gateway.setGatewayUserId);
  const disconnectGateway = useChatStore((s) => s.gateway.disconnectGateway);

  const tokenReady = isLoaded || !!getDesktopAuthHandoffToken();
  const routeUserId =
    authenticatedUserId === "web" || authenticatedUserId === "oauth-callback"
      ? null
      : authenticatedUserId;
  const gatewayUserId = userId ?? routeUserId;

  useEffect(() => {
    // Wait for auth to settle before initialising the gateway: the DO needs
    // a real Kova user id for Identify.
    if (!tokenReady) return;
    if (!gatewayUserId) return;

    // If a previous instance's unmount left a disconnect pending, cancel it.
    if (pendingDisconnect) {
      clearTimeout(pendingDisconnect);
      pendingDisconnect = null;
    }

    initGateway(gatewayUserId);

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
  }, [initGateway, disconnectGateway, gatewayUserId, tokenReady]);

  useEffect(() => {
    useChatStore.getState().gateway.setGatewayUserId(gatewayUserId);
  }, [gatewayUserId]);

  // A backgrounded tab or a sleeping phone throttles or freezes timers, so a
  // pending retry can sit for its whole backoff (up to 30s) after the user is
  // back, and a socket that died in the background is only noticed after
  // three missed heartbeats. Wake the gateway the moment the page returns.
  // (Each SFUClient wakes its call sockets from the same page-wake source.)
  useEffect(() => onPageWake(() => useChatStore.getState().gateway.wake()), []);

  return null;
}

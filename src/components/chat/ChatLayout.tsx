import {
  recheckAppSession,
  getAppSessionState,
  useAppSessionState,
} from "@/lib/app-session-recovery";
import { readAuthState } from "@/lib/auth-state";
import { signInFromHere } from "@/lib/sign-in-here";
import CommandMenu from "@/components/CommandMenu";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ChatGateway } from "@/components/chat/ChatGateway";
import ChatPageClient from "@/components/chat/ChatPageClient";
import { ConnectionReturn } from "@/components/chat/ConnectionReturn";
import { ConnectionOverlay } from "@/components/chat/ConnectionOverlay";
import { ImageViewerModal } from "@/components/chat/ImageViewerModal";
import { PendingDeletionGate } from "@/components/chat/PendingDeletionGate";
import { SettingsHost } from "@/components/chat/SettingsHost";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { useAuthExchangeStatus } from "@/lib/auth-code-exchange";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The signed-in shell behind /chat: one of four modules the server build leaves
 * out (vite.config.ts, importProtection: ChatLayout, ChatPageClient,
 * RoomVoiceView, ProfilePanel), because the route renders only in
 * the browser (`ssr: "data-only"`). Nothing the server renders may import it.
 */

function buildPostAuthCallbackUrl(): string {
  if (typeof window === "undefined") return "/chat";

  const url = new URL(window.location.href);
  url.searchParams.delete("kova_auth_code");
  url.searchParams.delete("ralph_auth_code");
  url.searchParams.delete("code");

  return `${url.pathname}${url.search}${url.hash}`;
}

export function ChatLayout({ userId }: { userId: string }) {
  if (userId === "oauth-callback") {
    return <ChatAuthCallbackGate />;
  }

  return <ChatSessionView userId={userId} />;
}

function ChatSessionView({ userId }: { userId: string }) {
  const cachedChat = useRef<HTMLDivElement>(null);
  const [restoring, setRestoring] = useState(false);
  const session = useAppSessionState();
  const check = useCallback(async () => {
    if (await recheckAppSession()) setRestoring(false);
  }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onHide = (event: PageTransitionEvent) => {
      if (!event.persisted || !cachedChat.current) return;
      cachedChat.current.hidden = true;
    };
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      const record = readAuthState();
      if (
        record?.state === "signed-in" &&
        (!record.expiresAt || record.expiresAt > Date.now()) &&
        getAppSessionState() === "active"
      ) {
        if (cachedChat.current) cachedChat.current.hidden = false;
        return;
      }
      setRestoring(true);
      void check();
      clearTimeout(timer);
      timer = setTimeout(() => void check(), 15_000);
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, [check]);
  useEffect(() => {
    if (!restoring && cachedChat.current) cachedChat.current.hidden = false;
  }, [restoring]);

  const accountChanged =
    !!readAuthState()?.userId &&
    userId !== "web" &&
    userId !== readAuthState()?.userId;
  const reloadable = session === "storage-unavailable" || accountChanged;
  const blocked = restoring || reloadable;
  return (
    <>
      {blocked ? (
        <section
          className="grid min-h-dvh place-content-center bg-[var(--rm-bg-primary)]"
          aria-label="Session recovery"
        >
          <EmptyState
            motif={session === "signed-out" ? "empty" : "mark"}
            loading={session !== "signed-out" && !reloadable}
            title={
              session === "storage-unavailable"
                ? "Session storage is unavailable"
                : session === "signed-out"
                  ? "Signed out"
                  : accountChanged
                    ? "Signed in as someone else"
                    : "Checking your session…"
            }
            description={
              session === "signed-out"
                ? "Sign in again to pick up where you left off."
                : undefined
            }
            action={
              session === "signed-out" ? (
                <Button onClick={signInFromHere}>Sign in</Button>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() =>
                    reloadable ? window.location.reload() : void check()
                  }
                >
                  {reloadable ? "Reload" : "Retry"}
                </Button>
              )
            }
          />
        </section>
      ) : null}
      <div ref={cachedChat} hidden={blocked} inert={blocked}>
        {/* An account waiting for deletion gets the restore screen instead. */}
        <PendingDeletionGate>
          {blocked ? null : <ChatGateway authenticatedUserId={userId} />}
          {/* The app is inert while the cold-load screen covers it. */}
          <ConnectionOverlay>
            <ChatPageClient />
            <ImageViewerModal />
            <SettingsHost />
            <ConnectionReturn />
            <CommandMenu />
          </ConnectionOverlay>
        </PendingDeletionGate>
      </div>
    </>
  );
}

function ChatAuthCallbackGate() {
  const exchange = useAuthExchangeStatus();
  const navigate = useNavigate();
  const target = buildPostAuthCallbackUrl();
  const authenticated =
    exchange === "succeeded" && !!getStoredKovaAuthSessionToken();

  useEffect(() => {
    if (authenticated) void navigate({ href: target, replace: true });
  }, [authenticated, navigate, target]);

  if (exchange === "failed") {
    return (
      <Navigate
        to="/sign-in"
        search={{ redirect_url: target, auth_failed: true }}
        replace
      />
    );
  }
  // No code reached this document: the sign-in route decides from the record.
  if (exchange === "idle") {
    return <Navigate to="/sign-in" search={{ redirect_url: target }} replace />;
  }

  return <div className="min-h-dvh bg-[var(--rm-bg-primary)]" />;
}

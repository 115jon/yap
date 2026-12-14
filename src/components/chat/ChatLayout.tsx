import CommandMenu from "@/components/CommandMenu";
import { ChatGateway } from "@/components/chat/ChatGateway";
import ChatPageClient from "@/components/chat/ChatPageClient";
import { ConnectionReturn } from "@/components/chat/ConnectionReturn";
import { ConnectionOverlay } from "@/components/chat/ConnectionOverlay";
import { ImageViewerModal } from "@/components/chat/ImageViewerModal";
import { PendingDeletionGate } from "@/components/chat/PendingDeletionGate";
import { SettingsHost } from "@/components/chat/SettingsHost";
import ThemePreferenceBootstrap from "@/components/ThemePreferenceBootstrap";
import { setStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { useAuthCodeExchangePending } from "@/lib/auth-code-exchange";
import { useAuth } from "@kova/react";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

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

  return (
    // An account waiting for deletion gets the restore screen instead.
    <PendingDeletionGate>
      <ThemePreferenceBootstrap />
      <ChatGateway authenticatedUserId={userId} />
      {/* The app is inert while the cold-load screen covers it. */}
      <ConnectionOverlay>
        <ChatPageClient />
        <ImageViewerModal />
        <SettingsHost />
        <ConnectionReturn />
        <CommandMenu />
      </ConnectionOverlay>
    </PendingDeletionGate>
  );
}

function ChatAuthCallbackGate() {
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const exchangePending = useAuthCodeExchangePending();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // Signed out until the SDK has traded the code for a token.
    if (!isLoaded || exchangePending) return;

    let cancelled = false;

    async function finishCallback() {
      if (!isSignedIn) {
        setFailed(true);
        return;
      }

      const token = await getToken().catch(() => null);
      if (cancelled) return;

      if (token) {
        setStoredKovaAuthSessionToken(token);
        const target = buildPostAuthCallbackUrl();
        void navigate({ to: target as any, replace: true } as any).catch(() => {
          window.location.replace(target);
        });
        return;
      }

      setFailed(true);
    }

    void finishCallback();

    return () => {
      cancelled = true;
    };
  }, [exchangePending, getToken, isLoaded, isSignedIn, navigate]);

  if (failed) {
    return (
      <Navigate
        to="/sign-in"
        search={{ redirect_url: buildPostAuthCallbackUrl() }}
        replace
      />
    );
  }

  return <div className="min-h-dvh bg-[var(--rm-bg-primary)]" />;
}

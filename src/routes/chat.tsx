import { ChatLayout } from "@/components/chat/ChatLayout";
import { SplashScreen } from "@/components/SplashScreen";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { primeMediaGrant } from "@/lib/media-grant";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";

const authGuard = createServerFn().handler(async () => {
  const { auth } = await import("@/lib/kova-auth-server");
  const { userId } = await auth();
  return { userId: userId ?? null };
});

function buildRedirectUrl(location: {
  pathname: string;
  searchStr?: string;
  hash?: string;
}): string {
  const search = location.searchStr
    ? location.searchStr.startsWith("?")
      ? location.searchStr
      : `?${location.searchStr}`
    : "";
  const hash = location.hash
    ? location.hash.startsWith("#")
      ? location.hash
      : `#${location.hash}`
    : "";

  return `${location.pathname}${search}${hash}`;
}

export const Route = createFileRoute("/chat")({
  // The signed-in shell needs the browser (gateway socket, local token,
  // WebGL, workers), so the server runs only beforeLoad and sends the
  // splash; the shell renders after hydration. See vite.config.ts for the
  // modules this keeps out of the Worker bundle.
  ssr: "data-only",
  pendingComponent: SplashScreen,
  component: ChatRoute,
  beforeLoad: async ({ location }) => {
    const search = location.search as Record<string, unknown>;
    const hasAuthTransferCode =
      typeof search?.kova_auth_code === "string" ||
      typeof search?.ralph_auth_code === "string" ||
      location.searchStr.includes("kova_auth_code=") ||
      location.searchStr.includes("ralph_auth_code=");
    if (hasAuthTransferCode) return { userId: "oauth-callback" };
    if (typeof window !== "undefined" && getStoredKovaAuthSessionToken()) {
      // Private media URLs are signed with the media grant: have it before
      // the first render, or the first images would load unsigned.
      await primeMediaGrant();
      return { userId: "web" };
    }
    const result = await authGuard();
    if (!result.userId) {
      throw redirect({
        to: "/sign-in",
        search: { redirect_url: buildRedirectUrl(location) },
      });
    }
    return { userId: result.userId };
  },
  head: () => ({
    meta: [
      { title: "Chat — Yap" },
      {
        name: "description",
        content:
          "Connect with your communities on Yap. Real-time messaging, voice, and video in one place.",
      },
    ],
  }),
});

function ChatRoute() {
  const { userId } = Route.useRouteContext();
  return <ChatLayout userId={userId} />;
}

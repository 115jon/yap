import { ChatLayout } from "@/components/chat/ChatLayout";
import { SplashScreen } from "@/components/SplashScreen";
import {
  chatSignInRedirect,
  DEFERRED_CHAT_AUTH_TIMEOUT_MS,
  deferredChatAuth,
  hasSessionCredentials,
  isDeferredChatAuth,
  resolveDeferredChatAuth,
} from "@/lib/chat-entry";
import { clog } from "@/lib/console-logger";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { primeMediaGrant } from "@/lib/media-grant";
import { routePreloadHeaders } from "@/server/route-preloads";
import {
  createFileRoute,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";

const log = clog("ChatEntry");

const authGuard = createServerFn().handler(async () => {
  const { auth, requestCredentials } = await import("@/lib/kova-auth-server");
  // A request with no credentials has nothing to look up: say so, so the
  // route can leave the question to the browser (see beforeLoad).
  if (!hasSessionCredentials(requestCredentials())) {
    return { userId: null, hadCredentials: false };
  }
  const { userId } = await auth();
  return { userId: userId ?? null, hadCredentials: true };
});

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
    if (hasAuthTransferCode)
      return { userId: "oauth-callback", deferAuth: false as const };
    if (typeof window !== "undefined" && getStoredKovaAuthSessionToken()) {
      // Private media URLs are signed with the media grant: have it before
      // the first render, or the first images would load unsigned.
      await primeMediaGrant();
      return { userId: "web", deferAuth: false as const };
    }
    const result = await authGuard();
    if (!result.userId) {
      // A cold load by a browser that sent nothing a session could ride on.
      // Its web session may be a token in local storage, which only the
      // browser can read, so redirecting here would bounce every signed-in
      // visitor through /sign-in. Send the splash and let ChatRoute check
      // the token after hydration (on the server only: a client navigation
      // asking the server has no such excuse).
      if (typeof window === "undefined" && !result.hadCredentials) {
        return deferredChatAuth();
      }
      throw redirect({
        to: "/sign-in",
        search: { redirect_url: chatSignInRedirect(location) },
      });
    }
    return { userId: result.userId, deferAuth: false as const };
  },
  // The chunks the HTML preloads for this route, also as a `Link` header so
  // the edge can send them as an early hint. Set here, on the parent, it
  // covers /chat and every route under it, and never a redirected sign-in.
  headers: async ({ match, matches }) => {
    const preloads = await routePreloadHeaders(matches.map((m) => m.routeId));
    if (!isDeferredChatAuth(match.context)) return preloads;
    // The splash a credential-less request gets is a shell for whoever asked:
    // never stored, never indexed.
    return {
      ...preloads,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    };
  },
  head: () => ({
    meta: [
      { title: "Chat — Yap" },
      { name: "robots", content: "noindex" },
      {
        name: "description",
        content:
          "Connect with your communities on Yap. Real-time messaging, voice, and video in one place.",
      },
    ],
  }),
});

function ChatRoute() {
  const context = Route.useRouteContext();
  // One element at one position for both contexts: the server's deferred
  // context and a client rerun of beforeLoad (which knows the stored token)
  // are different trees otherwise, and switching between them would unmount
  // the chat shell and its gateway socket mid-connect.
  return (
    <ChatEntryGate contextUserId={context.deferAuth ? null : context.userId} />
  );
}

/**
 * Shows the splash until a user id is known, then the chat shell. The id
 * comes from the route context when the route could vouch for the user.
 *
 * Otherwise the server could not tell whether this browser is signed in (it
 * sent no credentials), and with `ssr: "data-only"` the client reuses the
 * server's beforeLoad result instead of running its own, so the check runs
 * here: the splash stays up until the stored token is found, or the visitor
 * is sent to sign in, to come back to this exact location.
 *
 * Once an id is known the shell stays mounted, whatever the context does
 * after that.
 */
function ChatEntryGate({ contextUserId }: { contextUserId: string | null }) {
  const router = useRouter();
  const navigate = useNavigate();
  const [resolvedUserId, setResolvedUserId] = useState<string | null>(null);
  const userId = contextUserId ?? resolvedUserId;
  const needsCheck = userId === null;

  useEffect(() => {
    if (!needsCheck) return;
    // Set once the outcome is acted on, or on unmount: whichever of the
    // check, its failure and the timeout comes first wins, and nothing
    // runs after it.
    let done = false;
    const signIn = () => {
      void navigate({
        to: "/sign-in",
        search: { redirect_url: chatSignInRedirect(router.state.location) },
        replace: true,
      });
    };
    const finish = (id: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (id) setResolvedUserId(id);
      else signIn();
    };
    const timer = setTimeout(() => {
      log.warn("The sign-in check did not finish, going to sign in");
      finish(null);
    }, DEFERRED_CHAT_AUTH_TIMEOUT_MS);

    void resolveDeferredChatAuth().then(finish, (error: unknown) => {
      log.error("The sign-in check failed, going to sign in", {
        message: error instanceof Error ? error.message : String(error),
      });
      finish(null);
    });
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [needsCheck, navigate, router]);

  return userId ? <ChatLayout userId={userId} /> : <SplashScreen />;
}

import { AUTH_CARD_APPEARANCE } from "@/components/auth/auth-card-appearance";
import { AuthSplitLayout } from "@/components/auth/AuthSplitLayout";
import { ErrorNotice } from "@/components/auth/PublicFrame";
import { DeviceWaitingNotice } from "@/components/auth/DeviceWaitingNotice";
import {
  loadSignInCard,
  preloadCard,
} from "@/components/auth/kova-card-loaders";
import { SignInCard } from "@/components/auth/kova-cards";
import { SplashScreen } from "@/components/SplashScreen";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { subscribeAuthState } from "@/lib/auth-state";
import { useAppSessionState } from "@/lib/app-session-recovery";
import {
  buildAuthRouteUrl,
  givenSearchParams,
  redirectOrigins,
  sanitizeRedirectUrl,
} from "@/lib/auth-route-urls";
import { useAuthExchangeStatus } from "@/lib/auth-exchange-status";
import { deviceCodeFromReturnPath } from "@/lib/device-code-format";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useSyncExternalStore } from "react";
type SignInSearch = {
  redirect_url?: string;
  kova_auth_code?: string;
  ralph_auth_code?: string;
  error?: string;
  kova_auth_error?: string;
  /** Set only when the URL says so: absent otherwise, never `false`. */
  auth_failed?: true;
};

export const Route = createFileRoute("/sign-in")({
  // Only what the URL holds: a key added here goes into the URL, and the
  // server redirects a bare /sign-in to that form.
  validateSearch: (search: Record<string, unknown>): SignInSearch => {
    const given = givenSearchParams<SignInSearch>(search, [
      "redirect_url",
      "kova_auth_code",
      "ralph_auth_code",
      "error",
      "kova_auth_error",
    ]);
    if (search.auth_failed === true || search.auth_failed === "true") {
      given.auth_failed = true;
    }
    return given;
  },
  // The card's chunk loads beside the page's own.
  loader: () => preloadCard(loadSignInCard),
  component: WebSignInPage,
  head: () => ({
    meta: [
      { title: "Sign In — Yap" },
      {
        name: "description",
        content: "Sign in to Yap to access your servers and channels.",
      },
    ],
  }),
});

function WebSignInPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const afterSignInUrl = sanitizeRedirectUrl(
    search.redirect_url,
    redirectOrigins(),
  );
  const signUpUrl = buildAuthRouteUrl("/sign-up", {
    redirect_url: search.redirect_url,
  });
  const oauthCallbackUrl = buildWebOauthCallbackUrl(afterSignInUrl);
  const exchange = useAuthExchangeStatus();
  const sessionState = useAppSessionState();
  const token = useSyncExternalStore(
    subscribeAuthState,
    getStoredKovaAuthSessionToken,
    () => null,
  );
  const failed =
    exchange === "failed" ||
    (exchange !== "succeeded" &&
      (search.auth_failed ||
        search.kova_auth_error ||
        search.error === "oauth"));
  const pending =
    exchange === "pending" ||
    (exchange === "idle" &&
      !!(search.kova_auth_code || search.ralph_auth_code));
  const redirect = !!token && !failed && !pending;

  useEffect(() => {
    if (!redirect || getStoredKovaAuthSessionToken() !== token) return;
    if (!isRouterPath(afterSignInUrl)) {
      window.location.replace(afterSignInUrl);
      return;
    }
    void navigate({ href: afterSignInUrl, replace: true }).catch(() => {
      if (getStoredKovaAuthSessionToken() === token)
        window.location.replace(afterSignInUrl);
    });
  }, [afterSignInUrl, navigate, redirect, token]);

  if (pending || redirect) return <SplashScreen />;
  const waitingDeviceCode = deviceCodeFromReturnPath(afterSignInUrl);

  return (
    <AuthSplitLayout
      subtitle={
        waitingDeviceCode !== null ? (
          <DeviceWaitingNotice code={waitingDeviceCode} />
        ) : undefined
      }
    >
      <ErrorNotice className="mb-4">
        {sessionState === "storage-unavailable"
          ? "Session storage is unavailable. Reload the page to try again."
          : failed
            ? "Sign-in failed. Start a new sign-in to continue."
            : null}
      </ErrorNotice>
      <SignInCard
        afterSignInUrl={oauthCallbackUrl}
        signUpUrl={signUpUrl}
        appearance={AUTH_CARD_APPEARANCE}
      />
    </AuthSplitLayout>
  );
}

function isRouterPath(value: string): value is `/${string}` {
  return value.startsWith("/") && !value.startsWith("//");
}

function buildWebOauthCallbackUrl(afterSignInUrl: string): string {
  const params = new URLSearchParams();
  params.set("redirect_url", afterSignInUrl);
  return `/sign-in?${params.toString()}`;
}

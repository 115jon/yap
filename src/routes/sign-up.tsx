import { AUTH_CARD_APPEARANCE } from "@/components/auth/auth-card-appearance";
import { AuthSplitLayout } from "@/components/auth/AuthSplitLayout";
import {
  loadSignUpCard,
  preloadCard,
} from "@/components/auth/kova-card-loaders";
import { SignUpCard } from "@/components/auth/kova-cards";
import {
  buildAuthRouteUrl,
  buildPostAuthSignInUrl,
  redirectOrigins,
  sanitizeRedirectUrl,
} from "@/lib/auth-route-urls";
import { createFileRoute } from "@tanstack/react-router";

type SignUpSearch = {
  redirect_url?: string;
};

export const Route = createFileRoute("/sign-up")({
  validateSearch: (search: Record<string, unknown>): SignUpSearch => {
    return {
      redirect_url: search.redirect_url as string | undefined,
    };
  },
  // The card's chunk loads beside the page's own.
  loader: () => preloadCard(loadSignUpCard),
  component: WebSignUpPage,
  head: () => ({
    meta: [
      { title: "Sign Up — Yap" },
      {
        name: "description",
        content:
          "Create a Yap account to access persistent chats, servers, and channels.",
      },
    ],
  }),
});

function WebSignUpPage() {
  const { redirect_url } = Route.useSearch();
  const afterSignUpTarget = sanitizeRedirectUrl(
    redirect_url,
    redirectOrigins(),
  );
  const afterSignUpUrl = buildPostAuthSignInUrl(afterSignUpTarget);
  const signInUrl = buildAuthRouteUrl("/sign-in", { redirect_url });

  return (
    <AuthSplitLayout>
      <SignUpCard
        afterSignUpUrl={afterSignUpUrl}
        signInUrl={signInUrl}
        appearance={AUTH_CARD_APPEARANCE}
      />
    </AuthSplitLayout>
  );
}

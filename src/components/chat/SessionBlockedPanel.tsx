import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import type { AppSessionState } from "@/lib/app-session-recovery";
import { signInFromHere } from "@/lib/sign-in-here";

/** What the chat shows while the session is refused, unknown or replaced. */
export default function SessionBlockedPanel({
  session,
  accountChanged,
  suspended,
  reloadable,
  check,
}: {
  session: AppSessionState;
  accountChanged: boolean;
  suspended: boolean;
  reloadable: boolean;
  check: () => Promise<void>;
}) {
  return (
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
              : suspended
                ? "Sign-in is unavailable"
                : "Checking your session…"
      }
      description={
        session === "signed-out"
          ? "Sign in again to pick up where you left off."
          : suspended
            ? "Yap can't confirm your session right now. Reload to try again later."
            : undefined
      }
      action={
        session === "signed-out" ? (
          <Button onClick={signInFromHere}>Sign in</Button>
        ) : (
          <Button
            // Remounted as Reload, so focus moves to it from the chat that
            // went away.
            key={reloadable ? "reload" : "retry"}
            autoFocus={reloadable}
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
  );
}

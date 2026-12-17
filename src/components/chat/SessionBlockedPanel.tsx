import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import type { AppSessionState } from "@/lib/app-session-recovery";
import { signInFromHere } from "@/lib/sign-in-here";

/** What the chat shows while the session is refused, unknown or replaced. */
export default function SessionBlockedPanel({
  session,
  accountChanged,
  accountUnnamed = false,
  suspended,
  reloadable,
  checkFailed = false,
  check,
}: {
  session: AppSessionState;
  accountChanged: boolean;
  /**
   * The view never learned whose account it showed, so it can't say another
   * account signed in: only that the session changed.
   */
  accountUnnamed?: boolean;
  suspended: boolean;
  reloadable: boolean;
  /** The server could not say whose account this is: offer a reload too. */
  checkFailed?: boolean;
  check: () => Promise<void>;
}) {
  const reloadButton = (
    <Button
      // Remounted as Reload, so focus moves to it from the chat that went
      // away when it is the only way on.
      key="reload"
      autoFocus={reloadable}
      variant={reloadable ? "secondary" : "default"}
      onClick={() => window.location.reload()}
    >
      Reload
    </Button>
  );
  return (
    <EmptyState
      motif={session === "signed-out" ? "empty" : "mark"}
      loading={session !== "signed-out" && !reloadable && !checkFailed}
      title={
        session === "storage-unavailable"
          ? "Session storage is unavailable"
          : session === "signed-out"
            ? "Signed out"
            : accountChanged
              ? accountUnnamed
                ? "Your session changed"
                : "Signed in as someone else"
              : suspended
                ? "Sign-in is unavailable"
                : checkFailed
                  ? "Yap couldn't check your session"
                  : "Checking your session…"
      }
      description={
        session === "signed-out"
          ? "Sign in again to pick up where you left off."
          : accountChanged && accountUnnamed
            ? "Reload to continue."
            : suspended
              ? "Yap can't confirm your session right now. Reload to try again later."
              : checkFailed
                ? "Try again, or reload the page."
                : undefined
      }
      action={
        session === "signed-out" ? (
          <Button onClick={signInFromHere}>Sign in</Button>
        ) : reloadable ? (
          reloadButton
        ) : (
          <>
            <Button
              // Remounted once the check fails, so focus moves to the way
              // on that keeps the page.
              key={checkFailed ? "retry-failed" : "retry"}
              autoFocus={checkFailed}
              variant="secondary"
              onClick={() => void check()}
            >
              Retry
            </Button>
            {checkFailed ? reloadButton : null}
          </>
        )
      }
    />
  );
}

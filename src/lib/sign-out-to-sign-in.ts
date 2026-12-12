import {
  clearDesktopAuthSession,
  getStoredKovaAuthSessionToken,
  markAuthLogoutIntent,
} from "@/lib/desktop-auth";
import { endKovaBrowserSession } from "@/lib/kova-sign-out";
import { reportSignOutToYap } from "@/lib/yap-sign-out";

/**
 * Sign out on this device and land on /sign-in: settings' Sign out, and the
 * last step of asking for account deletion.
 */
export function signOutToSignIn(
  signOut: (callbackURL?: string) => Promise<void>,
): void {
  // Read before it is cleared: Yap is told which session is ending.
  const token = getStoredKovaAuthSessionToken();
  markAuthLogoutIntent();
  clearDesktopAuthSession();
  // Yap first (best effort), then the auth-domain session, so the SDK can't
  // mint a new token from it mid sign-out and land /sign-in signed in again.
  void reportSignOutToYap(token)
    .then(() => endKovaBrowserSession())
    .then(() => signOut("/sign-in"))
    .finally(() => {
      if (typeof window !== "undefined") {
        window.location.replace("/sign-in");
      }
    });
}

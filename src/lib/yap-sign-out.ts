import { withAuthDeadline } from "@/lib/auth-deadline";
import { apiUrl } from "@/lib/platform";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";

/** Long enough for a slow edge, short enough not to hold the sign-out. */
const YAP_SIGN_OUT_TIMEOUT_MS = 2000;

/**
 * Tells Yap this device's session is signing out, so it stops answering for
 * it at once (its cached identity is dropped and the session id is refused)
 * instead of for up to a minute more. Call it before the token is cleared and
 * before Kova's own sign-out.
 *
 * Best effort: offline, refused, slow or no token all resolve quietly, and the
 * sign-out goes on either way.
 */
export async function reportSignOutToYap(
  token: string | null = getStoredKovaAuthSessionToken(),
  signal?: AbortSignal,
): Promise<void> {
  if (!token) return;
  const report = (bounded: AbortSignal) =>
    fetch(apiUrl("/api/auth/sign-out"), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: bounded,
    });
  try {
    // Bounded by the caller's signal, or by its own clock (not
    // `AbortSignal.timeout`, which older browsers lack: docs/auth.md I4).
    await (signal
      ? report(signal)
      : withAuthDeadline(YAP_SIGN_OUT_TIMEOUT_MS, report));
  } catch {
    // The sign-out must not depend on it.
  }
}

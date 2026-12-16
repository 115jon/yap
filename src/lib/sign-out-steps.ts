import { withAuthDeadline } from "@/lib/auth-deadline";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { endKovaBrowserSession, revokeKovaToken } from "@/lib/kova-sign-out";
import { reportSignOutToYap } from "@/lib/yap-sign-out";

export async function runSignOutSteps(
  token: string | null,
  owner: AbortSignal,
  current: () => boolean,
  sdkSignOut: () => Promise<void>,
): Promise<void> {
  await withAuthDeadline(
    2_000,
    (signal) => reportSignOutToYap(token, signal),
    owner,
  ).catch(() => {});
  if (!current()) return;
  await withAuthDeadline(
    4_000,
    (signal) => endKovaBrowserSession(signal),
    owner,
  ).catch(() => {});
  if (!current()) return;
  await withAuthDeadline(8_000, sdkSignOut, owner).catch(() => {});
}

/**
 * Ends a server session nobody accepted, unless the record holds it after
 * all. Best effort and bounded; nothing waits for it.
 */
export async function revokeStaleSession(token: string): Promise<void> {
  if (!token?.trim() || token === getStoredKovaAuthSessionToken()) return;
  await withAuthDeadline(4_000, (signal) =>
    revokeKovaToken(token, signal),
  ).catch(() => {});
}

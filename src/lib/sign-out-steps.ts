import { withAuthDeadline } from "@/lib/auth-deadline";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { endKovaBrowserSession, revokeKovaToken } from "@/lib/kova-sign-out";
import { reportSignOutToYap } from "@/lib/yap-sign-out";

/**
 * Each step's budget. Together they stay inside the sign-out deadline every
 * tab keeps (auth-state.ts), so this tab finishes its own sign-out first.
 */
export const SIGN_OUT_STEP_BUDGETS_MS = {
  yap: 2_000,
  browser: 3_000,
  sdk: 6_000,
} as const;

export async function runSignOutSteps(
  token: string | null,
  owner: AbortSignal,
  current: () => boolean,
  sdkSignOut: () => Promise<void>,
): Promise<void> {
  await withAuthDeadline(
    SIGN_OUT_STEP_BUDGETS_MS.yap,
    (signal) => reportSignOutToYap(token, signal),
    owner,
  ).catch(() => {});
  if (!current()) return;
  await withAuthDeadline(
    SIGN_OUT_STEP_BUDGETS_MS.browser,
    (signal) => endKovaBrowserSession(signal),
    owner,
  ).catch(() => {});
  if (!current()) return;
  await withAuthDeadline(SIGN_OUT_STEP_BUDGETS_MS.sdk, sdkSignOut, owner).catch(
    () => {},
  );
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

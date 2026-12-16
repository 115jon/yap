import { withAuthDeadline } from "@/lib/auth-deadline";
import { endKovaBrowserSession } from "@/lib/kova-sign-out";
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

import { leaveForSignIn } from "@/hooks/useBackButton";
import { loadChunk } from "@/lib/load-chunk";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { sayNotSignedOut } from "@/lib/sign-out-refused";
import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
  transition,
} from "@/lib/auth-state";

type SignOutOutcome = "finished" | "refused" | "superseded";

async function runDesktopSignOut(
  signOut: (callbackURL?: string | false) => Promise<void>,
): Promise<SignOutOutcome> {
  const bearer = getStoredKovaAuthSessionToken();
  const pending = await transition(readAuthState()?.rev ?? 0, {
    state: "signing-out",
    token: bearer ?? undefined,
  });
  // Another tab finished a sign-out first: this one is done too.
  if (!pending.ok)
    return pending.current?.state === "signed-out" ? "finished" : "refused";
  const owner = accountSignal();
  const current = () =>
    accountIsCurrent(owner) && readAuthState()?.nonce === pending.current.nonce;
  // A step module that won't load (offline, or a deploy removed it) can't
  // reach the network; the deadline would end the sign-out here anyway, so
  // end it now. One that hangs gives way to the deadline, which aborts the
  // owner's signal.
  const steps = await Promise.race([
    loadChunk(() => import("./sign-out-steps")).catch(() => undefined),
    new Promise<undefined>((resolve) => {
      if (owner.aborted) resolve(undefined);
      owner.addEventListener("abort", () => resolve(undefined), {
        once: true,
      });
    }),
  ]);
  if (steps && current())
    await steps.runSignOutSteps(bearer, owner, current, () => signOut(false));
  if (
    current() &&
    (
      await transition(pending.current.rev, {
        state: "signed-out",
        cause: "signed-out",
      })
    ).ok
  )
    return "finished";
  // The sign-out deadline, or another tab, may have finished it meanwhile,
  // or a sign-in replaced it.
  const record = readAuthState();
  if (record?.state === "signed-out") return "finished";
  return record && record.nonce !== pending.current.nonce
    ? "superseded"
    : "refused";
}

export async function finishDesktopSignOut(
  signOut: (callbackURL?: string | false) => Promise<void>,
): Promise<boolean> {
  return (await runDesktopSignOut(signOut)) === "finished";
}

export function signOutToSignIn(
  signOut: (callbackURL?: string | false) => Promise<void>,
): void {
  void runDesktopSignOut(signOut).then((outcome) => {
    // A sign-in that replaced this sign-out is not a failure to report.
    if (outcome === "refused") sayNotSignedOut();
    if (
      outcome === "finished" &&
      typeof window !== "undefined" &&
      readAuthState()?.state === "signed-out"
    ) {
      leaveForSignIn();
    }
  });
}

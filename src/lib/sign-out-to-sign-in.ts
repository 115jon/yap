import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { sayNotSignedOut } from "@/lib/sign-out-refused";
import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
  transition,
} from "@/lib/auth-state";

export async function finishDesktopSignOut(
  signOut: (callbackURL?: string | false) => Promise<void>,
): Promise<boolean> {
  const bearer = getStoredKovaAuthSessionToken();
  const pending = await transition(readAuthState()?.rev ?? 0, {
    state: "signing-out",
    token: bearer ?? undefined,
  });
  if (!pending.ok) return false;
  const owner = accountSignal();
  const current = () =>
    accountIsCurrent(owner) && readAuthState()?.nonce === pending.current.nonce;
  const { runSignOutSteps } = await import("./sign-out-steps");
  if (current())
    await runSignOutSteps(bearer, owner, current, () => signOut(false));
  if (
    current() &&
    (
      await transition(pending.current.rev, {
        state: "signed-out",
        cause: "signed-out",
      })
    ).ok
  )
    return true;
  // The sign-out deadline, or another tab, may have finished it meanwhile.
  return readAuthState()?.state === "signed-out";
}

export function signOutToSignIn(
  signOut: (callbackURL?: string | false) => Promise<void>,
): void {
  void finishDesktopSignOut(signOut).then((finished) => {
    if (!finished) {
      sayNotSignedOut();
      return;
    }
    if (
      typeof window !== "undefined" &&
      readAuthState()?.state === "signed-out"
    ) {
      window.location.replace("/sign-in");
    }
  });
}

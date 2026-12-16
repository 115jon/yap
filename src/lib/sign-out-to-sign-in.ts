import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
  transition,
} from "@/lib/auth-state";

export async function finishDesktopSignOut(
  signOut: (callbackURL?: string) => Promise<void>,
  target: string,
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
    await runSignOutSteps(bearer, owner, current, () => signOut(target));
  return (
    current() &&
    (
      await transition(pending.current.rev, {
        state: "signed-out",
        cause: "signed-out",
      })
    ).ok
  );
}

export function signOutToSignIn(
  signOut: (callbackURL?: string) => Promise<void>,
): void {
  void finishDesktopSignOut(signOut, "/sign-in").then((finished) => {
    if (
      finished &&
      typeof window !== "undefined" &&
      readAuthState()?.state === "signed-out"
    ) {
      window.location.replace("/sign-in");
    }
  });
}

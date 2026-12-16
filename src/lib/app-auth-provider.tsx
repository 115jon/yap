import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { KovaAuthProvider } from "@kova/react";
import { getKovaAuthConfig } from "@/lib/kova-auth-config";
import {
  beginKovaAttempt,
  noteKovaTokenChange,
  persistKovaToken,
} from "@/lib/auth-code-exchange";
import { readAuthState } from "@/lib/auth-state";
import {
  getDesktopAuthHandoffToken,
  initializeDesktopAuth,
  subscribeDesktopTokenChanges,
} from "@/lib/desktop-auth";

// The SDK keeps its bearer through a sign-out until it clears it itself:
// taking it away early would cut the SDK's own sign-out short.
function providerToken() {
  const current = readAuthState();
  return current?.state === "signing-out"
    ? (current.token ?? null)
    : getDesktopAuthHandoffToken();
}

export function AppAuthProvider({ children }: { children: ReactNode }) {
  const token = useSyncExternalStore(
    subscribeDesktopTokenChanges,
    providerToken,
    () => null,
  );
  useEffect(initializeDesktopAuth, []);

  return (
    <KovaAuthProvider
      {...getKovaAuthConfig()}
      afterSignInUrl="/chat"
      afterSignOutUrl="/sign-in"
      initialSessionToken={token}
      persist={persistKovaToken}
      attemptStart={beginKovaAttempt}
      onSessionTokenChange={noteKovaTokenChange}
    >
      {children}
    </KovaAuthProvider>
  );
}

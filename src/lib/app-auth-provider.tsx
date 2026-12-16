import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { KovaAuthProvider } from "@kova/react";
import { getKovaAuthConfig } from "@/lib/kova-auth-config";
import { beginKovaAttempt, persistKovaToken } from "@/lib/auth-code-exchange";
import {
  getDesktopAuthHandoffToken,
  initializeDesktopAuth,
  subscribeDesktopTokenChanges,
} from "@/lib/desktop-auth";

export function AppAuthProvider({ children }: { children: ReactNode }) {
  const token = useSyncExternalStore(
    subscribeDesktopTokenChanges,
    getDesktopAuthHandoffToken,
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
    >
      {children}
    </KovaAuthProvider>
  );
}

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { KovaAuthProvider } from "@kova/react";
import { getKovaAuthConfig } from "@/lib/kova-auth-config";
import type {
  beginKovaAttempt,
  persistKovaToken,
} from "@/lib/auth-code-exchange";
import { settleAuthCodeExchange } from "@/lib/auth-exchange-status";
import { readAuthState } from "@/lib/auth-state";
import { loadChunk } from "@/lib/load-chunk";
import { sayNotSignedOut } from "@/lib/sign-out-refused";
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

// The SDK's attempt handlers load after the first paint: every one of them is
// async, and none runs before a sign-in, a return or a sign-out starts.
const loadHandlers = () => loadChunk(() => import("@/lib/auth-code-exchange"));

// Handlers that can't load (offline, or a deploy removed them) refuse: no
// write is made, a return's exchange fails now rather than at its timeout,
// and a sign-out says it did not happen instead of looking stuck.
const attemptStart: typeof beginKovaAttempt = (kind, state) =>
  loadHandlers().then(
    (handlers) => handlers.beginKovaAttempt(kind, state),
    () => {
      if (kind === "exchange") settleAuthCodeExchange();
      if (kind === "signout") sayNotSignedOut();
      return false as const;
    },
  );

const persist: typeof persistKovaToken = (token, source) =>
  loadHandlers().then(
    (handlers) => handlers.persistKovaToken(token, source),
    () => {
      if (source.kind === "exchange") settleAuthCodeExchange();
      return false;
    },
  );

function onSessionTokenChange(token: string | null) {
  void loadHandlers().then(
    (handlers) => handlers.noteKovaTokenChange(token),
    () => {},
  );
}

export function AppAuthProvider({ children }: { children: ReactNode }) {
  const token = useSyncExternalStore(
    subscribeDesktopTokenChanges,
    providerToken,
    () => null,
  );
  useEffect(initializeDesktopAuth, []);
  useEffect(() => {
    void loadHandlers().catch(() => {});
  }, []);

  return (
    <KovaAuthProvider
      {...getKovaAuthConfig()}
      afterSignInUrl="/chat"
      afterSignOutUrl="/sign-in"
      initialSessionToken={token}
      persist={persist}
      attemptStart={attemptStart}
      onSessionTokenChange={onSessionTokenChange}
    >
      {children}
    </KovaAuthProvider>
  );
}

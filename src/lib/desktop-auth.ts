import { useSyncExternalStore } from "react";
import {
  AUTH_STORAGE_KEY,
  authStorageUnavailable,
  readAuthState,
  subscribeAuthState,
  transition,
} from "@/lib/auth-state";
import { clearLastJoinedVoiceChannels } from "@/lib/voice/voice-standby-targets";

export function getStoredKovaAuthSessionToken(): string | null {
  const current = readAuthState();
  return current?.state === "signed-in" ? (current.token ?? null) : null;
}

export const getDesktopAuthHandoffToken = getStoredKovaAuthSessionToken;

export function subscribeDesktopTokenChanges(
  listener: (token: string | null) => void,
) {
  return subscribeAuthState(() => listener(getStoredKovaAuthSessionToken()));
}

export async function waitForDesktopToken(
  timeoutMs = 1500,
): Promise<string | null> {
  const existing = getStoredKovaAuthSessionToken();
  if (existing || typeof window === "undefined" || hasRecentAuthLogoutIntent())
    return existing;
  return new Promise((resolve) => {
    const unsubscribe = subscribeDesktopTokenChanges((token) => {
      if (token || hasRecentAuthLogoutIntent()) finish(token);
    });
    const timer = setTimeout(
      () => finish(getStoredKovaAuthSessionToken()),
      timeoutMs,
    );
    function finish(token: string | null) {
      clearTimeout(timer);
      unsubscribe();
      resolve(token);
    }
  });
}

export async function acceptExplicitSignIn(
  token: string,
  userId: string,
): Promise<boolean> {
  const original = readAuthState();
  if (original?.state === "signing-out" && original.token === token)
    return false;
  return (
    await transition(original?.rev ?? 0, {
      state: "signed-in",
      token,
      userId,
    })
  ).ok;
}

export const setDesktopAuthSession = acceptExplicitSignIn;
export const setStoredKovaAuthSessionToken = acceptExplicitSignIn;

export function markAuthLogoutIntent() {
  return transition(readAuthState()?.rev ?? 0, {
    state: "signed-out",
    cause: "signed-out",
  });
}

export const markAuthLogoutIntentInThisTab = markAuthLogoutIntent;
export const clearDesktopAuthSession = markAuthLogoutIntent;
export const clearStoredKovaAuthSessionToken = markAuthLogoutIntent;
export const LOGOUT_BROADCAST_KEY = AUTH_STORAGE_KEY;

export function isSessionTokenStorageKey(key: string | null): boolean {
  return key === AUTH_STORAGE_KEY;
}

export function hasRecentAuthLogoutIntent(): boolean {
  const state = readAuthState()?.state;
  return (
    state === "signed-out" ||
    state === "signing-out" ||
    authStorageUnavailable()
  );
}

export const consumeAuthLogoutIntent = hasRecentAuthLogoutIntent;

export function useKovaAuthTokenSync(
  _getToken: () => Promise<string | null>,
  _isLoaded: boolean,
  _isSignedIn: boolean,
): { tokenReady: boolean } {
  return {
    tokenReady: !!useSyncExternalStore(
      subscribeAuthState,
      getStoredKovaAuthSessionToken,
      () => null,
    ),
  };
}

/**
 * Which voice channel an account last joined is that account's to keep: a
 * sign-out forgets them, whichever tab, build or server answer wrote it.
 */
function forgetOnSignOut() {
  let signedIn = readAuthState()?.state === "signed-in";
  return subscribeAuthState(() => {
    const wasSignedIn = signedIn;
    signedIn = readAuthState()?.state === "signed-in";
    if (wasSignedIn && !signedIn) clearLastJoinedVoiceChannels();
  });
}

/**
 * Builds from before the auth record kept a copy of the bearer in slots of
 * their own and announced sign-outs under their own key. Nothing reads them
 * any more: they go, so no bearer outlives its sign-out in storage.
 */
const RETIRED_KEY =
  /^(?:(?:kova-auth|ralph-auth):[^:]+:session-token|yap:logout-broadcast)$/;
function dropRetiredKeys() {
  try {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      if (key && RETIRED_KEY.test(key)) localStorage.removeItem(key);
    }
  } catch {}
}

export function initializeDesktopAuth() {
  if (authStorageUnavailable()) return;
  dropRetiredKeys();
  return forgetOnSignOut();
}

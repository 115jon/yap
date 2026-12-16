import { useSyncExternalStore } from "react";
import { KOVA_AUTH_PUBLISHABLE_KEY } from "@/lib/kova-auth-config";
import {
  AUTH_STORAGE_KEY,
  authStorageUnavailable,
  readAuthState,
  subscribeAuthState,
  transition,
} from "@/lib/auth-state";

/** Bearer slots from before the auth record. */
function legacyKeys(): string[] {
  const keys = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key && /^(?:kova-auth|ralph-auth):[^:]+:session-token$/.test(key))
      keys.push(key);
  }
  return keys;
}

function legacyToken(): string | null {
  if (typeof window === "undefined" || !KOVA_AUTH_PUBLISHABLE_KEY) return null;
  try {
    // This publishable key's slots first, then any other key's, in order.
    const keys = legacyKeys();
    for (const key of [
      `kova-auth:${KOVA_AUTH_PUBLISHABLE_KEY}:session-token`,
      `ralph-auth:${KOVA_AUTH_PUBLISHABLE_KEY}:session-token`,
      ...keys.sort(),
    ]) {
      const token = localStorage.getItem(key);
      if (token) return token;
    }
  } catch {
    return null;
  }
  return null;
}

export function getStoredKovaAuthSessionToken(): string | null {
  const current = readAuthState();
  if (current)
    return current.state === "signed-in" ? (current.token ?? null) : null;
  return authStorageUnavailable() ? null : legacyToken();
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
  userId?: string,
): Promise<boolean> {
  const original = readAuthState();
  if (original?.state === "signing-out" && original.token === token)
    return false;
  return (
    await transition(original?.rev ?? 0, { state: "signed-in", token, userId })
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

/** The key older builds write, and read, to announce a sign-out to other tabs. */
const LEGACY_LOGOUT_BROADCAST_KEY = "yap:logout-broadcast";

/**
 * Older builds read these slots. They adopt a new value as the session, and
 * they take a removal without a sign-out broadcast first as a dead token,
 * which sends them to mint a new session from the cookie. So while the record
 * is signed in, every slot holds its token. Once it leaves signed-in, the
 * broadcast goes out before the slots go. A rollback finds a slot that still
 * matches; users without one, and without a usable cookie, must sign in again.
 */
function reconcileLegacyTokens() {
  const record = readAuthState();
  const live = record?.state === "signed-in" ? record.token : undefined;
  try {
    const stale = legacyKeys().filter(
      (key) => localStorage.getItem(key) !== live,
    );
    if (!stale.length) return;
    if (!live)
      localStorage.setItem(LEGACY_LOGOUT_BROADCAST_KEY, String(Date.now()));
    for (const key of stale)
      if (live) localStorage.setItem(key, live);
      else localStorage.removeItem(key);
  } catch {}
}

export function initializeDesktopAuth() {
  if (authStorageUnavailable()) return;
  const stop = subscribeAuthState(reconcileLegacyTokens);
  const token = readAuthState() ? null : legacyToken();
  if (token)
    void transition(0, { state: "signed-in", token }).then(
      reconcileLegacyTokens,
    );
  else reconcileLegacyTokens();
  return () => {
    stop();
  };
}

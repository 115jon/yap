import { useSyncExternalStore } from "react";
import { KOVA_AUTH_PUBLISHABLE_KEY } from "@/lib/kova-auth-config";
import {
  AUTH_STORAGE_KEY,
  authStorageUnavailable,
  epochOf,
  readAuthState,
  subscribeAuthState,
  transition,
  type AuthState,
} from "@/lib/auth-state";
import { clearLastJoinedVoiceChannels } from "@/lib/voice/voice-standby-targets";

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
  userId: string,
): Promise<boolean> {
  const original = readAuthState();
  if (original?.state === "signing-out" && original.token === token)
    return false;
  return (
    await transition(
      original?.rev ?? 0,
      { state: "signed-in", token, userId },
      { signIn: true },
    )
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
 * Ends this build's broadcasts, so it can tell them from an older build's.
 * Older builds only need the value to be set and to change.
 */
const BROADCAST_TAG = ":auth-record";

/**
 * An older build's tab signed out of the session this record holds. It
 * clears its own slot only, so without this a tab of this build would stay
 * signed in, and a refusal before the cookie is ended would mint again.
 */
function followLegacySignOut(event: StorageEvent) {
  if (
    event.key !== LEGACY_LOGOUT_BROADCAST_KEY ||
    event.storageArea !== localStorage ||
    !event.newValue ||
    event.newValue.endsWith(BROADCAST_TAG)
  )
    return;
  const record = readAuthState();
  // Older builds write the time of their sign-out: one from before this
  // account signed in is not about it.
  const sent = Number(event.newValue);
  if (record?.at && Number.isFinite(sent) && sent < record.at) return;
  void followOlderBuildSignOut(record);
}

/**
 * Signs out after an older build's broadcast, then replaces it with this
 * build's own: answered, it is not followed again by a tab that starts later.
 */
async function followOlderBuildSignOut(record: AuthState | null) {
  if (!(await signOutAccount(record))) return;
  try {
    const stored = localStorage.getItem(LEGACY_LOGOUT_BROADCAST_KEY);
    if (stored && !stored.endsWith(BROADCAST_TAG))
      localStorage.setItem(
        LEGACY_LOGOUT_BROADCAST_KEY,
        `${Date.now()}${BROADCAST_TAG}`,
      );
  } catch {}
}

/**
 * Signs out the account `record` holds. A write that keeps the account (a
 * renewed expiry, a verified user) may land first: it tries again, a few
 * times, while the same account is still signed in.
 */
async function signOutAccount(record: AuthState | null): Promise<boolean> {
  if (record?.state !== "signed-in") return false;
  const epoch = epochOf(record);
  let current: AuthState | null = record;
  for (let tries = 0; tries < 3; tries++) {
    if (current?.state !== "signed-in" || epochOf(current) !== epoch)
      return false;
    const result = await transition(current.rev, {
      state: "signed-out",
      cause: "signed-out",
    });
    if (result.ok) return true;
    current = result.current;
  }
  return false;
}

/**
 * An older build's tab signed out after this record's sign-in while no tab of
 * this build was open to hear it: its broadcast is still stored.
 */
function signedOutByOlderBuild(record: AuthState | null): record is AuthState {
  if (record?.state !== "signed-in" || !record.at) return false;
  try {
    const stored = localStorage.getItem(LEGACY_LOGOUT_BROADCAST_KEY);
    if (!stored || stored.endsWith(BROADCAST_TAG)) return false;
    const sent = Number(stored);
    return Number.isFinite(sent) && sent >= record.at;
  } catch {
    return false;
  }
}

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
  // A record this tab can't trust (unreadable, or older than one it saw)
  // says nothing about the session: leave the older tabs as they are.
  if (authStorageUnavailable()) return;
  const live = record?.state === "signed-in" ? record.token : undefined;
  try {
    const stale = legacyKeys().filter(
      (key) => localStorage.getItem(key) !== live,
    );
    if (!stale.length) return;
    // A broadcast that can't be written leaves the slots in place: older tabs
    // then keep a token the record no longer holds, which is safer than
    // reading a silent removal as a dead token and minting.
    if (!live)
      localStorage.setItem(
        LEGACY_LOGOUT_BROADCAST_KEY,
        `${Date.now()}${BROADCAST_TAG}`,
      );
    for (const key of stale)
      if (live) localStorage.setItem(key, live);
      else localStorage.removeItem(key);
  } catch {}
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

export function initializeDesktopAuth() {
  if (authStorageUnavailable()) return;
  const stop = subscribeAuthState(reconcileLegacyTokens);
  const stopForgetting = forgetOnSignOut();
  window.addEventListener("storage", followLegacySignOut);
  const record = readAuthState();
  const token = record ? null : legacyToken();
  // The sign-out's write reconciles the slots as it lands.
  if (signedOutByOlderBuild(record)) void followOlderBuildSignOut(record);
  else if (token)
    void transition(
      0,
      { state: "signed-in", token },
      { legacyAdoption: true },
    ).then(reconcileLegacyTokens);
  else reconcileLegacyTokens();
  return () => {
    stop();
    stopForgetting();
    window.removeEventListener("storage", followLegacySignOut);
  };
}

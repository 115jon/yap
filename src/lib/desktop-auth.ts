import { useSyncExternalStore } from "react";
import { KOVA_AUTH_PUBLISHABLE_KEY } from "@/lib/kova-auth-config";
import {
  AUTH_STORAGE_KEY,
  authStorageUnavailable,
  noteLegacyBearer,
  readAuthState,
  subscribeAuthState,
  transition,
} from "@/lib/auth-state";
import { loadChunk } from "@/lib/load-chunk";
import { clearLastJoinedVoiceChannels } from "@/lib/voice/voice-standby-targets";

const LEGACY_SLOT = /^(?:kova-auth|ralph-auth):[^:]+:session-token$/;

/** Bearer slots from before the auth record. */
export function legacyKeys(): string[] {
  const keys = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key && LEGACY_SLOT.test(key)) keys.push(key);
  }
  return keys;
}

export function legacyToken(): string | null {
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
  if (authStorageUnavailable()) return null;
  const token = legacyToken();
  noteLegacyBearer(token);
  return token;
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

/** The key older builds write, and read, to announce a sign-out to other tabs. */
export const LEGACY_LOGOUT_BROADCAST_KEY = "yap:logout-broadcast";
/**
 * Ends this build's broadcasts, so it can tell them from an older build's.
 * Older builds only need the value to be set and to change.
 */
export const BROADCAST_TAG = ":auth-record";

/** An older build's slot, or a sign-out of one that no tab of this build answered. */
function holdsOlderBuildState(): boolean {
  try {
    const broadcast = localStorage.getItem(LEGACY_LOGOUT_BROADCAST_KEY);
    return (
      legacyKeys().length > 0 ||
      (!!broadcast && !broadcast.endsWith(BROADCAST_TAG))
    );
  } catch {
    return false;
  }
}

type Compat = typeof import("@/lib/legacy-auth-compat");
let compat: Promise<Compat> | undefined;
function loadCompat() {
  compat ??= loadChunk(() => import("@/lib/legacy-auth-compat")).then(
    (legacy) => {
      stopRetrying?.();
      return legacy;
    },
    (error: unknown) => {
      compat = undefined;
      retryCompatLater();
      throw error;
    },
  );
  return compat;
}

let stopRetrying: (() => void) | undefined;
/**
 * A compat module that failed to load tries again on the record's next
 * change (this tab signing out, say, which older tabs must hear) and when
 * the network comes back, while older-build state or a start waits for it.
 * The recovery script (lib/boot-watchdog) reloads the page on the failure
 * too, but not during a call or while offline; this covers the tab that stays.
 *
 * A second `import()` fetches a module again when its own load failed (a 404
 * or a network error): checked in Chromium, Firefox and WebKit. WebKit keeps
 * a module whose static import failed failed, but this module's only static
 * import is the boot chunk that holds this file, already loaded.
 */
function retryCompatLater() {
  if (stopRetrying || typeof window === "undefined") return;
  const retry = () => {
    if (!waiting.size && !holdsOlderBuildState()) return;
    stopRetrying?.();
    if (waiting.size) startWaiting();
    else void loadCompat().catch(() => {});
  };
  const stopHearing = subscribeAuthState(retry);
  window.addEventListener("online", retry);
  stopRetrying = () => {
    stopRetrying = undefined;
    stopHearing();
    window.removeEventListener("online", retry);
  };
}

/** Starts waiting for the compat module, each with the sign-outs heard meanwhile. */
const waiting = new Set<(legacy: Compat, heard: StorageEvent[]) => void>();
/**
 * The latest older-build sign-out heard before the compat module started:
 * one answers every one before it, so no more are kept.
 */
const heard: StorageEvent[] = [];
let running = 0;

function startWaiting() {
  void loadCompat().then(
    (legacy) => {
      const events = heard.splice(0);
      for (const start of [...waiting]) start(legacy, events);
    },
    () => {},
  );
}

/**
 * An older build's tab can open after this one started without the compat
 * module, or after the module failed to load. Its sign-out or slot write
 * loads the module, and a sign-out heard meanwhile is answered as it starts.
 * Once started, the module listens itself.
 */
function hearOlderBuild(event: StorageEvent) {
  if (!event.key || event.storageArea !== localStorage) return;
  const signOut =
    event.key === LEGACY_LOGOUT_BROADCAST_KEY &&
    !!event.newValue &&
    !event.newValue.endsWith(BROADCAST_TAG);
  if (!signOut && !LEGACY_SLOT.test(event.key)) return;
  if (running && !waiting.size) return;
  if (signOut) heard.splice(0, heard.length, event);
  if (waiting.size) startWaiting();
  else void loadCompat().catch(() => {});
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", hearOlderBuild);
  // Older-build state to answer: the code that answers it starts loading
  // with the app, not after its first paint.
  if (!authStorageUnavailable() && holdsOlderBuildState())
    void loadCompat().catch(() => {});
}

export function initializeDesktopAuth() {
  if (authStorageUnavailable()) return;
  const stopForgetting = forgetOnSignOut();
  let stopCompat: (() => void) | undefined;
  const start = (legacy: Compat, events: StorageEvent[]) => {
    waiting.delete(start);
    running++;
    stopCompat = legacy.startLegacyCompat(events);
  };
  waiting.add(start);
  // A compat module that can't load leaves older builds' tabs as they are
  // until it loads: on the record's next change, the network's return, or an
  // older tab's next write.
  startWaiting();
  return () => {
    waiting.delete(start);
    stopForgetting();
    if (!stopCompat) return;
    running--;
    stopCompat();
  };
}

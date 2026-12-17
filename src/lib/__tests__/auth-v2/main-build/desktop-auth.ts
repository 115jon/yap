// Copied verbatim from origin/main 1b3866e61 src/lib/desktop-auth.ts; only its imports of
// sibling auth modules point here. Tests run it as an older build's tab.

import { useCallback, useEffect, useRef, useState } from "react";
import { KOVA_AUTH_PUBLISHABLE_KEY } from "@/lib/kova-auth-config";
import { clog } from "@/lib/console-logger";
import { clearLastJoinedVoiceChannels } from "@/lib/voice/voice-standby-targets";

const TOKEN_EVENT = "yap:session-token-change";
const LOGOUT_INTENT_KEY = "yap:logout-intent";
export const DEBUG_DESKTOP_AUTH = false;

const log = clog("DesktopAuth");

function kovaSessionStorageKey(): string | null {
  return KOVA_AUTH_PUBLISHABLE_KEY
    ? `kova-auth:${KOVA_AUTH_PUBLISHABLE_KEY}:session-token`
    : null;
}

function legacyRalphSessionStorageKey(): string | null {
  return KOVA_AUTH_PUBLISHABLE_KEY
    ? `ralph-auth:${KOVA_AUTH_PUBLISHABLE_KEY}:session-token`
    : null;
}

/** `kova-auth:<pk>:session-token` or `ralph-auth:<pk>:session-token`, any pk. */
const SESSION_TOKEN_STORAGE_KEY =
  /^(?:kova-auth|ralph-auth):[^:]+:session-token$/;

/**
 * Session-token keys left under a different publishable key (the pk moved
 * from pk_dev_* to pk_live_* in 3.1.0) or under the pre-Kova `ralph-auth:`
 * prefix. Kova scopes sessions by app, not by key, so these stay valid.
 * The current pk's legacy `ralph-auth:` key comes first.
 */
function otherSessionStorageKeys(currentKey: string): string[] {
  const legacyKey = legacyRalphSessionStorageKey();
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || key === currentKey || key === legacyKey) continue;
    if (SESSION_TOKEN_STORAGE_KEY.test(key)) keys.push(key);
  }
  keys.sort();
  return legacyKey && localStorage.getItem(legacyKey) !== null
    ? [legacyKey, ...keys]
    : keys;
}

function removeOtherSessionTokens(currentKey: string) {
  for (const key of otherSessionStorageKeys(currentKey)) {
    localStorage.removeItem(key);
  }
}

export function getStoredKovaAuthSessionToken(): string | null {
  if (typeof localStorage === "undefined" || !KOVA_AUTH_PUBLISHABLE_KEY) {
    return null;
  }

  const currentKey = kovaSessionStorageKey();
  if (!currentKey) return null;
  const currentToken = localStorage.getItem(currentKey);
  if (currentToken) return currentToken;

  // Nothing under this pk: adopt a session another key left behind and move
  // it under the current key, so the SDK (which only reads its own pk's key)
  // and every later read find it.
  for (const key of otherSessionStorageKeys(currentKey)) {
    const token = localStorage.getItem(key);
    if (!token) continue;
    if (DEBUG_DESKTOP_AUTH) {
      log.info("Adopting session token from another storage key", { key });
    }
    localStorage.setItem(currentKey, token);
    removeOtherSessionTokens(currentKey);
    notifyDesktopTokenChanged(token);
    return token;
  }
  return null;
}

export function setStoredKovaAuthSessionToken(token: string) {
  if (typeof localStorage === "undefined" || !KOVA_AUTH_PUBLISHABLE_KEY) {
    return;
  }
  const currentKey = kovaSessionStorageKey();
  if (!currentKey) return;

  // Announce even when the slot already holds this token: the Kova SDK
  // writes its pk-scoped key itself before reporting the token, and that
  // write emits nothing, so this event is what tells listeners it landed.
  if (localStorage.getItem(currentKey) !== token) {
    localStorage.setItem(currentKey, token);
    removeOtherSessionTokens(currentKey);
  }
  notifyDesktopTokenChanged(token);
}

export function setDesktopAuthSession(token: string) {
  setStoredKovaAuthSessionToken(token);
}

export function clearStoredKovaAuthSessionToken() {
  if (typeof localStorage === "undefined" || !KOVA_AUTH_PUBLISHABLE_KEY) {
    return;
  }
  const currentKey = kovaSessionStorageKey();
  if (!currentKey) return;
  localStorage.removeItem(currentKey);
  // Every pk's key, or signing out would let the next read adopt one again.
  removeOtherSessionTokens(currentKey);
  notifyDesktopTokenChanged(null);
}

export function getDesktopAuthHandoffToken(): string | null {
  return getStoredKovaAuthSessionToken();
}

export async function waitForDesktopToken(
  timeoutMs = 1500,
): Promise<string | null> {
  const existing = getDesktopAuthHandoffToken();
  if (existing || typeof window === "undefined") return existing;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const token = getDesktopAuthHandoffToken();
    if (token) return token;
  }

  return getDesktopAuthHandoffToken();
}

export function subscribeDesktopTokenChanges(
  listener: (token: string | null) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;

  const handler = (event: Event) => {
    listener(
      (event as CustomEvent<string | null>).detail ??
        getDesktopAuthHandoffToken(),
    );
  };
  window.addEventListener(TOKEN_EVENT, handler);
  return () => window.removeEventListener(TOKEN_EVENT, handler);
}

function notifyDesktopTokenChanged(token: string | null) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(TOKEN_EVENT, { detail: token }));
}

export function clearDesktopAuthSession() {
  clearStoredKovaAuthSessionToken();
  // Which voice channel an account last joined is that account's to keep.
  clearLastJoinedVoiceChannels();
}

/**
 * Record a session token the SDK produced: only fill an empty slot (the SDK
 * writes its pk-scoped key itself before reporting the token).
 *
 * Always announces the token, filled slot or not: the SDK's own pk-scoped
 * write emits no event, and this call (from `onSessionTokenChange` or the
 * token sync) is how listeners such as the chat page's auth gate learn of it.
 */
function rememberKovaSessionToken(token: string) {
  // A token Ralph or Kova refused stays out: the SDK keeps its own copy in
  // memory and hands it back on every sync tick, which would otherwise put
  // a dead token back in storage (or announce it over a freshly minted one).
  if (isSessionTokenRejected(token)) return;
  if (!getDesktopAuthHandoffToken()) setDesktopAuthSession(token);
  else notifyDesktopTokenChanged(token);
}

/** KovaAuthProvider's onSessionTokenChange, minus the React state. */
export function handleKovaSessionTokenChange(
  token: string | null,
  state: { seenSessionToken: boolean },
) {
  if (token) {
    state.seenSessionToken = true;
    rememberKovaSessionToken(token);
    return;
  }
  // The SDK only reports null from signOut(); a key change never does.
  if (state.seenSessionToken) {
    state.seenSessionToken = false;
    markAuthLogoutIntent();
    clearDesktopAuthSession();
  }
}

export function markAuthLogoutIntent() {
  if (typeof window === "undefined") return;
  markAuthLogoutIntentInThisTab();
  // Tell the other tabs: they share the token and sign out with this one.
  try {
    window.localStorage.setItem(LOGOUT_BROADCAST_KEY, String(Date.now()));
  } catch {
    // Storage full or blocked: the other tabs find out on their next refusal.
  }
}

/** Like markAuthLogoutIntent, without telling the other tabs. */
export function markAuthLogoutIntentInThisTab() {
  if (typeof window === "undefined") return;
  invalidateSessionProofs();
  window.sessionStorage.setItem(LOGOUT_INTENT_KEY, String(Date.now()));
}

/**
 * localStorage key another tab writes when it signs out. Its storage event
 * reaches every other tab of this origin, before the token is cleared.
 */
export const LOGOUT_BROADCAST_KEY = "yap:logout-broadcast";

/** The storage key this build keeps its session token under. */
export function isSessionTokenStorageKey(key: string | null): boolean {
  return key !== null && key === kovaSessionStorageKey();
}

/** How long a sign-out keeps session recovery from minting a new token. */
const LOGOUT_INTENT_MS = 60_000;

/** A sign-out started in this tab within the last minute (not consumed). */
export function hasRecentAuthLogoutIntent(): boolean {
  if (typeof window === "undefined") return false;
  const value = Number(window.sessionStorage.getItem(LOGOUT_INTENT_KEY));
  return Number.isFinite(value) && value > 0
    ? Date.now() - value < LOGOUT_INTENT_MS
    : false;
}

export function consumeAuthLogoutIntent(): boolean {
  if (typeof window === "undefined") return false;
  const value = window.sessionStorage.getItem(LOGOUT_INTENT_KEY);
  if (!value) return false;
  window.sessionStorage.removeItem(LOGOUT_INTENT_KEY);
  return true;
}

// ── Rejected tokens ─────────────────────────────────────────────────────────
// Tokens a Ralph API call (401) or Kova's get-session (null) refused in this
// page's lifetime. Kova never hands a revoked token back out, so a refused
// token is dead for good; see app-session-recovery.

const rejectedSessionTokens = new Set<string>();
const tokenRejectionVersions = new Map<string, number>();
let sessionProofVersion = 0;

export function invalidateSessionProofs(): void {
  sessionProofVersion++;
}

export function readSessionProofVersion(token: string): string {
  const logout =
    typeof localStorage === "undefined"
      ? null
      : localStorage.getItem(LOGOUT_BROADCAST_KEY);
  return `${sessionProofVersion}:${tokenRejectionVersions.get(token) ?? 0}:${logout ?? ""}`;
}

export function markSessionTokenRejected(token: string): void {
  rejectedSessionTokens.add(token);
  tokenRejectionVersions.set(
    token,
    (tokenRejectionVersions.get(token) ?? 0) + 1,
  );
}

export function isSessionTokenRejected(token: string): boolean {
  return rejectedSessionTokens.has(token);
}

/** Kova vouched for the token again (it minted the same one back). */
export function clearSessionTokenRejected(token: string): void {
  rejectedSessionTokens.delete(token);
}

export function resetRejectedSessionTokensForTests(): void {
  rejectedSessionTokens.clear();
  tokenRejectionVersions.clear();
}

export function useKovaAuthTokenSync(
  getToken: () => Promise<string | null>,
  isLoaded: boolean,
  isSignedIn: boolean,
): { tokenReady: boolean } {
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [tokenReady, setTokenReady] = useState(
    () => !!getDesktopAuthHandoffToken(),
  );

  const sync = useCallback(async () => {
    try {
      const token = await getToken();
      if (DEBUG_DESKTOP_AUTH) {
        log.info("Token sync tick", {
          isLoaded,
          isSignedIn,
          hasToken: !!token,
        });
      }
      if (token) {
        rememberKovaSessionToken(token);
        setTokenReady(true);
      } else {
        setTokenReady(!!getDesktopAuthHandoffToken());
      }
    } catch (error) {
      log.warn("Token sync failed", error);
      setTokenReady(!!getDesktopAuthHandoffToken());
    }
  }, [getToken, isLoaded, isSignedIn]);

  useEffect(() => {
    const timeout = setTimeout(() => void sync(), 0);
    intervalRef.current = setInterval(() => void sync(), 50_000);

    return () => {
      clearTimeout(timeout);
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [sync]);

  return { tokenReady };
}

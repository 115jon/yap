// Copied verbatim from origin/main 1b3866e61 src/lib/app-session-recovery.ts; only its imports of
// sibling auth modules point here. Tests run it as an older build's tab.

// ── App session recovery ────────────────────────────────────────────────────
// Ralph's bearer is a Kova app-scoped session token, minted from the auth
// domain's cookie session (POST /api/pub/apps/:pk/session-token). The Kova SDK
// makes that call only when it holds no token at all. When the stored token
// is revoked server-side while the cookie session lives on, nothing asks
// again: Kova's get-session answers 200 null for the dead bearer, every Ralph
// call answers 401, and the app sits there until a reload.
//
// This module asks again. A refused token (a Ralph 401, or the SDK finding
// no session behind its bearer) triggers one mint, shared by every caller
// that was refused at the same time and spaced out by a cooldown. The new
// token is stored and announced like any other (the root layout hands it to
// the SDK, which refetches the session), so the user id, the API and the
// realtime sockets all come back on their own.
//
// If Kova has no cookie session either, the session really is gone: the dead
// token is cleared and the state turns "signed-out", which the connection UI
// shows as a sign-in prompt instead of an endless "Reconnecting". The page
// coming back (wake) checks again, so signing in in another tab heals this
// one too. The same "signed-out" carries a cause for the UI to word: only
// when Kova (401 `app_session_revoked`) or the server (a close that names
// another device) confirms another device did it is it "elsewhere"; a plain
// server sign-out or one from another tab is "signed-out" (origin unknown or
// this browser); no Kova session at all is "expired". Desktop uses
// the same path; its webview usually has no cookie
// session, so a refused desktop token ends at the device-code sign-in.

import { useSyncExternalStore } from "react";
import {
  isAuthCodeExchangePending,
  whenAuthCodeExchangeSettles,
} from "./auth-code-exchange";
import { clog } from "@/lib/console-logger";
import {
  clearDesktopAuthSession,
  clearSessionTokenRejected,
  getDesktopAuthHandoffToken,
  hasRecentAuthLogoutIntent,
  invalidateSessionProofs,
  isSessionTokenRejected,
  isSessionTokenStorageKey,
  LOGOUT_BROADCAST_KEY,
  markAuthLogoutIntentInThisTab,
  markSessionTokenRejected,
  readSessionProofVersion,
  resetRejectedSessionTokensForTests,
  setDesktopAuthSession,
  subscribeDesktopTokenChanges,
} from "./desktop-auth";
import {
  getKovaAuthUrl,
  KOVA_AUTH_PUBLISHABLE_KEY,
} from "@/lib/kova-auth-config";

const log = clog("SessionRecovery");

/**
 * - `active`: no known problem.
 * - `unverified`: a token was refused and Kova could not be asked (offline,
 *   5xx). The next wake asks again.
 * - `signed-out`: Kova has no session to mint from. Needs a sign-in.
 */
export type AppSessionState = "active" | "unverified" | "signed-out";

/**
 * Why the state is "signed-out" (null otherwise):
 * - `elsewhere`: confirmed, another device signed this one out.
 * - `signed-out`: signed out, origin not known to be another device (this
 *   device, another tab of this browser, or Kova's webhook).
 * - `expired`: Kova has no session behind this browser.
 */
export type SignedOutCause = "elsewhere" | "signed-out" | "expired";

/** At most one mint per this window, however many calls are refused. */
export const SESSION_RECOVERY_COOLDOWN_MS = 15_000;

let state: AppSessionState = "active";
/**
 * The server closed this session's socket as signed out. No mint until a new
 * token arrives (a sign-in): the auth-domain session may still be alive, and
 * minting from it would sign a signed-out device back in.
 */
let endedByServer = false;
/** Why the state is "signed-out"; null in any other state. */
let signedOutCause: SignedOutCause | null = null;
const listeners = new Set<() => void>();
let inFlight: Promise<string | null> | null = null;
let lastAttemptAt = Number.NEGATIVE_INFINITY;
let stopWatchingTokens: (() => void) | null = null;

/**
 * How much each cause says: a confirmed sign-out from another device, then a
 * sign-out (this browser, another tab, the server), then no session at all.
 * Once signed out, a later, vaguer verdict (the mint that a sign-out's own
 * token removal set off, answered 401) never rewords what was confirmed.
 */
const CAUSE_RANK: Record<SignedOutCause, number> = {
  expired: 0,
  "signed-out": 1,
  elsewhere: 2,
};

function setState(
  next: AppSessionState,
  cause: SignedOutCause = "expired",
): void {
  const keptCause =
    state === "signed-out" &&
    signedOutCause !== null &&
    CAUSE_RANK[signedOutCause] > CAUSE_RANK[cause]
      ? signedOutCause
      : cause;
  const nextCause = next === "signed-out" ? keptCause : null;
  if (state === next && signedOutCause === nextCause) return;
  state = next;
  signedOutCause = nextCause;
  if (next === "active") {
    endedByServer = false;
    stopWatchingTokens?.();
    stopWatchingTokens = null;
  } else {
    invalidateSessionProofs();
    // Any usable token (a sign-in in this tab, another tab's mint landing on
    // a wake) ends the problem state.
    stopWatchingTokens ??= subscribeDesktopTokenChanges((token) => {
      if (token && !isSessionTokenRejected(token)) setState("active");
    });
  }
  for (const listener of [...listeners]) listener();
}

export function getAppSessionState(): AppSessionState {
  return state;
}

export interface ActiveSessionProof {
  readonly token: string;
  readonly version: string;
}

export function captureActiveSessionProof(
  token: string,
): ActiveSessionProof | undefined {
  if (
    state === "active" &&
    !hasRecentAuthLogoutIntent() &&
    !isSessionTokenRejected(token) &&
    token === getDesktopAuthHandoffToken()
  ) {
    return { token, version: readSessionProofVersion(token) };
  }
}

export function isActiveSessionProof(proof: ActiveSessionProof): boolean {
  return (
    state === "active" &&
    !isSessionTokenRejected(proof.token) &&
    proof.token === getDesktopAuthHandoffToken() &&
    proof.version === readSessionProofVersion(proof.token)
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const subscribeAppSessionState = subscribe;

export function useAppSessionState(): AppSessionState {
  return useSyncExternalStore(subscribe, getAppSessionState, () => "active");
}

/** Why this session is signed out; null while it is not. */
export function getSignedOutCause(): SignedOutCause | null {
  return signedOutCause;
}

export function useSignedOutCause(): SignedOutCause | null {
  return useSyncExternalStore(subscribe, getSignedOutCause, () => null);
}

/** True while signed out because another device signed this one out. */
export function getSignedOutElsewhere(): boolean {
  return signedOutCause === "elsewhere";
}

export function useSignedOutElsewhere(): boolean {
  return useSyncExternalStore(subscribe, getSignedOutElsewhere, () => false);
}

// ── Other tabs ──────────────────────────────────────────────────────────────
// Tabs share the stored token, but nothing told one tab what another did with
// it: a sign-out in one tab left the others connected until they woke up or
// were refused. Storage events fire only in the other tabs, never in the one
// that wrote.

const OTHER_TAB_LISTENER = "__yapOtherTabSessionListener";

/** A localStorage change made by another tab of this origin. */
export function handleOtherTabStorageChange(event: {
  key: string | null;
  oldValue: string | null;
  newValue: string | null;
}): void {
  if (event.key === LOGOUT_BROADCAST_KEY) {
    if (!event.newValue) return;
    // Another tab is signing out. Do not mint from the auth-domain session
    // while it is still being ended: this tab would sign straight back in.
    log.info("Signed out in another tab");
    markAuthLogoutIntentInThisTab();
    if (event.oldValue !== event.newValue) setState("signed-out", "signed-out");
    return;
  }
  // localStorage.clear() reports a null key: the token went with it.
  if (event.key !== null && !isSessionTokenStorageKey(event.key)) return;
  if (event.newValue) {
    // Another tab signed in or minted a new token: use it here too.
    if (!isSessionTokenRejected(event.newValue)) {
      setDesktopAuthSession(event.newValue);
    }
    return;
  }
  // The token was removed without a sign-out: the other tab found it dead.
  // Check whether there is still a session behind this tab.
  if (event.oldValue) markSessionTokenRejected(event.oldValue);
  lastAttemptAt = Number.NEGATIVE_INFINITY;
  void recoverAppSession(null);
}

if (typeof window !== "undefined") {
  // One listener per window: a module loaded again (hot reload, tests)
  // replaces the previous one instead of adding to it.
  const slot = window as unknown as Record<
    typeof OTHER_TAB_LISTENER,
    ((event: StorageEvent) => void) | undefined
  >;
  const previous = slot[OTHER_TAB_LISTENER];
  if (previous) window.removeEventListener("storage", previous);
  slot[OTHER_TAB_LISTENER] = handleOtherTabStorageChange;
  window.addEventListener("storage", handleOtherTabStorageChange);
}

/**
 * A token was refused (`rejectedToken`), or the caller wants the session
 * checked (`null`). Resolves to a token worth retrying with, or null.
 *
 * - A usable token already stored (another caller recovered first) is
 *   returned without asking Kova.
 * - While a sign-in code is being exchanged, waits for its token instead.
 * - Concurrent callers share one mint.
 * - Within the cooldown of the last mint, resolves null without asking: a
 *   token minted moments ago that is refused again would only loop.
 */
export function recoverAppSession(
  rejectedToken: string | null,
): Promise<string | null> {
  if (rejectedToken) markSessionTokenRejected(rejectedToken);
  const current = getDesktopAuthHandoffToken();
  if (current && !isSessionTokenRejected(current)) {
    return Promise.resolve(current);
  }
  if (endedByServer) return Promise.resolve(null);
  if (inFlight) return inFlight;
  // A sign-in code is still being exchanged for a token: nothing is refused
  // yet. Wait for it; its token is the answer.
  if (isAuthCodeExchangePending()) {
    const waiting = whenAuthCodeExchangeSettles()
      .then(() => {
        if (inFlight === waiting) inFlight = null;
        return recoverAppSession(null);
      })
      .finally(() => {
        if (inFlight === waiting) inFlight = null;
      });
    inFlight = waiting;
    return waiting;
  }
  // Signing out: a mint now could land the user straight back in.
  if (hasRecentAuthLogoutIntent()) return Promise.resolve(null);
  if (Date.now() - lastAttemptAt < SESSION_RECOVERY_COOLDOWN_MS) {
    return Promise.resolve(null);
  }
  lastAttemptAt = Date.now();
  const attempt = mintAppSessionToken().finally(() => {
    if (inFlight === attempt) inFlight = null;
  });
  inFlight = attempt;
  return attempt;
}

/**
 * The server closed this session's socket because the session was signed
 * out (this device's sign-out reaching another tab, Settings > Devices
 * elsewhere, or Kova). Final: the token is dropped and nothing is minted
 * until a sign-in stores a new one. `elsewhere` is true only when the close
 * said another device did it.
 */
export function noteSessionSignedOut(elsewhere = false): void {
  const token = getDesktopAuthHandoffToken();
  if (token) markSessionTokenRejected(token);
  endedByServer = true;
  clearDesktopAuthSession();
  log.warn("The server ended this session: signed out");
  setState("signed-out", elsewhere ? "elsewhere" : "signed-out");
}

/** The page came back: check again if the session was in trouble. */
export function recheckAppSession(): void {
  if (state === "active") return;
  void recoverAppSession(null);
}

async function mintAppSessionToken(): Promise<string | null> {
  const pk = KOVA_AUTH_PUBLISHABLE_KEY;
  if (!pk) {
    setState("unverified");
    return null;
  }

  log.warn("Session token refused; minting a new one from the Kova session");
  let response: Response;
  try {
    // The SDK's own mint (KovaAuthProvider), from the auth-domain cookie.
    response = await fetch(
      `${getKovaAuthUrl()}/api/pub/apps/${encodeURIComponent(pk)}/session-token`,
      {
        method: "POST",
        credentials: "include",
        headers: { "X-Publishable-Key": pk },
      },
    );
  } catch (error) {
    log.warn("Could not reach Kova to mint a session token", error);
    setState("unverified");
    return null;
  }

  if (response.status === 401) {
    // No cookie session is no verdict while a usable token is stored: one
    // can land while the mint is out (a sign-in code exchange), and Kova's
    // cookie is cross-site on hosts other than its own.
    const current = getDesktopAuthHandoffToken();
    if (current && !isSessionTokenRejected(current)) {
      setState("active");
      return current;
    }
    // Kova's terminal answer for a browser another device signed out.
    const body: unknown = await response.json().catch(() => null);
    const elsewhere =
      body !== null &&
      typeof body === "object" &&
      "error" in body &&
      body.error === "app_session_revoked";
    log.warn(
      elsewhere
        ? "Signed out from another device"
        : "Kova has no session to mint from: signed out",
    );
    clearDesktopAuthSession();
    // A sign-out started in this browser (this tab or another) ended the
    // Kova session while the mint was out: that, not an expiry, is why.
    setState(
      "signed-out",
      elsewhere
        ? "elsewhere"
        : hasRecentAuthLogoutIntent()
          ? "signed-out"
          : "expired",
    );
    return null;
  }
  if (!response.ok) {
    log.warn("Kova could not mint a session token", {
      status: response.status,
    });
    setState("unverified");
    return null;
  }

  const data: unknown = await response.json().catch(() => null);
  const token =
    data !== null &&
    typeof data === "object" &&
    "sessionToken" in data &&
    typeof data.sessionToken === "string" &&
    data.sessionToken
      ? data.sessionToken
      : null;
  if (!token) {
    setState("unverified");
    return null;
  }
  if (isSessionTokenRejected(token)) {
    // Kova still vouches for the token that was refused, so there is no
    // newer one to try. Keep it; retrying the same token would only loop.
    clearSessionTokenRejected(token);
    setState("active");
    return null;
  }

  setDesktopAuthSession(token);
  log.info("Minted a new session token");
  setState("active");
  return token;
}

export function resetAppSessionRecoveryForTests(): void {
  state = "active";
  endedByServer = false;
  signedOutCause = null;
  inFlight = null;
  lastAttemptAt = Number.NEGATIVE_INFINITY;
  stopWatchingTokens?.();
  stopWatchingTokens = null;
  listeners.clear();
  resetRejectedSessionTokensForTests();
}

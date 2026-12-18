import {
  getAuthExchangeStatus,
  isAuthCodeExchangePending,
  whenAuthCodeExchangeSettles,
} from "@/lib/auth-exchange-status";
import { useSyncExternalStore } from "react";
import {
  accountIsCurrent,
  accountSignal,
  authStorageUnavailable,
  readAuthState,
  subscribeAuthState,
  transition,
  type AuthState,
} from "@/lib/auth-state";
import { clog } from "@/lib/console-logger";
import { loadChunk } from "@/lib/load-chunk";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";

export type AppSessionState =
  | "active"
  | "unverified"
  | "signed-out"
  | "storage-unavailable";
/**
 * Why the record left signed-in. "signed-out": a person signed out in this
 * browser (any tab, an older build's included). "elsewhere": the server says
 * another device signed this one out. "expired": the known expiry passed.
 * "ended": the server refused the session for no reason it named.
 */
export type SignedOutCause = "elsewhere" | "signed-out" | "expired" | "ended";
export const SESSION_RECOVERY_COOLDOWN_MS = 15_000;

const log = clog("app-session");

let unavailableRev: number | undefined;
/** The rev whose mint the account service refused outright (403). */
let suspendedRev: number | undefined;
let loadedRecovery: typeof import("./session-recovery-requests") | undefined;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function getRecovery() {
  return loadChunk(() => import("./session-recovery-requests")).then(
    (module) => {
      loadedRecovery = module;
      return module;
    },
  );
}

export function getAppSessionState(): AppSessionState {
  const record = readAuthState();
  if (authStorageUnavailable()) return "storage-unavailable";
  if (record?.state === "signing-out" || record?.state === "signed-out")
    return "signed-out";
  return (record?.rev ?? 0) === unavailableRev ? "unverified" : "active";
}

export function getSignedOutCause(): SignedOutCause | null {
  const record = readAuthState();
  return record?.state === "signed-out" ? (record.cause ?? "signed-out") : null;
}

/**
 * The session was ended on purpose, so every tab leaves for the sign-in page
 * (docs/auth.md I10): a sign-out in this browser, under way or finished, in
 * any tab (a record from before causes were kept counts too), or another
 * device signing this one out. Only "expired" and "ended" keep the screen.
 */
export function leavesForSignIn(record: AuthState | null): boolean {
  if (record?.state === "signing-out") return true;
  if (record?.state !== "signed-out") return false;
  const cause = record.cause ?? "signed-out";
  return cause === "signed-out" || cause === "elsewhere";
}

export function getSignedOutElsewhere(): boolean {
  return getSignedOutCause() === "elsewhere";
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const subscribeAppSessionState = subscribe;

/** A bearer this tab sent, and the account generation it was sent for. */
export interface ActiveSessionProof {
  readonly token: string;
  readonly account: AbortSignal;
}

/** Proof that `token` is the active session's bearer, for this account. */
export function captureActiveSessionProof(
  token: string,
): ActiveSessionProof | undefined {
  const proof = { token, account: accountSignal() };
  return isActiveSessionProof(proof) ? proof : undefined;
}

/**
 * Whether the session `proof` was taken under is still the active one: the
 * same account generation, the same bearer, and nothing wrong with it.
 */
export function isActiveSessionProof(proof: ActiveSessionProof): boolean {
  return (
    getAppSessionState() === "active" &&
    accountIsCurrent(proof.account) &&
    proof.token === getStoredKovaAuthSessionToken()
  );
}

export function useAppSessionState() {
  return useSyncExternalStore(
    subscribe,
    getAppSessionState,
    () => "active" as const,
  );
}

export function useSignedOutCause() {
  return useSyncExternalStore(subscribe, getSignedOutCause, () => null);
}

export function useSignedOutElsewhere() {
  return useSyncExternalStore(subscribe, getSignedOutElsewhere, () => false);
}

export function markAppSessionUnverified(rev: number, suspended = false) {
  if ((readAuthState()?.rev ?? 0) !== rev) return;
  const changed = unavailableRev !== rev || (suspended && suspendedRev !== rev);
  unavailableRev = rev;
  if (suspended) suspendedRev = rev;
  if (changed) emit();
}

export function markAppSessionVerified(rev: number) {
  if (unavailableRev === rev || suspendedRev === rev) {
    unavailableRev = undefined;
    suspendedRev = undefined;
    emit();
  }
}

/**
 * The account service turned this app away (its only refusal for a
 * first-party app is a suspension). Asking again won't change that before a
 * reload or a new sign-in, so nothing asks.
 */
export function getAppSuspended(): boolean {
  return (
    suspendedRev !== undefined && suspendedRev === (readAuthState()?.rev ?? 0)
  );
}

export function useAppSuspended() {
  return useSyncExternalStore(subscribe, getAppSuspended, () => false);
}

export function recoverAppSession(
  rejectedToken: string | null,
): Promise<string | null> {
  if (isAuthCodeExchangePending()) {
    return whenAuthCodeExchangeSettles().then(() =>
      getAuthExchangeStatus() === "succeeded"
        ? getStoredKovaAuthSessionToken()
        : null,
    );
  }
  const record = readAuthState();
  const bearer = getStoredKovaAuthSessionToken();
  if (getAppSessionState() === "signed-out" || authStorageUnavailable())
    return Promise.resolve(null);
  // A refusal that arrives after the bearer was replaced: retry with the
  // current one. The caller still checks that it belongs to its account.
  if (rejectedToken && rejectedToken !== bearer) return Promise.resolve(bearer);
  // At expiry the mint is the session check: a 401 from it is terminal
  // ("expired"), an outage leaves the session unverified.
  const expired = !!record?.expiresAt && record.expiresAt <= Date.now();
  if (!rejectedToken && !expired && bearer && getAppSessionState() === "active")
    return Promise.resolve(bearer);
  if (getAppSuspended()) return Promise.resolve(null);
  return getRecovery()
    .then((recovery) =>
      recovery.requestRecovery(
        record?.rev ?? 0,
        bearer,
        markAppSessionUnverified,
        markAppSessionVerified,
      ),
    )
    .then((token) => {
      // A caller with no rejected bearer takes a sign-in that landed meanwhile.
      if (token || rejectedToken || getAppSessionState() !== "active")
        return token;
      return getStoredKovaAuthSessionToken();
    });
}

/**
 * Why the server refused `record`'s session. A sign-out under way in this
 * browser revokes the session before it lands, so a refusal then is that
 * sign-out: recording it as "ended" would keep other tabs' screens (I10).
 */
export function refusalCause(
  record: AuthState | null,
  elsewhere: boolean,
): SignedOutCause {
  if (record?.state === "signing-out") return "signed-out";
  if (elsewhere) return "elsewhere";
  return record?.expiresAt && record.expiresAt <= Date.now()
    ? "expired"
    : "ended";
}

export function noteSessionSignedOut(elsewhere = false) {
  const current = readAuthState();
  return transition(current?.rev ?? 0, {
    state: "signed-out",
    cause: refusalCause(current, elsewhere),
  });
}

export async function noteVerifiedAppSession(
  token: string,
  userId: string,
  expiresAt?: number,
) {
  const current = readAuthState();
  if (token !== getStoredKovaAuthSessionToken()) return;
  if (
    current?.userId === userId &&
    (expiresAt === undefined || current.expiresAt === expiresAt)
  ) {
    markAppSessionVerified(current.rev);
    return;
  }
  const result = await transition(current?.rev ?? 0, {
    state: "signed-in",
    token,
    userId,
    expiresAt: expiresAt ?? current?.expiresAt,
    // A sign-in sent out from this account still returns to it.
    attempt:
      !current?.userId || current.userId === userId
        ? current?.attempt
        : undefined,
  });
  const kept = result.ok ? undefined : result.current;
  // One bearer is one account: the record keeps the account it names.
  if (kept?.token === token && kept.userId && kept.userId !== userId)
    log.warn("A verified session named another account for the same bearer");
}

export function recheckAppSession(): Promise<string | null> {
  const state = getAppSessionState();
  if (state === "signed-out" || state === "storage-unavailable")
    return Promise.resolve(null);
  return recoverAppSession(null);
}

function scheduleExpiry() {
  clearTimeout(expiryTimer);
  const record = readAuthState();
  if (record?.state !== "signed-in" || !record.expiresAt) return;
  const delay = Math.max(0, record.expiresAt - Date.now());
  expiryTimer = setTimeout(
    () => {
      if (readAuthState()?.nonce !== record.nonce) return;
      if (record.expiresAt! > Date.now()) scheduleExpiry();
      else void recheckAppSession();
    },
    Math.min(delay, 2_147_483_647),
  );
}

export function handleOtherTabStorageChange(event: {
  key: string | null;
  storageArea?: Storage | null;
  oldValue?: string | null;
  newValue?: string | null;
}) {
  if (event.storageArea === localStorage) readAuthState();
}

if (typeof window !== "undefined") {
  subscribeAuthState(() => {
    scheduleExpiry();
    emit();
  });
  scheduleExpiry();
}

export function resetAppSessionRecoveryForTests() {
  unavailableRev = undefined;
  suspendedRev = undefined;
  clearTimeout(expiryTimer);
  loadedRecovery?.resetSessionRequestsForTests();
  listeners.clear();
}

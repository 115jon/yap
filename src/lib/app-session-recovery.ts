import {
  getAuthExchangeStatus,
  isAuthCodeExchangePending,
  whenAuthCodeExchangeSettles,
} from "@/lib/auth-code-exchange";
import { useSyncExternalStore } from "react";
import {
  authStorageUnavailable,
  readAuthState,
  subscribeAuthState,
  transition,
} from "@/lib/auth-state";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";

export type AppSessionState =
  | "active"
  | "unverified"
  | "signed-out"
  | "storage-unavailable";
export type SignedOutCause = "elsewhere" | "signed-out" | "expired";
export const SESSION_RECOVERY_COOLDOWN_MS = 15_000;

let unavailableRev: number | undefined;
let loadedRecovery: typeof import("./session-recovery-requests") | undefined;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function getRecovery() {
  return import("./session-recovery-requests").then((module) => {
    loadedRecovery = module;
    return module;
  });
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

export function getSignedOutElsewhere(): boolean {
  return getSignedOutCause() === "elsewhere";
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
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

export function markAppSessionUnverified(rev: number) {
  if ((readAuthState()?.rev ?? 0) === rev && unavailableRev !== rev) {
    unavailableRev = rev;
    emit();
  }
}

export function markAppSessionVerified(rev: number) {
  if (unavailableRev === rev) {
    unavailableRev = undefined;
    emit();
  }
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
  if (rejectedToken && rejectedToken !== bearer) return Promise.resolve(null);
  if (rejectedToken && record?.expiresAt && record.expiresAt <= Date.now()) {
    return getRecovery()
      .then((recovery) =>
        recovery.probeExpiry(
          record,
          markAppSessionUnverified,
          markAppSessionVerified,
        ),
      )
      .then(() => null);
  }
  if (!rejectedToken && bearer && getAppSessionState() === "active")
    return Promise.resolve(bearer);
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

export function noteSessionSignedOut(elsewhere = false) {
  const current = readAuthState();
  const cause = elsewhere
    ? "elsewhere"
    : current?.expiresAt && current.expiresAt <= Date.now()
      ? "expired"
      : "signed-out";
  return transition(current?.rev ?? 0, { state: "signed-out", cause });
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
  await transition(current?.rev ?? 0, {
    state: "signed-in",
    token,
    userId,
    expiresAt,
  });
}

export function recheckAppSession(): Promise<string | null> {
  const record = readAuthState();
  const state = getAppSessionState();
  if (state === "signed-out" || state === "storage-unavailable")
    return Promise.resolve(null);
  if (record?.expiresAt && record.expiresAt <= Date.now()) {
    return getRecovery().then((recovery) =>
      recovery.probeExpiry(
        record,
        markAppSessionUnverified,
        markAppSessionVerified,
      ),
    );
  }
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
  clearTimeout(expiryTimer);
  loadedRecovery?.resetSessionRequestsForTests();
  listeners.clear();
}

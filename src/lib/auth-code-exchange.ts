import { useSyncExternalStore } from "react";
import {
  accountIsCurrent,
  accountSignal,
  authStorageUnavailable,
  readAuthState,
  subscribeAuthState,
  transition,
} from "@/lib/auth-state";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";

export const EXCHANGE_TIMEOUT_MS = 15_000;
type ExchangeStatus = "idle" | "pending" | "failed" | "succeeded";
type AttemptKind = "outbound" | "exchange" | "credentials" | "mint" | "signout";

type SessionSource = {
  kind: AttemptKind;
  signal?: AbortSignal;
  userId?: string;
  expiresAt?: string | number;
};

function readReturn(search: string) {
  const params = new URLSearchParams(search);
  return {
    code: params.has("kova_auth_code") || params.has("ralph_auth_code"),
    error:
      params.has("kova_auth_error") ||
      params.get("error") === "oauth" ||
      params.get("auth_failed") === "true",
    state: params.get("state"),
  };
}

const callback =
  typeof window === "undefined" ? null : readReturn(window.location.search);
let exchange: ExchangeStatus = callback?.error
  ? "failed"
  : callback?.code
    ? "pending"
    : "idle";
let acceptedToken: string | undefined;
/** The record rev that recorded this return's outbound attempt, if it matched. */
let exchangeRev: number | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function setExchange(next: ExchangeStatus) {
  if (exchange === next) return;
  exchange = next;
  if (next !== "pending") clearTimeout(timer);
  for (const listener of listeners) listener();
}

if (exchange === "pending")
  timer = setTimeout(settleAuthCodeExchange, EXCHANGE_TIMEOUT_MS);

export function hasAuthCode(search: string): boolean {
  return readReturn(search).code;
}

export function settleAuthCodeExchange(): void {
  if (exchange === "pending") setExchange("failed");
}

export function getAuthExchangeStatus(): ExchangeStatus {
  if (
    exchange === "succeeded" &&
    getStoredKovaAuthSessionToken() !== acceptedToken
  )
    return "failed";
  return exchange;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const stop = subscribeAuthState(listener);
  return () => {
    stop();
    listeners.delete(listener);
  };
}

export function isAuthCodeExchangePending(): boolean {
  return getAuthExchangeStatus() === "pending";
}

export function whenAuthCodeExchangeSettles(): Promise<void> {
  if (!isAuthCodeExchangePending()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = subscribe(() => {
      if (isAuthCodeExchangePending()) return;
      stop();
      resolve();
    });
  });
}

export function useAuthExchangeStatus() {
  return useSyncExternalStore(
    subscribe,
    getAuthExchangeStatus,
    () => "idle" as const,
  );
}

export function useAuthCodeExchangePending(): boolean {
  return useAuthExchangeStatus() === "pending";
}

export async function beginKovaAttempt(
  kind: AttemptKind,
  state?: string,
): Promise<AbortSignal | false> {
  const current = readAuthState();
  const rev = current?.rev ?? 0;
  if (authStorageUnavailable()) return false;

  if (kind === "outbound") {
    // A sign-out in progress finishes first: recording over it would strand it.
    if (current?.state === "signing-out") return false;
    const recorded = await transition(rev, {
      state:
        current?.state ??
        (getStoredKovaAuthSessionToken() ? "signed-in" : "signed-out"),
      token: current?.token ?? getStoredKovaAuthSessionToken() ?? undefined,
      userId: current?.userId,
      expiresAt: current?.expiresAt,
      cause: current?.cause,
      attempt: { rev: rev + 1, startedAt: Date.now(), state },
    });
    return recorded.ok && readAuthState()?.nonce === recorded.current.nonce
      ? accountSignal()
      : false;
  }

  if (kind === "exchange") {
    if (exchange !== "pending") return false;
    // The result is judged when it arrives: only a record still at the rev
    // that recorded this attempt may accept it.
    exchangeRev =
      current?.attempt?.rev === rev && current.attempt.state === state
        ? rev
        : undefined;
  }
  if (
    kind === "mint" &&
    (current ||
      getStoredKovaAuthSessionToken() ||
      callback?.code ||
      callback?.error)
  )
    return false;
  return accountSignal();
}

/** An exchange nobody accepted still made a server session: end it. */
function revokeStale(token: string) {
  void import("./sign-out-steps").then((steps) =>
    steps.revokeStaleSession(token),
  );
}

export async function persistKovaToken(
  token: string,
  source: SessionSource,
): Promise<boolean> {
  const current = readAuthState();
  if (source.kind === "exchange") {
    const obsolete =
      exchange !== "pending" ||
      exchangeRev === undefined ||
      current?.rev !== exchangeRev;
    if (obsolete || !source.signal || !accountIsCurrent(source.signal)) {
      settleAuthCodeExchange();
      revokeStale(token);
      return false;
    }
  }
  if (!source.signal || !accountIsCurrent(source.signal)) return false;
  if (source.kind === "mint" && current) return false;
  if (current?.state === "signing-out" && current.token === token) return false;

  const expiry =
    typeof source.expiresAt === "string"
      ? Date.parse(source.expiresAt)
      : source.expiresAt;
  const accepted = await transition(current?.rev ?? 0, {
    state: "signed-in",
    token,
    userId: source.userId,
    expiresAt: Number.isFinite(expiry) ? expiry : undefined,
  });
  if (!accepted.ok || readAuthState()?.nonce !== accepted.current.nonce) {
    if (source.kind === "exchange") {
      settleAuthCodeExchange();
      revokeStale(token);
    }
    return false;
  }
  if (source.kind === "exchange" || source.kind === "credentials") {
    acceptedToken = token;
    setExchange("succeeded");
  }
  return true;
}

export function beginAuthCodeExchangeForTests(): void {
  clearTimeout(timer);
  setExchange("pending");
  timer = setTimeout(settleAuthCodeExchange, EXCHANGE_TIMEOUT_MS);
}

export function resetAuthCodeExchangeForTests(): void {
  clearTimeout(timer);
  exchangeRev = undefined;
  setExchange("idle");
  listeners.clear();
}

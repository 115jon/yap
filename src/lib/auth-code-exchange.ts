import { useSyncExternalStore } from "react";
import {
  accountIsCurrent,
  accountSignal,
  authStorageUnavailable,
  epochOf,
  readAuthState,
  subscribeAuthState,
  transition,
} from "@/lib/auth-state";
import { withAuthDeadline } from "@/lib/auth-deadline";
import { clog } from "@/lib/console-logger";
import { loadChunk } from "@/lib/load-chunk";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { sayNotSignedOut } from "@/lib/sign-out-refused";

const log = clog("auth-exchange");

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
/** The account generation this return's exchange started under. */
let exchangeEpoch: number | undefined;
/** The exchange started with nobody signed in. */
let exchangeFromSignedOut = false;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The exchange's answer is being recorded: its own write is no supersession. */
let accepting = false;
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

/** The record's signing-out write that the SDK's own sign-out started. */
let sdkSignOut: string | undefined;

export async function beginKovaAttempt(
  kind: AttemptKind,
  state?: string,
): Promise<AbortSignal | false> {
  const current = readAuthState();
  const rev = current?.rev ?? 0;
  if (authStorageUnavailable()) return false;
  if (kind === "signout") {
    // Every sign-out, the SDK's own included, goes through the record, so
    // every tab follows it. The app's own flow has already recorded it.
    if (current?.state !== "signed-in") return accountSignal();
    const pending = await transition(rev, {
      state: "signing-out",
      token: current.token,
    });
    if (!pending.ok || readAuthState()?.nonce !== pending.current.nonce) {
      // The SDK's menu waits on this sign-out: say it did not happen.
      sayNotSignedOut();
      return false;
    }
    sdkSignOut = pending.current.nonce;
    const owner = accountSignal();
    // As the app's own sign-out does: tell Yap first, while the bearer works,
    // within the same budget and tied to the sign-out.
    await withAuthDeadline(
      2_000,
      async (signal) =>
        (await loadChunk(() => import("./yap-sign-out"))).reportSignOutToYap(
          current.token ?? null,
          signal,
        ),
      owner,
    ).catch(() => {});
    return owner;
  }

  if (kind === "outbound") {
    // A sign-out in progress finishes first: recording over it would strand it.
    if (current?.state === "signing-out") return false;
    const recorded = await transition(
      rev,
      {
        state:
          current?.state ??
          (getStoredKovaAuthSessionToken() ? "signed-in" : "signed-out"),
        token: current?.token ?? getStoredKovaAuthSessionToken() ?? undefined,
        userId: current?.userId,
        expiresAt: current?.expiresAt,
        cause: current?.cause,
        attempt: { rev: rev + 1, startedAt: Date.now(), state },
      },
      // With no record yet, an older build's bearer is taken over as it is.
      { legacyAdoption: !current },
    );
    return recorded.ok && readAuthState()?.nonce === recorded.current.nonce
      ? accountSignal()
      : false;
  }

  if (kind === "exchange") {
    if (exchange !== "pending") return false;
    // Only the record that recorded this return's attempt may take its
    // answer, and only while the account it was recorded under is still the
    // one signed in: a renewed expiry carries the attempt and keeps the
    // account. Anything else would spend the code for nothing.
    if (
      !current?.attempt ||
      current.attempt.state !== state ||
      epochOf(current) > current.attempt.rev
    ) {
      settleAuthCodeExchange();
      return false;
    }
    exchangeEpoch = epochOf(current);
    exchangeFromSignedOut = current.state !== "signed-in";
    const signal = accountSignal();
    // The SDK drops a superseded exchange without a word: settle it now.
    signal.addEventListener("abort", settleSuperseded, { once: true });
    return signal;
  }
  if (
    kind === "mint" &&
    (current ||
      getStoredKovaAuthSessionToken() ||
      callback?.code ||
      callback?.error)
  )
    return false;
  // A sign-out in progress finishes first: the cookie sign-out already sent
  // would end a password sign-in made over it.
  if (kind === "credentials" && current?.state === "signing-out") return false;
  return accountSignal();
}

/** An exchange nobody accepted still made a server session: end it. */
function revokeStale(token: string) {
  // A step module that won't load (or a deploy removed: a ChunkLoadError)
  // can't reach the server either: the session is left to expire.
  void loadChunk(() => import("./sign-out-steps")).then(
    (steps) => steps.revokeStaleSession(token),
    () => {},
  );
}

function settleSuperseded() {
  if (accepting || exchange !== "pending") return;
  // A return that started signed out ends signed in if any sign-in landed.
  // One that started over a session was replacing it: superseded, it failed.
  const token = exchangeFromSignedOut ? getStoredKovaAuthSessionToken() : null;
  acceptedToken = token ?? undefined;
  setExchange(token ? "succeeded" : "failed");
}

export async function persistKovaToken(
  token: string,
  source: SessionSource,
): Promise<boolean> {
  const current = readAuthState();
  if (source.kind === "exchange") {
    // A write that keeps the account (a renewed expiry) is no supersession.
    const obsolete =
      exchange !== "pending" ||
      exchangeEpoch === undefined ||
      !current ||
      epochOf(current) !== exchangeEpoch;
    if (obsolete || !source.signal || !accountIsCurrent(source.signal)) {
      settleAuthCodeExchange();
      revokeStale(token);
      return false;
    }
  }
  if (!source.signal || !accountIsCurrent(source.signal)) return false;
  if (source.kind === "mint" && current) return false;
  if (current?.state === "signing-out" && current.token === token) return false;
  if (!source.userId) {
    // The record can't hold a bearer it can't name: the sign-in fails where
    // it shows, with a line saying what answered (never the token or body).
    // The SDK hands over only a successful answer, so its status is a 2xx.
    log.warn("Kova's answer did not name the account", {
      endpoint: source.kind === "exchange" ? "exchange-code" : "session-token",
      status: "2xx",
    });
    if (source.kind === "exchange") settleAuthCodeExchange();
    else setExchange("failed");
    revokeStale(token);
    return false;
  }

  const expiry =
    typeof source.expiresAt === "string"
      ? Date.parse(source.expiresAt)
      : source.expiresAt;
  accepting = source.kind === "exchange";
  const next = {
    state: "signed-in" as const,
    token,
    userId: source.userId,
    expiresAt: Number.isFinite(expiry) ? expiry : undefined,
  };
  // A person signing in (not a renewal from the cookie) starts the sign-in
  // time again.
  const how = { signIn: source.kind !== "mint" };
  let accepted;
  try {
    accepted = await transition(current?.rev ?? 0, next, how);
    // A renewed expiry that landed between the read and the lock keeps the
    // account: take the answer over it, once.
    if (
      !accepted.ok &&
      source.kind === "exchange" &&
      accepted.current &&
      epochOf(accepted.current) === exchangeEpoch
    )
      accepted = await transition(accepted.current.rev, next, how);
  } finally {
    accepting = false;
  }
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

/** The SDK cleared its bearer: the end of a sign-out it started. */
export function noteKovaTokenChange(token: string | null): void {
  const current = readAuthState();
  if (token !== null || !current || current.nonce !== sdkSignOut) return;
  void transition(current.rev, { state: "signed-out", cause: "signed-out" });
}

export function beginAuthCodeExchangeForTests(): void {
  clearTimeout(timer);
  setExchange("pending");
  timer = setTimeout(settleAuthCodeExchange, EXCHANGE_TIMEOUT_MS);
}

export function resetAuthCodeExchangeForTests(): void {
  clearTimeout(timer);
  exchangeEpoch = undefined;
  exchangeFromSignedOut = false;
  sdkSignOut = undefined;
  setExchange("idle");
  listeners.clear();
}

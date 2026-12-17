import { useSyncExternalStore } from "react";
import { subscribeAuthState } from "@/lib/auth-state";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";

/**
 * Where a return from the sign-in page stands. The SDK's attempt handlers
 * (auth-code-exchange.ts) move it; the session checks that start before the
 * app only read it, so they can load without the handlers.
 */

export const EXCHANGE_TIMEOUT_MS = 15_000;
type ExchangeStatus = "idle" | "pending" | "failed" | "succeeded";

function readReturn(search: string) {
  const params = new URLSearchParams(search);
  return {
    code: params.has("kova_auth_code") || params.has("ralph_auth_code"),
    error:
      params.has("kova_auth_error") ||
      params.get("error") === "oauth" ||
      params.get("auth_failed") === "true",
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
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function setExchange(next: ExchangeStatus) {
  if (exchange === next) return;
  exchange = next;
  if (next !== "pending") clearTimeout(timer);
  for (const listener of listeners) listener();
}

// The budget for the handlers to load and take the code. Taking it starts a
// full one for the answer (exchangeAccepted), however long the load took.
if (exchange === "pending")
  timer = setTimeout(settleAuthCodeExchange, EXCHANGE_TIMEOUT_MS);

/** The handlers took this return's code: its answer gets a full budget from now. */
export function exchangeAccepted(): void {
  if (exchange !== "pending") return;
  clearTimeout(timer);
  timer = setTimeout(settleAuthCodeExchange, EXCHANGE_TIMEOUT_MS);
}

/** This document is a return from the sign-in page, with a code or an error. */
export function returnedFromSignIn(): boolean {
  return !!(callback?.code || callback?.error);
}

/** This return's exchange has not been answered yet. */
export function exchangeUnanswered(): boolean {
  return exchange === "pending";
}

/** Ends the return: a success names the bearer it was accepted as. */
export function finishExchange(
  status: "succeeded" | "failed",
  token?: string,
): void {
  if (status === "succeeded") acceptedToken = token;
  setExchange(status);
}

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

export function beginAuthCodeExchangeForTests(): void {
  clearTimeout(timer);
  setExchange("pending");
  timer = setTimeout(settleAuthCodeExchange, EXCHANGE_TIMEOUT_MS);
}

export function resetExchangeStatusForTests(): void {
  clearTimeout(timer);
  setExchange("idle");
  listeners.clear();
}

// ── App JWT exchange ────────────────────────────────────────────────────────
// Ralph checks every API call's bearer with Kova, a network call of its own
// when the session is not cached there. A client may instead trade its app
// session token for a short-lived JWT (POST /api/pub/apps/:pk/token, 300 s)
// that the server verifies locally, and send that as the bearer.
//
// Off unless `VITE_KOVA_JWT_EXCHANGE=1` at build time, or `yap:kova-jwt` is
// "1" in localStorage (a runtime switch for trying it on one browser). Off,
// `sendWithApiBearer` sends the session token and nothing else changes.
//
// The JWT is kept in memory until `JWT_USE_MARGIN_MS` before it expires and
// refreshed in the background from `JWT_REFRESH_LEAD_MS`, so a request
// normally never waits for an exchange. Anything that goes wrong falls back to
// the session token, which is what the app sent before:
//   - the exchange fails (any status, or the network): the session token is
//     sent, and no new exchange is tried for a while (`FAILURE_COOLDOWN_MS`,
//     longer for a 403 or 404, which a retry will not fix);
//   - the API answers 401 to the JWT: it is dropped and the request is sent
//     again with the session token, whose own 401 goes through the usual
//     session recovery.

import {
  getKovaAuthUrl,
  KOVA_AUTH_PUBLISHABLE_KEY,
} from "@/lib/kova-auth-config";
import { withAuthDeadline } from "@/lib/auth-deadline";
import { clog } from "@/lib/console-logger";

const log = clog("app-jwt");

/** A JWT this close to its expiry is not sent. */
export const JWT_USE_MARGIN_MS = 30_000;
/** From this close to expiry, a use also starts a background refresh. */
export const JWT_REFRESH_LEAD_MS = 90_000;
export const FAILURE_COOLDOWN_MS = 15_000;
export const REFUSED_COOLDOWN_MS = 300_000;
const EXCHANGE_TIMEOUT_MS = 5000;
const RUNTIME_SWITCH = "yap:kova-jwt";

/** Calls whose handler forwards the session token itself to Kova. */
const SESSION_TOKEN_PATHS = ["/api/sessions", "/api/account/deletion"];

interface CachedJwt {
  readonly sessionToken: string;
  readonly jwt: string;
  /** Epoch ms. */
  readonly expiresAt: number;
}

let cached: CachedJwt | null = null;
let inFlight: Promise<CachedJwt | null> | null = null;
let inFlightFor: string | null = null;
let retryAfter = 0;
/** Bumped by `forgetAppJwt`: an exchange that began before it is not kept. */
let generation = 0;

export function isJwtExchangeEnabled(): boolean {
  if (import.meta.env.VITE_KOVA_JWT_EXCHANGE === "1") return true;
  try {
    return (
      typeof localStorage !== "undefined" &&
      localStorage.getItem(RUNTIME_SWITCH) === "1"
    );
  } catch {
    return false;
  }
}

/** Whether this call's handler needs the session token rather than a JWT. */
function needsSessionToken(url: string): boolean {
  try {
    const { pathname } = new URL(url, "http://local.invalid");
    return SESSION_TOKEN_PATHS.some(
      (path) => pathname === path || pathname.startsWith(`${path}/`),
    );
  } catch {
    return false;
  }
}

async function exchange(sessionToken: string): Promise<CachedJwt | null> {
  const pk = KOVA_AUTH_PUBLISHABLE_KEY;
  if (!pk) return null;
  const startedAt = Date.now();
  try {
    // Bounded by its own clock, the body included (not `AbortSignal.timeout`,
    // which older browsers lack: docs/auth.md I4).
    const { response, body } = await withAuthDeadline(
      EXCHANGE_TIMEOUT_MS,
      async (signal) => {
        const response = await fetch(
          `${getKovaAuthUrl()}/api/pub/apps/${encodeURIComponent(pk)}/token`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${sessionToken}` },
            signal,
          },
        );
        const body: unknown = response.ok ? await response.json() : undefined;
        return { response, body };
      },
    );
    if (!response.ok) {
      // 401: the session is gone (the API's own 401 handling signs out);
      // 403/404: the origin, app or key is not allowed to exchange.
      retryAfter =
        Date.now() +
        (response.status === 403 || response.status === 404
          ? REFUSED_COOLDOWN_MS
          : FAILURE_COOLDOWN_MS);
      log.warn("Token exchange refused", { status: response.status });
      return null;
    }
    if (
      typeof body !== "object" ||
      body === null ||
      !("token" in body) ||
      typeof body.token !== "string" ||
      !body.token
    ) {
      retryAfter = Date.now() + FAILURE_COOLDOWN_MS;
      return null;
    }
    const lifetimeS =
      "expires_in" in body && typeof body.expires_in === "number"
        ? body.expires_in
        : 300;
    // Measured from when the request went out: never later than Kova's clock.
    return {
      sessionToken,
      jwt: body.token,
      expiresAt: startedAt + lifetimeS * 1000,
    };
  } catch (error) {
    retryAfter = Date.now() + FAILURE_COOLDOWN_MS;
    log.warn("Token exchange failed", error);
    return null;
  }
}

function refresh(sessionToken: string): Promise<CachedJwt | null> {
  if (inFlight && inFlightFor === sessionToken) return inFlight;
  inFlightFor = sessionToken;
  const startedIn = generation;
  const attempt = exchange(sessionToken)
    .then((result) => {
      // Not if the JWT was forgotten (sign-out, a refusal) or the session
      // token changed while this was out: it would bring back what was dropped.
      if (startedIn !== generation) return null;
      if (result && inFlight === attempt) cached = result;
      return result;
    })
    .finally(() => {
      if (inFlight === attempt) {
        inFlight = null;
        inFlightFor = null;
      }
    });
  inFlight = attempt;
  return attempt;
}

/**
 * A JWT for this session token, or null when there is none to send (the
 * exchange failed or is cooling down). Waits for an exchange only when no
 * usable JWT is held.
 */
export async function getAppJwt(sessionToken: string): Promise<string | null> {
  const now = Date.now();
  const held = cached?.sessionToken === sessionToken ? cached : null;
  if (held && held.expiresAt - now > JWT_USE_MARGIN_MS) {
    if (held.expiresAt - now < JWT_REFRESH_LEAD_MS && now >= retryAfter) {
      void refresh(sessionToken);
    }
    return held.jwt;
  }
  if (now < retryAfter) return null;
  return (await refresh(sessionToken))?.jwt ?? null;
}

/** Drops the held JWT, e.g. after the API refused it. */
export function forgetAppJwt(): void {
  generation += 1;
  cached = null;
  inFlight = null;
  inFlightFor = null;
}

/**
 * `send` with the JWT for `sessionToken` as the bearer, or the session token
 * itself when the exchange is off, fails, or the API refuses the JWT.
 * `url` is the call's address: a few handlers pass the bearer on to Kova and
 * need the session token.
 */
export async function sendWithApiBearer<R extends { status: number }>(
  sessionToken: string | null,
  url: string,
  send: (bearer: string | null) => Promise<R>,
): Promise<R> {
  if (!sessionToken || !isJwtExchangeEnabled() || needsSessionToken(url)) {
    return send(sessionToken);
  }
  const jwt = await getAppJwt(sessionToken);
  if (!jwt) return send(sessionToken);
  const response = await send(jwt);
  if (response.status !== 401) return response;
  forgetAppJwt();
  return send(sessionToken);
}

export function resetAppJwtForTests(): void {
  cached = null;
  inFlight = null;
  inFlightFor = null;
  retryAfter = 0;
  generation += 1;
}

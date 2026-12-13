import { sanitizeRedirectUrl } from "@/lib/auth-route-urls";
import { clog } from "@/lib/console-logger";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { primeMediaGrant } from "@/lib/media-grant";

/**
 * The headers a Kova session can ride on. Kova reads a session from the
 * request's authorization header or from its session cookies.
 */
export interface SessionCredentialHeaders {
  readonly authorization: string | null;
  readonly cookie: string | null;
}

/**
 * The cookies Kova's get-session reads a session from. Kova is Better Auth
 * with its default cookie prefix (`better-auth`): the session token, and the
 * session-data cache cookie that can answer without a lookup. Each is sent
 * as is over http and with `__Secure-` over https. The multi-session cookies
 * (`...session_token_multi-<id>`) are not read by get-session.
 *
 * Any other cookie on this origin (demo session, connection links, edge and
 * bot cookies such as `__cf_bm`) cannot hold a session, so it must not make
 * a cold load look credentialed.
 */
export const KOVA_SESSION_COOKIE_NAMES: ReadonlySet<string> = new Set([
  "better-auth.session_token",
  "__Secure-better-auth.session_token",
  "better-auth.session_data",
  "__Secure-better-auth.session_data",
]);

/** True when a `Cookie` header carries a non-empty Kova session cookie. */
function hasSessionCookie(cookie: string | null): boolean {
  if (!cookie) return false;
  for (const pair of cookie.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    const name = pair.slice(0, separator).trim();
    if (!KOVA_SESSION_COOKIE_NAMES.has(name)) continue;
    if (pair.slice(separator + 1).trim()) return true;
  }
  return false;
}

/** True when the request carries anything a Kova session could be read from. */
export function hasSessionCredentials(
  headers: SessionCredentialHeaders,
): boolean {
  return Boolean(headers.authorization) || hasSessionCookie(headers.cookie);
}

const log = clog("ChatEntry");

/**

 * How long the splash may wait for the browser's sign-in check before the

 * visitor is sent to sign in instead of being left on it.

 */

export const DEFERRED_CHAT_AUTH_TIMEOUT_MS = 8000;

/**
 * A browser's web session is a token in local storage, which it never sends
 * on a page navigation. A /chat request with no credentials therefore says
 * nothing about whether the visitor is signed in: only the browser can tell.
 */
export interface DeferredChatAuth {
  readonly userId: null;
  readonly deferAuth: true;
}

export function deferredChatAuth(): DeferredChatAuth {
  return { userId: null, deferAuth: true };
}

export function isDeferredChatAuth(context: unknown): boolean {
  return (
    typeof context === "object" &&
    context !== null &&
    "deferAuth" in context &&
    context.deferAuth === true
  );
}

/**
 * The sign-in `redirect_url` for a /chat location: the same path, query and
 * hash, passed through the sanitizer /sign-in applies, so only a same-origin
 * path survives (`//host`, `https://host`, backslashes and control characters
 * fall back to /chat).
 */
export function chatSignInRedirect(location: {
  pathname: string;
  searchStr?: string;
  hash?: string;
}): string {
  const search = location.searchStr
    ? location.searchStr.startsWith("?")
      ? location.searchStr
      : `?${location.searchStr}`
    : "";
  const hash = location.hash
    ? location.hash.startsWith("#")
      ? location.hash
      : `#${location.hash}`
    : "";

  return sanitizeRedirectUrl(`${location.pathname}${search}${hash}`, []);
}

/**
 * The browser's half of the check a credential-less /chat request deferred:
 * the user id when a stored session token is there, else null (sign in).
 * Private media URLs are signed with the media grant, so it is primed before
 * the first render, or the first images would load unsigned. A grant that
 * cannot be had never blocks entry (the media repair signs URLs once one
 * arrives), and storage that cannot be read counts as no token.
 */
export async function resolveDeferredChatAuth(): Promise<string | null> {
  let token: string | null = null;
  try {
    token = getStoredKovaAuthSessionToken();
  } catch (error) {
    log.warn("Could not read the stored session token", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  if (!token) return null;
  try {
    await primeMediaGrant();
  } catch (error) {
    log.warn("Could not prime the media grant", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return "web";
}

/**
 * True when a page load at this location will run the chat route's signed-in
 * entry: a /chat page, not an OAuth return (that one signs in with the code in
 * the URL, not with a stored token).
 */
export function isSignedInChatEntry(location: {
  pathname: string;
  search: string;
}): boolean {
  if (location.pathname !== "/chat" && !location.pathname.startsWith("/chat/"))
    return false;
  return !/[?&](kova_auth_code|ralph_auth_code)=/.test(location.search);
}

/**
 * Starts the media grant (and the API token exchange it rides on) as the
 * client boots, when a /chat page with a stored session is loading.
 *
 * The chat shell waits for this grant before its first render (see
 * resolveDeferredChatAuth and the route's beforeLoad), and the gate that asks
 * for it only mounts once hydration has settled, often most of a second after
 * the entry ran. Started here, the two requests overlap hydration instead of
 * following it, and the gate finds the grant ready or on its way
 * (ensureMediaGrant shares one request).
 */
export function primeChatEntryEarly(location: {
  pathname: string;
  search: string;
}): void {
  if (!isSignedInChatEntry(location)) return;
  let token: string | null = null;
  try {
    token = getStoredKovaAuthSessionToken();
  } catch {
    return;
  }
  if (!token) return;
  void primeMediaGrant().catch(() => {});
}

import { sanitizeRedirectUrl } from "@/lib/auth-route-urls";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { primeMediaGrant } from "@/lib/media-grant";

/**
 * The headers a Kova session can ride on. Kova reads a session from the
 * request's authorization header or its cookies (server/kova-auth), so a
 * request with neither has nothing for the server to check.
 */
export interface SessionCredentialHeaders {
  readonly authorization: string | null;
  readonly cookie: string | null;
}

/** True when the request carries anything a session could be read from. */
export function hasSessionCredentials(
  headers: SessionCredentialHeaders,
): boolean {
  return Boolean(headers.authorization || headers.cookie);
}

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
 * the first render, or the first images would load unsigned.
 */
export async function resolveDeferredChatAuth(): Promise<string | null> {
  if (!getStoredKovaAuthSessionToken()) return null;
  await primeMediaGrant();
  return "web";
}

// TLS 0-RTT early data can be replayed by anyone who captured it. Only
// requests with no side effects are safe to serve from it, so the Worker
// answers the rest with 425 Too Early (RFC 8470) and the client retries them
// once the handshake is complete.
//
// Cloudflare forwards `Early-Data: 1` on requests that arrived as early data
// (RFC 8470). The older `Cf-0rtt-Unique` header marks the same thing, so
// either one counts.

const EARLY_DATA_HEADERS = ["Early-Data", "Cf-0rtt-Unique"] as const;

const PROVIDER_CALLBACK = /^\/api\/connections\/[^/]+\/callback\/?$/u;
const CHANNEL_SOCKET = /^\/api\/channels\/[^/]+\/(?:ws|voice)\/?$/u;
const PARTYTRACKS = /^\/api\/channels\/[^/]+\/partytracks(?:\/|$)/u;
// Only the bare token bumps the view count; /media and /preview-image don't.
const SHARED_MESSAGE = /^\/api\/shared-messages\/[^/]+\/?$/u;

function isEarlyData(request: Request): boolean {
  for (const name of EARLY_DATA_HEADERS) {
    const value = request.headers.get(name);
    // `Early-Data: 0` is not early data; any other value (or any
    // `Cf-0rtt-Unique` token) is.
    if (value !== null && value.trim() !== "0") return true;
  }
  return false;
}

function isReplaySensitive(request: Request, url: URL): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return true;
  if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
    return true;
  }

  const path = url.pathname;
  if (path === "/api/gateway") return true;
  if (CHANNEL_SOCKET.test(path) || PARTYTRACKS.test(path)) return true;
  if (PROVIDER_CALLBACK.test(path) || SHARED_MESSAGE.test(path)) return true;
  return (
    path === "/api/gifs" && url.searchParams.get("mode") === "register-share"
  );
}

/**
 * A 425 for an early-data request that must not be replayed, else null. The
 * header check comes first, so requests that did not use 0-RTT pay for a
 * header lookup and nothing else.
 */
export function earlyDataRejection(request: Request): Response | null {
  if (!isEarlyData(request)) return null;
  if (!isReplaySensitive(request, new URL(request.url))) return null;
  return new Response(null, {
    status: 425,
    headers: { "Cache-Control": "no-store" },
  });
}

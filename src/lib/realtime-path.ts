// Which path the web client's realtime sockets (chat, room, voice) connect
// through. The gateway form (/api/rt/...) is tried first; a transport failure
// before the socket opens moves every socket to the main path for a while.

import { clog } from "@/lib/console-logger";

const log = clog("Realtime");

const GATEWAY_PREFIX = "/api/rt/";
/** How long all sockets stay on the main path after a gateway failure. */
export const GATEWAY_FALLBACK_MS = 5 * 60 * 1000;
/**
 * A browser reports an upgrade that failed (no route, 5xx, network error) as
 * an error and a close with this code, with no server close frame. A refused
 * ticket or admission instead closes after open with an application code, so
 * only this one code counts as a transport failure.
 */
const ABNORMAL_CLOSE = 1006;

/** Module memory, shared by every socket kind. */
let mainPathUntil = 0;

function toGatewayPath(path: string): string {
  return path.startsWith("/api/") && !path.startsWith(GATEWAY_PREFIX)
    ? `${GATEWAY_PREFIX}${path.slice("/api/".length)}`
    : path;
}

/**
 * The path to connect to for `mainPath` (e.g. "/api/gateway"): its gateway
 * form, or `mainPath` itself while the fallback window is open.
 */
export function realtimePath(mainPath: string): string {
  if (Date.now() < mainPathUntil) return mainPath;
  return toGatewayPath(mainPath);
}

function isGatewayUrl(url: string): boolean {
  try {
    return new URL(url, "http://localhost").pathname.startsWith(GATEWAY_PREFIX);
  } catch {
    return false;
  }
}

/**
 * A socket closed before it opened. True when it was a gateway socket that
 * failed in transport (see ABNORMAL_CLOSE): the fallback window opens, and
 * the caller connects again at once on a fresh ticket, which then takes the
 * main path. That is the one immediate retry; anything else keeps the
 * ordinary backoff. A main-path socket failing the same way means the
 * network is down, not the gateway, so the window closes again and the next
 * attempt (after the backoff) tries the gateway. An application close code
 * changes nothing.
 */
export function realtimeFailedBeforeOpen(url: string, code: number): boolean {
  if (code !== ABNORMAL_CLOSE) return false;
  if (!isGatewayUrl(url)) {
    mainPathUntil = 0;
    return false;
  }
  mainPathUntil = Date.now() + GATEWAY_FALLBACK_MS;
  log.warn("Realtime gateway unreachable, using the main path for a while");
  return true;
}

/** Records which path a socket opened on. */
export function noteRealtimeOpened(url: string): void {
  log.info(`realtime connected via ${isGatewayUrl(url) ? "gateway" : "main"}`);
}

export function resetRealtimePathForTests(): void {
  mainPathUntil = 0;
}

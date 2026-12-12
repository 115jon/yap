// Hands a verified WebSocket upgrade to its Durable Object and times it.
//
// The Worker has three numbers to give: how long it took to check the ticket
// (`verify`), how long the object took to answer (`do`) and whether the Worker
// isolate that took the upgrade had served a request before (`isolate`). It
// logs all three, stamps the 101 with them as `Server-Timing`, and tells the
// object the first and last so the object can put them in Hello
// (realtime/connect-timing.ts). The object's own entry is `doBoot`: its
// cold/warm is the object's boot, not this isolate.

import {
  formatUpgradeForward,
  roomLogLabel,
  roundMs,
  UPGRADE_FORWARD_HEADER,
  type IsolateLabel,
} from "../../realtime/connect-timing";
import type { SocketTicketAudience } from "../lib/voice/socket-ticket";
import { logger } from "../lib/logger";
import { isolateLabel } from "./isolate";

/** What the Worker knew when the upgrade arrived. */
export interface UpgradeStart {
  /** `performance.now()` when the request reached the Worker's handler. */
  receivedAt: number;
  /** The isolate's state then: later requests would turn it warm. */
  isolate: IsolateLabel;
}

/**
 * Call as the request arrives, before anything is awaited. `isolate` is what
 * `noteIsolateRequest` returned for this request; without it the label is
 * read now, which is only right when nothing has been awaited since.
 */
export function startUpgrade(
  isolate: IsolateLabel = isolateLabel(),
): UpgradeStart {
  return { receivedAt: performance.now(), isolate };
}

/** The object's side of an upgrade: only `fetch` is used. */
export interface UpgradeTarget {
  fetch(request: Request): Promise<Response>;
}

/**
 * Forwards `request` to the object and returns its response. A 101 leaves
 * with `Server-Timing: <the object's entries>, do;dur=…, isolate;desc=…`;
 * `isolate` is the Worker's, the object's entries (`doBoot`) are its own.
 */
export async function forwardUpgrade(
  target: UpgradeTarget,
  request: Request,
  start: UpgradeStart,
  meta: { audience: SocketTicketAudience; roomSlug: string },
): Promise<Response> {
  const handedOffAt = performance.now();
  const verifyMs = handedOffAt - start.receivedAt;

  const headers = new Headers(request.headers);
  headers.set(
    UPGRADE_FORWARD_HEADER,
    formatUpgradeForward({
      verifyMs,
      sentAt: Date.now(),
      isolate: start.isolate,
    }),
  );
  const response = await target.fetch(new Request(request, { headers }));

  const doMs = performance.now() - handedOffAt;
  logger.info("realtime.upgrade", {
    audience: meta.audience,
    room_kind: roomLogLabel(meta.roomSlug),
    status: response.status,
    isolate: start.isolate,
    verify_ms: roundMs(verifyMs),
    do_ms: roundMs(doMs),
    total_ms: roundMs(verifyMs + doMs),
    object_timing: response.headers.get("Server-Timing"),
  });

  if (response.status !== 101 || !response.webSocket) return response;
  const out = new Headers(response.headers);
  out.append(
    "Server-Timing",
    `do;dur=${doMs.toFixed(1)}, isolate;desc="${start.isolate}"`,
  );
  return new Response(null, {
    status: 101,
    headers: out,
    webSocket: response.webSocket,
  });
}

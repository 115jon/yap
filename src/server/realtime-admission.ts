// The checks a WebSocket upgrade passes before a Durable Object sees it:
// it is an upgrade, it comes from an allowed Origin, and it carries a valid
// signed ticket for the room it names. Both Workers that take upgrades (the
// app Worker and the realtime gateway) import this module, so they cannot
// drift apart.
//
// The ticket's single-use nonce is not spent here: the Durable Object that
// accepts the socket spends it (consumeRealtimeTicketNonce) in the same round
// trip that upgrades.
//
// Keep the import graph small. The gateway Worker's cold start is the reason
// it exists, so nothing here may reach the router, React or the data layer.

import { logger } from "../lib/logger";
import { cfTimeZone, TIME_ZONE_HEADER } from "../lib/request-time-zone";
import {
  parseSocketTicketProtocols,
  verifySocketTicket,
  type SocketTicketAudience,
} from "../lib/voice/socket-ticket";
import { roomLogLabel } from "../../realtime/connect-timing";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
  getRealtimeAdmissionConfig,
  stripRealtimeAdmissionHeaders,
} from "../../realtime/realtime-admission";

/** The bindings the checks read. */
export interface RealtimeAdmissionEnv {
  REALTIME_ALLOWED_ORIGINS?: string;
  REALTIME_TICKET_SECRET?: string;
}

export interface VerifiedWebSocketRequest {
  request: Request;
}

export function requireWebSocket(request: Request): Response | null {
  const upgradeHeader = request.headers.get("Upgrade");
  if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket upgrade", { status: 426 });
  }
  return null;
}

function unauthorizedWebSocket(reason: string) {
  return new Response(reason, { status: 401 });
}

export function isAllowedRealtimeOrigin(
  request: Request,
  env: RealtimeAdmissionEnv,
): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;

  const allowedOrigins = new Set([
    new URL(request.url).origin,
    ...(env.REALTIME_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  ]);
  return allowedOrigins.has(origin);
}

/**
 * The upgrade request to hand to the room, with its admission headers set
 * from the verified ticket, or the refusal to answer with. Log lines name the
 * kind of room, never the room.
 */
export async function requireAuthenticatedWebSocket(
  request: Request,
  env: RealtimeAdmissionEnv,
  audience: SocketTicketAudience,
  roomSlug: string,
): Promise<VerifiedWebSocketRequest | Response> {
  const upgradeError = requireWebSocket(request);
  if (upgradeError) return upgradeError;
  const roomKind = roomLogLabel(roomSlug);
  if (!isAllowedRealtimeOrigin(request, env)) {
    logger.warn("Realtime WebSocket origin rejected", {
      audience,
      room_kind: roomKind,
      origin: request.headers.get("Origin"),
    });
    return new Response("Realtime origin is not allowed", { status: 403 });
  }

  const config = getRealtimeAdmissionConfig(env);
  if (!config.ok) {
    logger.error("Realtime WebSocket configuration is incomplete", {
      audience,
      room_kind: roomKind,
      reason: config.reason,
    });
    return unauthorizedWebSocket("Realtime admission is not configured");
  }

  const protocol = parseSocketTicketProtocols(
    request.headers.get("Sec-WebSocket-Protocol"),
  );
  if (!protocol.ok) {
    logger.warn("Realtime WebSocket protocol rejected", {
      audience,
      room_kind: roomKind,
      reason: protocol.reason,
      hasProtocolHeader: !!request.headers.get("Sec-WebSocket-Protocol"),
    });
    return unauthorizedWebSocket("Missing realtime capability");
  }

  const verification = await verifySocketTicket(
    protocol.value.ticket,
    config.config.ticketSecret,
    {
      audience,
      now: Date.now(),
      roomSlug,
    },
  );
  if (!verification.ok) {
    logger.warn("Realtime WebSocket ticket rejected", {
      audience,
      room_kind: roomKind,
      reason: verification.reason,
    });
    return unauthorizedWebSocket("Invalid realtime capability");
  }

  const context = await createRealtimeAdmissionContext(verification.claims);
  const headers = appendRealtimeAdmissionHeaders(
    stripRealtimeAdmissionHeaders(new Headers(request.headers)),
    context,
  );
  headers.delete("Sec-WebSocket-Protocol");
  headers.set("Sec-WebSocket-Protocol", protocol.value.responseProtocol);
  // Cloudflare's time zone for the client (Night owl), never the client's
  // own: the strip above removed any x-ralph-realtime-* header it sent.
  const timeZone = cfTimeZone(request);
  if (timeZone) headers.set(TIME_ZONE_HEADER, timeZone);

  return {
    request: new Request(request, { headers }),
  };
}

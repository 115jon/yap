/// <reference types="@cloudflare/workers-types" />
// ============================================================================
// Realtime gateway Worker
//
// A small Worker that only takes WebSocket upgrades and hands them to the
// app Worker's Durable Objects, so a cold start loads this module and not the
// whole app. Routes (prefix /api/rt):
//
//   /api/rt/gateway                    → MeetingRoom "global-gateway" (global)
//   /api/rt/channels/:channelId/ws     → MeetingRoom                  (room)
//   /api/rt/channels/:channelId/voice  → VoiceRoom                    (voice)
//
// The checks are the app Worker's (src/server/realtime-admission.ts): same
// Origin allow-list, same ticket, same statuses. The Durable Objects match
// the app Worker's paths (/api/gateway, /api/channels/:id/ws|voice), so the
// request goes on under that path. Like the app Worker, this one has no rate
// limiter on upgrades: the ticket is single-use and the object spends it.
//
// Replayable early-data requests → 425 (src/server/early-data.ts)
// Everything else               → 404
//
// Keep the import graph small: a module added here is loaded on every cold
// start.
// ============================================================================

import { earlyDataRejection } from "../src/server/early-data";
import { noteIsolateRequest } from "../src/server/isolate";
import {
  requireAuthenticatedWebSocket,
  type RealtimeAdmissionEnv,
} from "../src/server/realtime-admission";
import { forwardUpgrade, startUpgrade } from "../src/server/socket-upgrade";
import type { SocketTicketAudience } from "../src/lib/voice/socket-ticket";

export interface GatewayEnv extends RealtimeAdmissionEnv {
  /** The app Worker's MeetingRoom namespace (cross-script binding). */
  MEETING_ROOM: DurableObjectNamespace;
  /** The app Worker's VoiceRoom namespace (cross-script binding). */
  VOICE_ROOM: DurableObjectNamespace;
}

interface SocketRoute {
  audience: SocketTicketAudience;
  namespace: "MEETING_ROOM" | "VOICE_ROOM";
  roomSlug: string;
  /** The path the object serves the socket under. */
  objectPath: string;
}

const GATEWAY_PATH = "/api/rt/gateway";
const CHANNEL_SOCKET = /^\/api\/rt\/channels\/([^/]+)\/(ws|voice)$/;

function matchRoute(pathname: string): SocketRoute | null {
  if (pathname === GATEWAY_PATH) {
    return {
      audience: "global",
      namespace: "MEETING_ROOM",
      roomSlug: "global-gateway",
      objectPath: "/api/gateway",
    };
  }
  const match = CHANNEL_SOCKET.exec(pathname);
  if (!match) return null;
  const [, channelId, kind] = match;
  return {
    audience: kind === "ws" ? "room" : "voice",
    namespace: kind === "ws" ? "MEETING_ROOM" : "VOICE_ROOM",
    roomSlug: channelId,
    objectPath: `/api/channels/${channelId}/${kind}`,
  };
}

export default {
  async fetch(request: Request, env: GatewayEnv): Promise<Response> {
    const isolate = noteIsolateRequest();

    // TLS early data can be replayed: refuse what writes, before any routing.
    const tooEarly = earlyDataRejection(request);
    if (tooEarly) return tooEarly;

    const url = new URL(request.url);
    const route = matchRoute(url.pathname);
    if (!route) return new Response("Not found", { status: 404 });

    const upgradeStart = startUpgrade(isolate);
    const verified = await requireAuthenticatedWebSocket(
      request,
      env,
      route.audience,
      route.roomSlug,
    );
    if (verified instanceof Response) return verified;

    const namespace = env[route.namespace];
    const stub = namespace.get(namespace.idFromName(route.roomSlug));
    url.pathname = route.objectPath;
    return forwardUpgrade(
      stub,
      new Request(url, verified.request),
      upgradeStart,
      { audience: route.audience, roomSlug: route.roomSlug },
    );
  },
} satisfies ExportedHandler<GatewayEnv>;

/// <reference types="@cloudflare/workers-types" />
// ============================================================================
// Custom Server Entry for TanStack Start + Durable Objects + WebSockets
//
// Routes:
//   /api/gateway                    → MeetingRoom DO  (Global Main Gateway)
//   /api/channels/:channelId/ws     → MeetingRoom DO  (Channel-scoped presence)
//   /api/channels/:channelId/voice  → VoiceRoom DO    (Voice Gateway — media)
//   /.well-known/assetlinks.json    → Android App Links statement
//   Replayable early-data requests → 425 (src/server/early-data.ts)
//   Page loads on the legacy host   → 301 to the Yap host (src/server/legacy-host.ts)
//   Everything else                 → TanStack Start handler
// ============================================================================

import { DEFAULT_KOVA_AUTH_URL } from "./src/lib/site-defaults";
import {
  createStartHandler,
  defaultStreamHandler,
} from "@tanstack/react-start/server";
import { logger } from "./src/lib/logger";
import { buildHealthzPayload } from "./src/lib/healthz";
import { handleAssetLinksRequest } from "./src/server/assetlinks";
import { earlyDataRejection } from "./src/server/early-data";
import { legacyHostRedirect } from "./src/server/legacy-host";
import { withRequestOrigin } from "./src/server/media-proxy/origin";
import { isolateTiming, noteIsolateRequest } from "./src/server/isolate";
import { serveWithTiming } from "./src/server/timing";
import { handleYtDlpRequest } from "./src/lib/ytdlp/http";
import { syncYtDlpUpstream } from "./src/lib/ytdlp/upstream";
import {
  getSoundboardMediaAggregateRateLimitKey,
  getSoundboardMediaRateLimitKey,
  getSoundboardMediaRequesterRateLimitKey,
  isSoundboardMediaRead,
  isStaticAssetRead,
} from "./src/lib/api-rate-limit";
import {
  parseSocketTicketProtocols,
  verifySocketTicket,
  type SocketTicketAudience,
} from "./src/lib/voice/socket-ticket";
import { RateLimiter } from "./realtime/rate-limiter";
import {
  consumeBackgroundTaskBatch,
  pruneSettledMessagePostprocessingJobs,
  retryMessagePostprocessing,
  type BackgroundTaskEnvelope,
} from "./src/lib/background-tasks";
import { retryR2Cleanup } from "./src/services/r2-cleanup.service";
import { sweepAutoBadges } from "./src/services/badge.service";
import { pruneProfileActivity } from "./src/services/profile-activity.service";
import { cfTimeZone, TIME_ZONE_HEADER } from "./src/lib/request-time-zone";
import { cleanupStalePendingUploads } from "./src/services/multipart-upload.service";
import {
  COLLECTIBLES_SYNC_CRON,
  runCollectiblesCatalogCron,
} from "./src/lib/collectibles-catalog";
import {
  isDailySlot,
  recordScheduledJobRuns,
  runScheduledJobs,
  selectScheduledJobs,
} from "./src/lib/scheduled-jobs";

/** wrangler.toml [triggers]: maintenance jobs run every 6h. */
const MAINTENANCE_CRON = "0 */6 * * *";
/** wrangler.toml [triggers]: the Deadlock stats sweep, every 10 minutes. */
const DEADLOCK_CRON = "*/10 * * * *";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
  getRealtimeAdmissionConfig,
  stripRealtimeAdmissionHeaders,
} from "./realtime/realtime-admission";
import { handlePartyTracksProxyRequest } from "./realtime/partytracks-proxy";

// DO classes are exported from the root Worker so its bindings and migration
// history own the Durable Object namespaces.
export {
  MeetingRoom,
  MeetingRoom as RootMeetingRoom,
} from "./realtime/meeting-room";
export {
  RateLimiterDO,
  RateLimiterDO as RootRateLimiterDO,
} from "./realtime/rate-limiter-do";
export { VoiceRoom, VoiceRoom as RootVoiceRoom } from "./realtime/voice-room";

// Module-level rate limiter — persists across requests in the same isolate
const rateLimiter = new RateLimiter();

// Module-level TanStack Start handler — created once, reused for every request.
// Previously this was called inside fetch() on every request, re-initializing
// the entire SSR pipeline (router tree, React server components, etc.) each time.
const handler = createStartHandler(defaultStreamHandler);

function requireWebSocket(request: Request): Response | null {
  const upgradeHeader = request.headers.get("Upgrade");
  if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket upgrade", { status: 426 });
  }
  return null;
}

type VerifiedWebSocketRequest = {
  request: Request;
};

function unauthorizedWebSocket(reason: string) {
  return new Response(reason, { status: 401 });
}

function buildDocumentContentSecurityPolicy(authOrigin: string): string {
  return (
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' https: wss: ws: " +
    authOrigin +
    " https://api.github.com https://cloudflareinsights.com; worker-src 'self' blob:; frame-src 'self' https:"
  );
}

function resolveAuthOrigin(env: Env): string {
  try {
    return new URL(env.KOVA_AUTH_URL || DEFAULT_KOVA_AUTH_URL).origin;
  } catch {
    return DEFAULT_KOVA_AUTH_URL;
  }
}

const DOCUMENT_SECURITY_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy":
    'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self "https://www.youtube.com" "https://www.youtube-nocookie.com" "https://www.tiktok.com" "https://open.spotify.com"), geolocation=()',
} as const;

function withDocumentSecurityHeaders(
  request: Request,
  response: Response,
  env: Env,
): Response {
  const contentType = response.headers
    .get("Content-Type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (
    contentType !== "text/html" ||
    response.body === null ||
    response.status === 204 ||
    response.status === 304 ||
    response.status < 200
  ) {
    return response;
  }

  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(DOCUMENT_SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  headers.set(
    "Content-Security-Policy",
    buildDocumentContentSecurityPolicy(resolveAuthOrigin(env)),
  );
  if (new URL(request.url).protocol === "https:") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

interface Env {
  CALLS_APP_ID: string;
  CALLS_APP_SECRET: string;
  CALLS_API_URL?: string;
  TURN_TOKEN_ID?: string;
  TURN_TOKEN_SECRET?: string;
  MEETING_ROOM: DurableObjectNamespace;
  VOICE_ROOM: DurableObjectNamespace;
  DB: D1Database;
  BUCKET: R2Bucket;
  CACHE: KVNamespace;
  BACKGROUND_TASKS?: Queue<BackgroundTaskEnvelope>;
  PG?: Hyperdrive;
  POSTGRES_ENABLED?: string;
  POSTGRES_DEV?: string;
  REALTIME_ALLOWED_ORIGINS?: string;
  KOVA_AUTH_URL?: string;
  REALTIME_TICKET_SECRET?: string;
  FCM_SERVICE_ACCOUNT?: string;
  [key: string]: unknown;
}

function isAllowedRealtimeOrigin(request: Request, env: Env): boolean {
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

async function requireAuthenticatedWebSocket(
  request: Request,
  env: Env,
  audience: SocketTicketAudience,
  roomSlug: string,
): Promise<VerifiedWebSocketRequest | Response> {
  const upgradeError = requireWebSocket(request);
  if (upgradeError) return upgradeError;
  if (!isAllowedRealtimeOrigin(request, env)) {
    logger.warn("Realtime WebSocket origin rejected", {
      audience,
      roomSlug,
      origin: request.headers.get("Origin"),
    });
    return new Response("Realtime origin is not allowed", { status: 403 });
  }

  const config = getRealtimeAdmissionConfig(env);
  if (!config.ok) {
    logger.error("Realtime WebSocket configuration is incomplete", {
      audience,
      roomSlug,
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
      roomSlug,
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
      roomSlug,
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

  // The Durable Object that accepts the socket spends the ticket's nonce
  // (consumeRealtimeTicketNonce) before it upgrades: one round trip, not a
  // separate consume call first.
  return {
    request: new Request(request, { headers }),
  };
}

/**
 * Hands a verified upgrade to its Durable Object and stamps the 101 with
 * `Server-Timing`: `do` (the round trip to the object, including waking it),
 * `isolate` (cold when this Worker isolate had just started), and the
 * object's own entries (`boot`). Durations only; clients ignore the header.
 */
async function forwardUpgrade(
  stub: DurableObjectStub,
  request: Request,
): Promise<Response> {
  const startedAt = performance.now();
  // Read before the await: other requests count while the object answers, and
  // the label is the isolate's state when this request started.
  const isolate = isolateTiming();
  const response = await stub.fetch(request);
  if (response.status !== 101 || !response.webSocket) return response;
  const headers = new Headers(response.headers);
  headers.append(
    "Server-Timing",
    `do;dur=${(performance.now() - startedAt).toFixed(1)}, ${isolate}`,
  );
  return new Response(null, {
    status: 101,
    headers,
    webSocket: response.webSocket,
  });
}

const worker = {
  /**
   * Every /api request runs with a Server-Timing collector in scope, and its
   * response (rate limited, redirected or served) leaves with the header.
   */
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    noteIsolateRequest();
    return serveWithTiming(request, () => worker.serve(request, env, ctx));
  },

  async serve(
    request: Request,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    // TLS early data can be replayed: refuse what writes, before any routing.
    const tooEarly = earlyDataRejection(request);
    if (tooEarly) return tooEarly;

    const url = new URL(request.url);

    // The pre-rename host: everything there moves to Yap.
    const legacyRedirect = legacyHostRedirect(request);
    if (legacyRedirect) return legacyRedirect;

    if (url.pathname === "/api/healthz" && request.method === "GET") {
      return Response.json(buildHealthzPayload());
    }

    const assetLinks = handleAssetLinksRequest(request);
    if (assetLinks) return assetLinks;

    // ── Rate limiting for API routes ─────────────────────────────────────
    // Skip WebSocket upgrades and attachment/background static asset reads.
    // Soundboard media has an aggregate requester/route bucket first, followed
    // by per-sound and per-capability buckets for legitimate range bursts.
    const isWebSocket = !!request.headers.get("Upgrade");
    if (
      url.pathname.startsWith("/api/") &&
      !isWebSocket &&
      !isStaticAssetRead(request.method, url.pathname)
    ) {
      const clientIP = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const isSoundboardMedia = isSoundboardMediaRead(
        request.method,
        url.pathname,
      );
      let result = isSoundboardMedia
        ? rateLimiter.check(
            clientIP,
            request.method,
            url.pathname,
            getSoundboardMediaAggregateRateLimitKey(request, clientIP),
          )
        : rateLimiter.check(clientIP, request.method, url.pathname);
      if (isSoundboardMedia && result.allowed) {
        result = rateLimiter.check(
          clientIP,
          request.method,
          url.pathname,
          getSoundboardMediaRequesterRateLimitKey(request, clientIP),
        );
      }
      if (isSoundboardMedia && result.allowed) {
        result = rateLimiter.check(
          clientIP,
          request.method,
          url.pathname,
          getSoundboardMediaRateLimitKey(request, clientIP),
        );
      }

      if (!result.allowed) {
        logger.security("rate_limit_exceeded", {
          ip: clientIP,
          method: request.method,
          path: url.pathname,
          retry_after_ms: result.resetMs,
        });
        return new Response(
          JSON.stringify({
            error: "Too many requests",
            retry_after_ms: result.resetMs,
          }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": String(Math.ceil(result.resetMs / 1000)),
              "X-RateLimit-Remaining": "0",
            },
          },
        );
      }
    }

    if (/^\/api\/channels\/[^/]+\/partytracks(?:\/|$)/u.test(url.pathname)) {
      const response = await handlePartyTracksProxyRequest(request, env);
      if (response) return response;
    }

    const ytdlpResponse = await handleYtDlpRequest(request, _ctx);
    if (ytdlpResponse) {
      return ytdlpResponse;
    }

    // ── Global Main Gateway WebSocket → MeetingRoom DO ────────────────
    if (url.pathname === "/api/gateway") {
      const verified = await requireAuthenticatedWebSocket(
        request,
        env,
        "global",
        "global-gateway",
      );
      if (verified instanceof Response) return verified;

      const doNamespace = env.MEETING_ROOM as DurableObjectNamespace;
      const id = doNamespace.idFromName("global-gateway");
      const stub = doNamespace.get(id);
      return forwardUpgrade(stub, verified.request);
    }

    // ── Channel-scoped Main Gateway → MeetingRoom DO ──────────────────
    const wsMatch = url.pathname.match(/^\/api\/channels\/([^/]+)\/ws$/);
    if (wsMatch) {
      const channelId = wsMatch[1];
      const verified = await requireAuthenticatedWebSocket(
        request,
        env,
        "room",
        channelId,
      );
      if (verified instanceof Response) return verified;

      const doNamespace = env.MEETING_ROOM as DurableObjectNamespace;
      const id = doNamespace.idFromName(channelId);
      const stub = doNamespace.get(id);
      return forwardUpgrade(stub, verified.request);
    }

    // ── Voice Gateway WebSocket → VoiceRoom DO ────────────────────────
    const voiceMatch = url.pathname.match(/^\/api\/channels\/([^/]+)\/voice$/);
    if (voiceMatch) {
      const channelId = voiceMatch[1];
      const verified = await requireAuthenticatedWebSocket(
        request,
        env,
        "voice",
        channelId,
      );
      if (verified instanceof Response) return verified;

      const doNamespace = env.VOICE_ROOM as DurableObjectNamespace;
      const id = doNamespace.idFromName(channelId);
      const stub = doNamespace.get(id);
      return forwardUpgrade(stub, verified.request);
    }

    // ── Everything else → TanStack Start ──────────────────────────────
    let response: Response;
    try {
      // Payload builders put this request's origin in proxy URLs.
      response = await withRequestOrigin(request, () => handler(request));
    } catch (err: any) {
      console.error("Error in handler:", err?.message || err);
      response = new Response(
        JSON.stringify({ error: "Internal Server Error" }),
        {
          status: 500,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    if (url.pathname.startsWith("/api/")) {
      return response;
    }
    return withDocumentSecurityHeaders(request, response, env);
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    noteIsolateRequest();
    const jobs = selectScheduledJobs(controller.cron, {
      maintenance: {
        crons: [MAINTENANCE_CRON],
        jobs: [
          {
            name: "yt-dlp upstream sync",
            run: () => syncYtDlpUpstream(true),
          },
          {
            name: "R2 cleanup retry",
            run: () => retryR2Cleanup(env.DB, env.BUCKET),
          },
          {
            // Jobs that used up their attempts stay for a week, then go.
            name: "Settled postprocessing job prune",
            run: async () => {
              const deleted = await pruneSettledMessagePostprocessingJobs(
                env.DB,
              );
              console.info("Postprocessing jobs pruned", { deleted });
            },
          },
        ],
      },
      // Automatic badges are checked when a stat changes; the daily sweep
      // (the 00:00 UTC maintenance run, or any manual trigger) catches what
      // changes without a stat write: signup rank and server size.
      badges: {
        crons: [MAINTENANCE_CRON],
        jobs: isDailySlot(controller.cron, controller.scheduledTime, [
          MAINTENANCE_CRON,
          COLLECTIBLES_SYNC_CRON,
          DEADLOCK_CRON,
        ])
          ? [
              {
                name: "Badge sweep",
                run: async () => {
                  const awarded = await sweepAutoBadges(env.DB);
                  console.info("Badge sweep completed", awarded);
                },
              },
              {
                // Profile Activity past each owner's retention (7, 30 or
                // 90 days) is deleted, not hidden.
                name: "Profile activity retention",
                run: async () => {
                  const deleted = await pruneProfileActivity(env.DB);
                  console.info("Profile activity pruned", { deleted });
                },
              },
            ]
          : [],
      },
      // Embed retries back off from one minute, so a six-hourly sweep made
      // them pointless. Delayed queue deliveries do the fast retries; this
      // hourly sweep is the safety net.
      postprocessing: {
        crons: [MAINTENANCE_CRON, COLLECTIBLES_SYNC_CRON],
        jobs: [
          {
            name: "Message postprocessing retry",
            run: () => retryMessagePostprocessing(env),
          },
        ],
      },
      // Chunked uploads expire after a day; the hourly sweep aborts their R2
      // multiparts and rows so abandoned parts don't sit in the bucket.
      staleUploads: {
        crons: [MAINTENANCE_CRON, COLLECTIBLES_SYNC_CRON],
        jobs: [
          {
            name: "Stale chunked upload cleanup",
            run: () => cleanupStalePendingUploads(env.DB, env.BUCKET),
          },
        ],
      },
      // Deadlock widget: track who has it, fetch accounts that are due
      // (every 10 min while playing, 6 h otherwise; src/services/deadlock).
      deadlock: {
        crons: [DEADLOCK_CRON],
        jobs: [
          {
            name: "Deadlock stats sweep",
            run: async () => {
              const { runDeadlockCron } =
                await import("./src/services/deadlock/runtime");
              console.info("Deadlock stats sweep", await runDeadlockCron());
            },
          },
        ],
      },
      // Hero, rank and item art and names, mirrored a batch an hour until
      // complete; re-read when the game's client version moves.
      deadlockAssets: {
        crons: [COLLECTIBLES_SYNC_CRON],
        jobs: [
          {
            name: "Deadlock asset sync",
            run: async () => {
              const { runDeadlockAssetSync } =
                await import("./src/services/deadlock/runtime");
              const result = await runDeadlockAssetSync();
              console.info("Deadlock asset sync", {
                version: result.version,
                refreshed: result.refreshed,
                mirrored: result.mirrored.length,
              });
            },
          },
        ],
      },
      // Accounts whose 30-day deletion grace period is over: their messages
      // move to a "Deleted user", the rest of their data and files go
      // (src/services/account-deletion.service.ts).
      accountDeletion: {
        crons: [COLLECTIBLES_SYNC_CRON],
        jobs: [
          {
            name: "Account deletion purge",
            run: async () => {
              const { purgeDueAccountDeletions } =
                await import("./src/services/account-deletion.service");
              const result = await purgeDueAccountDeletions(env.DB, env.BUCKET);
              console.info("Account deletion purge", result);
              if (result.failed > 0) {
                throw new Error(
                  `${result.failed} account purge(s) failed; they retry next hour`,
                );
              }
            },
          },
        ],
      },
      collectibles: {
        crons: [COLLECTIBLES_SYNC_CRON],
        jobs: [
          {
            name: "Collectibles catalog sync",
            run: async () => {
              // Upstream blocks Workers egress; an off-Cloudflare fetcher
              // pushes to /api/collectibles/ingest. While it keeps up, a
              // failed fetch here is only a warning (null); otherwise the
              // job fails with the reason and the fetcher's last push.
              const catalog = await runCollectiblesCatalogCron(env.DB);
              if (!catalog) return;
              console.info("Collectibles catalog sync completed", {
                categories: catalog.categories.length,
                items: catalog.items.length,
                outcome: catalog.sync?.lastOutcome,
                syncedAt: catalog.syncedAt,
              });
            },
          },
        ],
      },
    });
    const results = await runScheduledJobs(jobs, (promise) =>
      ctx.waitUntil(promise),
    );
    // The console's "cron sweeps" readout.
    await recordScheduledJobRuns(env.DB, controller.cron, results);
  },

  async queue(
    batch: MessageBatch<unknown>,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    noteIsolateRequest();
    await consumeBackgroundTaskBatch(batch, {
      DB: env.DB,
      BUCKET: env.BUCKET,
      MEETING_ROOM: env.MEETING_ROOM,
      BACKGROUND_TASKS: env.BACKGROUND_TASKS,
      FCM_SERVICE_ACCOUNT: env.FCM_SERVICE_ACCOUNT,
      PG: env.PG,
      POSTGRES_ENABLED: env.POSTGRES_ENABLED,
      POSTGRES_DEV: env.POSTGRES_DEV,
    });
  },
};

export default worker;

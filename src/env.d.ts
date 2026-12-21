/// <reference types="vite/client" />

import type { BackgroundTaskEnvelope } from "./lib/background-tasks";

// Augment the CloudflareEnv interface with our custom bindings
// These are defined in wrangler.toml and injected at runtime

declare global {
  interface ImportMetaEnv {
    /** `vite dev` only: the Kova key RALPH_AUTH picked (lib/dev-auth-target). */
    readonly RALPH_DEV_KOVA_KEY?: string;
    /** The commit and time of the build (vite.config.ts), for /admin. */
    readonly YAP_BUILD_COMMIT?: string;
    readonly YAP_BUILT_AT?: string;
  }

  interface CloudflareEnv {
    DB: D1Database;
    BUCKET: R2Bucket;
    CACHE: KVNamespace;
    /** Image transformer: scaled attachment previews. Unset, previews are the original. */
    IMAGES?: ImagesBinding;
    MEETING_ROOM: DurableObjectNamespace;
    VOICE_ROOM: DurableObjectNamespace;
    RATE_LIMITER: DurableObjectNamespace;
    /**
     * Where revocations are recorded for every colo to read
     * (realtime/revocation-registry-do). Used only with the three settings
     * below; any of them unset, sessions behave as without it.
     */
    REVOCATIONS?: DurableObjectNamespace;
    /** A token allowed to purge the Worker's zone cache (server/session-liveness). */
    CACHE_PURGE_TOKEN?: string;
    CACHE_PURGE_ZONE?: string;
    /** An https origin on the Worker's own zone, keys of the "live" cache entries. */
    REVOCATION_CACHE_ORIGIN?: string;
    BACKGROUND_TASKS?: Queue<BackgroundTaskEnvelope>;
    /**
     * Hyperdrive to Postgres, which holds the message search index (derived
     * from D1). Unbound in Previews; local dev binds a placeholder.
     */
    PG?: Hyperdrive;
    /** Only "true" or "1" turns Postgres on. Unset = off. */
    POSTGRES_ENABLED?: string;
    /**
     * Voice-join pushes (src/lib/voice-join-push.ts). Only "1" or "true"
     * sends them; unset or anything else is off. The text endpoint stays live.
     */
    VOICE_JOIN_PUSH_ENABLED?: string;
    /** Dev builds also need "1" here before Postgres is used. */
    POSTGRES_DEV?: string;
    /** Admin user ids ("id1, id2"): /api/admin/search/backfill. */
    SEARCH_ADMIN_USER_IDS?: string;
    INSTAGRAM_SESSIONID?: string;
    INSTAGRAM_CSRFTOKEN?: string;
    INSTAGRAM_DS_USER_ID?: string;
    INSTAGRAM_MID?: string;
    INSTAGRAM_IG_DID?: string;
    INSTAGRAM_RUR?: string;
    /** Secret: the FCM service-account JSON. Unset, push is a no-op. */
    FCM_SERVICE_ACCOUNT?: string;
    /**
     * Secret: HMAC key shared with the house egress proxy. Unset (local dev,
     * Worker Previews), TikTok lookups go direct only.
     */
    EGRESS_PROXY_SECRET?: string;
    /**
     * Secret: signs /api/proxy-media URLs and media passes. Optional: unset,
     * a key derived from REALTIME_TICKET_SECRET is used; neither set, the
     * generic media proxy is off (server/media-proxy/signing.ts).
     */
    MEDIA_PROXY_SECRET?: string;
    /** Egress proxy base URL. Required for the proxy: unset, the proxy is off. */
    EGRESS_PROXY_URL?: string;
    /** Admin user ids ("id1, id2"): manual badges (POST /api/admin/badges). */
    COLLECTIBLES_ADMIN_USER_IDS?: string;
    /**
     * Billing (not set up yet). While any of the three is unset,
     * /api/billing/* answers 501 (services/billing.service.ts).
     */
    STRIPE_SECRET_KEY?: string;
    STRIPE_WEBHOOK_SECRET?: string;
    /** The Stripe price id for Yap Loud. */
    STRIPE_PRICE_LOUD?: string;
  }

  namespace Cloudflare {
    interface Env extends CloudflareEnv {}
  }

  // ── Chromium Insertable Streams (WebRTC Breakout Box) ───────────────────
  // These APIs are Chromium-only (Chrome 94+, Edge 94+).
  // Used to bypass Chrome's APM mono downmix for true stereo mic input.

  interface MediaStreamTrackProcessorInit {
    track: MediaStreamTrack;
  }

  var MediaStreamTrackProcessor:
    | {
        prototype: MediaStreamTrackProcessor;
        new (init: MediaStreamTrackProcessorInit): MediaStreamTrackProcessor;
      }
    | undefined;

  interface MediaStreamTrackProcessor {
    readonly readable: ReadableStream;
  }

  interface MediaStreamTrackGeneratorInit {
    kind: "audio" | "video";
  }

  var MediaStreamTrackGenerator:
    | {
        prototype: MediaStreamTrackGenerator;
        new (init: MediaStreamTrackGeneratorInit): MediaStreamTrackGenerator;
      }
    | undefined;

  interface MediaStreamTrackGenerator extends MediaStreamTrack {
    readonly writable: WritableStream;
  }
}

export {};

declare module "*.css?url" {
  const src: string;
  export default src;
}

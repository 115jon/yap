import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import type { YapData } from "./data.ts";
import { POSTGRES_STACK, POSTGRES_STAGE } from "./postgres.ts";
import {
  MOBILE_DEV_STAGE,
  PROD_DOMAIN,
  PROD_STAGE,
  stageDomain,
} from "./stages.ts";

type Data = Effect.Success<typeof YapData>;

/**
 * Same as wrangler.toml. `legacy_module_registry` keeps the module registry
 * production runs on: Alchemy otherwise adds `new_module_registry`.
 */
export const COMPATIBILITY = {
  date: "2026-02-28",
  flags: [
    "nodejs_compat",
    "no_handle_cross_request_promise_resolution",
    "legacy_module_registry",
  ],
};

/**
 * "0 *\/6 * * *": yt-dlp sync, R2 cleanup, message postprocessing retries.
 * "17 * * * *": hourly sweeps and the Deadlock art mirror. The collectibles
 * catalog has no job here: the off-Cloudflare fetcher pushes it.
 * "*\/10 * * * *": Deadlock widget stats for accounts that are due.
 */
export const CRONS = ["0 */6 * * *", "17 * * * *", "*/10 * * * *"];

/**
 * Logs and traces record request URLs without their query strings.
 */
export const OBSERVABILITY = {
  enabled: true,
  redactQueryString: true,
  logs: { enabled: true, invocationLogs: true, headSamplingRate: 0.25 },
  traces: { enabled: true, headSamplingRate: 0.05 },
};

/**
 * Secrets the Worker reads. A secret is bound only when its value is set in
 * the deploy environment (CI secrets or a local `.env`); one left unset keeps
 * whatever `wrangler secret put` stored, because Cloudflare keeps secret
 * bindings an upload omits and Alchemy deletes only secrets it uploaded.
 * Once a deploy has uploaded a secret, every later deploy must set it too.
 */
export const SECRET_NAMES = [
  "CACHE_PURGE_TOKEN",
  "CACHE_PURGE_ZONE",
  "CALLS_APP_SECRET",
  "COLLECTIBLES_INGEST_TOKEN",
  "EGRESS_PROXY_SECRET",
  "EGRESS_PROXY_URL",
  "FCM_SERVICE_ACCOUNT",
  "INSTAGRAM_CSRFTOKEN",
  "INSTAGRAM_DS_USER_ID",
  "INSTAGRAM_IG_DID",
  "INSTAGRAM_MID",
  "INSTAGRAM_RUR",
  "INSTAGRAM_SESSIONID",
  "KLIPY_API_KEY",
  "KOVA_AUTH_APP_ID",
  "MEDIA_PROXY_SECRET",
  "RALPH_AUTH_WEBHOOK_SECRET",
  "REALTIME_TICKET_SECRET",
  "SEARCH_ADMIN_USER_IDS",
  "TURN_TOKEN_SECRET",
] as const;

const presentSecrets = Effect.gen(function* () {
  const bound: Record<string, Redacted.Redacted<string>> = {};
  for (const name of SECRET_NAMES) {
    const value = yield* Config.option(Config.Redacted(name));
    if (Option.isSome(value)) bound[name] = value.value;
  }
  return bound;
});

const PROD_KOVA_KEY = "pk_live_yl2Z9ssEwlWuOYHVRWozk9WThozu4nFP3QAhCWAsPhE";

/**
 * Origins besides a Worker's own that may open realtime sockets. A Worker's
 * own origin is always allowed; production's is not, off prod. The realtime
 * gateway (gateway.ts) takes the same list, so both accept the same pages.
 */
export const REALTIME_ALLOWED_ORIGINS = "http://localhost:5173";

const vars = {
  CALLS_APP_ID: "19e070aa92dd233340bfb829a1ffd742",
  TURN_TOKEN_ID: "7355d949dedf888e6d89a5298f3ffde7",
  // KOVA_AUTH_URL and VITE_KOVA_AUTH_URL stay unset: both fall back to
  // DEFAULT_KOVA_AUTH_URL in src/lib/site-defaults.ts.
  VITE_KOVA_AUTH_PUBLISHABLE_KEY: PROD_KOVA_KEY,
  // Kova user ids allowed to award manual badges (POST /api/admin/badges).
  COLLECTIBLES_ADMIN_USER_IDS: "DADtHxPYMksiibowh0LmZFu8TWT5DI9b",
  REALTIME_ALLOWED_ORIGINS,
};

/**
 * Pin the Worker to a cloud region (`<provider>:<region>`) next to Postgres.
 * Off unless `YAP_PLACEMENT_REGION` is set: until hot reads move to Postgres,
 * D1 paths are faster from the user's own colo. A region hint moves the
 * Worker at once; `host`/`hostname` hints depend on probing the origin,
 * which a locked-down origin does not answer.
 */
const placementRegion = Config.option(
  Config.NonEmptyString("YAP_PLACEMENT_REGION"),
);

/**
 * Message search runs against Postgres (via Hyperdrive) as a trial: the
 * flag turns every Postgres call off. Only "true" or "1" enable it, so the
 * default is an explicit "true". With no `PG` binding (every stage but the
 * two below) nothing connects whatever the flag says.
 */
const postgresEnabledFlag = Config.String("POSTGRES_ENABLED").pipe(
  Config.withDefault("true"),
);

/**
 * Prod verifies app tokens that are Kova JWTs in the Worker instead of with
 * a get-session call. Only "1" turns it on; other stages leave it unset.
 */
const kovaJwtVerifyFlag = Config.String("KOVA_JWT_VERIFY").pipe(
  Config.withDefault("1"),
);

/**
 * Voice-join pushes to phones: only "1" or "true" sends them. On in prod;
 * other stages always get "0".
 */
const voiceJoinPushFlag = Config.String("VOICE_JOIN_PUSH_ENABLED").pipe(
  Config.withDefault("1"),
);

/** Stages that bind the shared Postgres Hyperdrive config. */
const POSTGRES_STAGES: readonly string[] = [PROD_STAGE, MOBILE_DEV_STAGE];

/**
 * The Hyperdrive config is owned by the Postgres stack (postgres.ts) and
 * bound here by reference, so this stack never creates or changes it.
 */

/** The Yap Worker: TanStack Start built by Vite, with its Durable Objects. */
export const YapWorker = (data: Data) =>
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const secrets = yield* presentSecrets.pipe(Effect.orDie);
    const region = yield* placementRegion.pipe(Effect.orDie);
    const postgresEnabled = yield* postgresEnabledFlag.pipe(Effect.orDie);
    const kovaJwtVerify = yield* kovaJwtVerifyFlag.pipe(Effect.orDie);
    const voiceJoinPush = yield* voiceJoinPushFlag.pipe(Effect.orDie);
    const pg = POSTGRES_STAGES.includes(stage)
      ? yield* Cloudflare.Hyperdrive.Connection.ref("PostgresFresh", {
          stack: POSTGRES_STACK,
          stage: POSTGRES_STAGE,
        })
      : undefined;
    const web = yield* Cloudflare.Website.Vite("Web", {
      main: "custom-server-entry.ts",
      compatibility: COMPATIBILITY,
      env: {
        ...vars,
        ...secrets,
        DB: data.db,
        CACHE: data.cache,
        BUCKET: data.bucket,
        CARRIED_ASSETS: data.carriedAssets,
        BACKGROUND_TASKS: data.backgroundTasks,
        POSTGRES_ENABLED: postgresEnabled,
        VOICE_JOIN_PUSH_ENABLED: stage === PROD_STAGE ? voiceJoinPush : "0",
        ...(stage === PROD_STAGE ? { KOVA_JWT_VERIFY: kovaJwtVerify } : {}),
        // Keys of the session "live" cache entries, on prod's own zone. Other
        // stages leave it unset, which keeps revocations on KV markers alone.
        ...(stage === PROD_STAGE
          ? { REVOCATION_CACHE_ORIGIN: `https://${PROD_DOMAIN}` }
          : {}),
        ...(pg ? { PG: pg } : {}),
        // Binding names and classes match wrangler.toml, which is what lets
        // adoption reuse the live namespaces.
        MEETING_ROOM: Cloudflare.DurableObject("MeetingRoom", {
          className: "RootMeetingRoom",
        }),
        VOICE_ROOM: Cloudflare.DurableObject("VoiceRoom", {
          className: "RootVoiceRoom",
        }),
        RATE_LIMITER: Cloudflare.DurableObject("RateLimiter", {
          className: "RootRateLimiterDO",
        }),
        REVOCATIONS: Cloudflare.DurableObject("RevocationRegistry", {
          className: "RootRevocationRegistry",
        }),
      },
      crons: CRONS,
      observability: OBSERVABILITY,
      domain: stageDomain(stage),
      ...Option.match(region, {
        onNone: () => ({}),
        onSome: (value) => ({ placement: { region: value } }),
      }),
      workersDev: true,
    });

    // A lone message (a link to embed, a mention to notify) is delivered at
    // once instead of waiting for a batch to fill.
    yield* Cloudflare.Queues.Consumer("BackgroundTasksConsumer", {
      queueId: data.backgroundTasks.queueId,
      scriptName: web.workerName,
      deadLetterQueue: data.backgroundTasksDlq.queueName,
      settings: {
        batchSize: 1,
        maxWaitTimeMs: 1000,
        maxRetries: 5,
        retryDelay: 30,
      },
    });

    return { web, stage };
  });

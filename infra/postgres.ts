/**
 * Postgres behind Hyperdrive.
 *
 * Hyperdrive connects to the origin directly over TLS (`sslmode=require`,
 * Hyperdrive's default), which measured faster than routing through a
 * Tunnel. The address, port and credentials come from the deploy
 * environment (see `postgres.env.example`), never from code.
 *
 * Two Hyperdrive configs share the origin:
 * - `PG` has caching off, for writes and reads that must see them.
 * - `PG_CACHED` caches reads for up to a minute, for read-mostly queries.
 *
 * Hyperdrive pools connections, so there is no external pooler. Each config
 * keeps its own pool; together they stay well under `max_connections`.
 * Keep postgres.js's default `prepare: true`: Hyperdrive supports named
 * prepared statements, and it never caches queries sent with
 * `prepare: false`. Queries calling `now()`, `random()` or other volatile
 * or stable functions are not cached either: pass such values as
 * parameters.
 *
 * This stack (`infra/postgres.run.ts`) owns the configs; the Worker stack
 * binds them by reference.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const POSTGRES_STACK = "YapPostgres";
export const POSTGRES_STAGE = "prod";

/** Connections Hyperdrive may open per config. */
export const FRESH_CONNECTION_LIMIT = 40;
export const CACHED_CONNECTION_LIMIT = 20;

export const CACHED_MAX_AGE_SECONDS = 60;

export const YapPostgres = Effect.gen(function* () {
  const origin = {
    scheme: "postgres" as const,
    host: yield* Config.NonEmptyString("YAP_PG_HOST"),
    port: yield* Config.Port("YAP_PG_PORT").pipe(Config.withDefault(5432)),
    database: yield* Config.NonEmptyString("YAP_PG_DATABASE"),
    user: yield* Config.NonEmptyString("YAP_PG_USER"),
    password: yield* Config.Redacted("YAP_PG_PASSWORD"),
  };

  const fresh = yield* Cloudflare.Hyperdrive.Connection("PostgresFresh", {
    origin,
    caching: { disabled: true },
    originConnectionLimit: FRESH_CONNECTION_LIMIT,
  }).pipe(RemovalPolicy.retain());

  const cached = yield* Cloudflare.Hyperdrive.Connection("PostgresCached", {
    origin,
    caching: { maxAge: CACHED_MAX_AGE_SECONDS, staleWhileRevalidate: 15 },
    originConnectionLimit: CACHED_CONNECTION_LIMIT,
  }).pipe(RemovalPolicy.retain());

  return { fresh, cached };
});

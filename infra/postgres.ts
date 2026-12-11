/**
 * Postgres behind Hyperdrive, reached through a Cloudflare Tunnel.
 *
 * The database is never exposed directly: `cloudflared` on the database host
 * runs this tunnel, an Access application admits only the service token, and
 * Hyperdrive presents that token. Host names, ids and credentials come from
 * the deploy environment (see `.env.example`), never from code.
 *
 * Two Hyperdrive configs share the origin:
 * - `PG` has caching off, for writes and reads that must see them.
 * - `PG_CACHED` caches reads for up to a minute, for read-mostly queries.
 *
 * Hyperdrive pools connections, so there is no external pooler. Each config
 * keeps its own pool; together they stay well under `max_connections`, sized
 * for a small (2 vCPU) server. Clients use `prepare: false` (postgres.js).
 *
 * This stack (`infra/postgres.run.ts`) owns the resources; the Worker stack
 * binds them by reference.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const POSTGRES_STACK = "YapPostgres";
export const POSTGRES_STAGE = "prod";

/** Connections Hyperdrive may open per config. */
export const FRESH_CONNECTION_LIMIT = 20;
export const CACHED_CONNECTION_LIMIT = 10;

export const CACHED_MAX_AGE_SECONDS = 60;

export const YapPostgres = Effect.gen(function* () {
  const host = yield* Config.NonEmptyString("YAP_PG_HOST");
  const zoneId = yield* Config.NonEmptyString("YAP_PG_ZONE_ID");
  const service = yield* Config.NonEmptyString("YAP_PG_TUNNEL_SERVICE");
  const database = yield* Config.NonEmptyString("YAP_PG_DATABASE");
  const user = yield* Config.NonEmptyString("YAP_PG_USER");
  const password = yield* Config.Redacted("YAP_PG_PASSWORD");

  const tunnel = yield* Cloudflare.Tunnel.Tunnel("PostgresTunnel", {
    configSrc: "cloudflare",
    ingress: [{ hostname: host, service }, { service: "http_status:404" }],
  }).pipe(RemovalPolicy.retain());

  yield* Cloudflare.DNS.Record("PostgresTunnelDns", {
    zoneId,
    name: host,
    type: "CNAME",
    content: tunnel.tunnelId.pipe(Output.map((id) => `${id}.cfargotunnel.com`)),
    proxied: true,
  });

  const serviceToken = yield* Cloudflare.Access.ServiceToken(
    "PostgresServiceToken",
  ).pipe(RemovalPolicy.retain());

  yield* Cloudflare.Access.Application("PostgresAccess", {
    type: "self_hosted",
    domain: host,
    appLauncherVisible: false,
    policies: [
      {
        decision: "non_identity",
        include: [{ serviceToken: { tokenId: serviceToken.serviceTokenId } }],
      },
    ],
  });

  const origin = {
    scheme: "postgres" as const,
    host,
    database,
    user,
    password,
    accessClientId: serviceToken.clientId.pipe(Output.map(Redacted.make)),
    accessClientSecret: serviceToken.clientSecret.pipe(
      Output.map((secret) => {
        if (secret === undefined) {
          throw new Error(
            "The Access service token secret is unknown: rotate it (clientSecretVersion) to issue a new one.",
          );
        }
        return secret;
      }),
    ),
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

  return { tunnel, fresh, cached };
});

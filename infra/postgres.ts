/**
 * Postgres behind Hyperdrive, reached through a Cloudflare Tunnel.
 *
 * Not wired into alchemy.run.ts yet. Host details come from the deploy
 * environment, not from code.
 *
 * - Hyperdrive pools connections, so no external pooler is needed. Keep
 *   `originConnectionLimit` under the server's `max_connections`.
 * - Clients use `prepare: false` (postgres.js), as with any multiplexing
 *   pooler.
 * - Query caching is off: Yap reads its own writes.
 *
 * Only the prod stage owns these; other stages `.ref` them.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/** Hyperdrive opens every connection the limit allows; start low. */
export const ORIGIN_CONNECTION_LIMIT = 40;

export const YapPostgres = Effect.gen(function* () {
  const host = yield* Config.NonEmptyString("YAP_PG_HOST");
  const origin = yield* Config.NonEmptyString("YAP_PG_TUNNEL_SERVICE");

  const tunnel = yield* Cloudflare.Tunnel.Tunnel("PostgresTunnel", {
    configSrc: "cloudflare",
    ingress: [
      { hostname: host, service: origin },
      { service: "http_status:404" },
    ],
  }).pipe(adopt(true), RemovalPolicy.retain());

  const hyperdrive = yield* Cloudflare.Hyperdrive.Connection(
    "PostgresHyperdrive",
    {
      origin: {
        scheme: "postgres",
        host,
        database: yield* Config.NonEmptyString("YAP_PG_DATABASE"),
        user: yield* Config.NonEmptyString("YAP_PG_USER"),
        password: yield* Config.Redacted("YAP_PG_PASSWORD"),
        accessClientId: yield* Config.Redacted("YAP_PG_ACCESS_CLIENT_ID"),
        accessClientSecret: yield* Config.Redacted(
          "YAP_PG_ACCESS_CLIENT_SECRET",
        ),
      },
      caching: { disabled: true },
      originConnectionLimit: ORIGIN_CONNECTION_LIMIT,
    },
  ).pipe(RemovalPolicy.retain());

  return { tunnel, hyperdrive };
});

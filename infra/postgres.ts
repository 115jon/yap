/**
 * Postgres behind Hyperdrive: the slot for the Advin VPS (Kansas City).
 *
 * Not wired into alchemy.run.ts yet. When the VPS exists, call
 * `YapPostgres` from the stack and bind `hyperdrive` as `env.PG`. It copies
 * t3code's house relay (F:/dev/ts/t3code/infra/relay, HOUSE.md):
 *
 * - The database is reached through a Cloudflare Tunnel at
 *   `yap-pg.115jon.com`, like `t3-pg.115jon.com`. `cloudflared` on the VPS
 *   runs with `tunnel.token` and forwards to Postgres on localhost:5432.
 *   The tunnel hostname is a self-hosted Access application; Hyperdrive
 *   authenticates with a service token. No port is open on the VPS.
 * - No PgBouncer: Hyperdrive pools connections itself. Keep
 *   `originConnectionLimit` well under `max_connections`; each idle backend
 *   still costs Postgres CPU, so size it from observed peak, not headroom.
 * - Clients use `prepare: false` (postgres.js): Hyperdrive multiplexes
 *   connections, so named prepared statements do not survive.
 * - Query caching off: Yap reads its own writes.
 * - Migrations: a Drizzle schema with `migrations/postgres/<timestamp>_<name>/`
 *   folders, recorded in a migrations table (`@alchemy.run/drizzle`).
 * - Place the Worker in a US-Central region once most queries go to Postgres.
 * - Add a `databaseHealth` step to the 10-minute cron that samples Hyperdrive
 *   pool pressure (GraphQL analytics) and origin CPU, alerting on two strikes.
 *
 * Only the prod stage owns these; other stages `.ref` them or use `dev`.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const POSTGRES_TUNNEL_HOST = "yap-pg.115jon.com";

/** Hyperdrive opens every connection the limit allows; start low. */
export const ORIGIN_CONNECTION_LIMIT = 40;

export const YapPostgres = Effect.gen(function* () {
  const tunnel = yield* Cloudflare.Tunnel.Tunnel("PostgresTunnel", {
    name: "yap-pg",
    configSrc: "cloudflare",
    ingress: [
      { hostname: POSTGRES_TUNNEL_HOST, service: "tcp://localhost:5432" },
      { service: "http_status:404" },
    ],
  }).pipe(adopt(true), RemovalPolicy.retain());

  const hyperdrive = yield* Cloudflare.Hyperdrive.Connection(
    "PostgresHyperdrive",
    {
      name: "yap-pg",
      origin: {
        scheme: "postgres",
        host: POSTGRES_TUNNEL_HOST,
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

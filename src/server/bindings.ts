// ── Worker bindings as services ─────────────────────────────────────────────
// Routes on the edge `yield*` these instead of reading the ambient
// `cloudflare:workers` env, so a test can hand in its own.

import { env } from "cloudflare:workers";
import { Context, Effect, Layer, Option } from "effect";

import {
  checkRateLimitDOFailClosed,
  type RateLimitOptions,
} from "@/lib/rate-limit";
import { RequestTiming, timed, type TimingCollector } from "@/server/timing";
import type { BroadcastDescriptor } from "@/services/server.service";
import { executeBroadcast } from "@/services/service-helpers";

/** Secrets and vars set with `wrangler secret` / `[vars]`, all optional at runtime. */
interface WorkerSecrets {
  CALLS_APP_SECRET?: string;
  REALTIME_TICKET_SECRET?: string;
  TURN_TOKEN_ID?: string;
  TURN_TOKEN_SECRET?: string;
}

export type WorkerBindings = CloudflareEnv & WorkerSecrets;

/** The Worker's env: bindings, vars and secrets. */
export class WorkerEnv extends Context.Service<WorkerEnv, WorkerBindings>()(
  "ralph-meet/server/WorkerEnv",
) {
  static readonly layer: Layer.Layer<WorkerEnv> = Layer.sync(
    WorkerEnv,
    // SAFETY: the declared env type lists bindings only; secrets are optional.
    () => env as WorkerBindings,
  );
}

/** The D1 database. */
export class Database extends Context.Service<Database, D1Database>()(
  "ralph-meet/server/Database",
) {
  /**
   * `env.DB`, timed into the request's `d1` segment when `runRoute` gave the
   * request a collector.
   */
  static readonly layer: Layer.Layer<Database, never, WorkerEnv> = Layer.effect(
    Database,
    Effect.gen(function* () {
      const db = (yield* WorkerEnv).DB;
      const timing = Option.getOrUndefined(
        yield* Effect.serviceOption(RequestTiming),
      );
      return timing ? timedDatabase(db, timing) : db;
    }),
  );
}

/** The real statement behind a timed one, for `batch`. */
const statementsBehind = new WeakMap<object, D1PreparedStatement>();

function timedStatement(
  statement: D1PreparedStatement,
  timing: TimingCollector,
): D1PreparedStatement {
  const timedMethods = {
    bind: (...values: unknown[]) =>
      timedStatement(statement.bind(...values), timing),
    first: (column?: string) =>
      timing.measure("d1", () =>
        column === undefined ? statement.first() : statement.first(column),
      ),
    run: () => timing.measure("d1", () => statement.run()),
    all: () => timing.measure("d1", () => statement.all()),
    raw: (options?: { columnNames?: boolean }) =>
      timing.measure("d1", () =>
        options === undefined
          ? statement.raw()
          : statement.raw(options as { columnNames: true }),
      ),
  };
  // SAFETY: these five are every method of D1PreparedStatement; each
  // forwards its arguments and returns the result unchanged.
  const wrapped = timedMethods as unknown as D1PreparedStatement;
  statementsBehind.set(wrapped, statement);
  return wrapped;
}

/**
 * `db` with `prepare().first/run/all/raw()`, `batch` and `exec` timed into
 * `d1`. A `batch` is one span however many statements it carries.
 */
export function timedDatabase(
  db: D1Database,
  timing: TimingCollector,
): D1Database {
  const timedMethods = {
    prepare: (query: string) => timedStatement(db.prepare(query), timing),
    batch: (statements: D1PreparedStatement[]) =>
      timing.measure("d1", () =>
        db.batch(statements.map((s) => statementsBehind.get(s) ?? s)),
      ),
    exec: (query: string) => timing.measure("d1", () => db.exec(query)),
    dump: () => db.dump(),
    withSession: (constraintOrBookmark?: string) =>
      db.withSession(constraintOrBookmark),
  };
  // SAFETY: these are every method of D1Database; each forwards to `db`.
  return timedMethods as unknown as D1Database;
}

/**
 * Fan-out to gateway subscribers through the global gateway Durable Object.
 * Delivery is best effort, as before: a failed send is logged, not raised.
 */
export class Gateway extends Context.Service<
  Gateway,
  { readonly send: (broadcast: BroadcastDescriptor) => Effect.Effect<void> }
>()("ralph-meet/server/Gateway") {
  static readonly layer: Layer.Layer<Gateway> = Layer.succeed(
    Gateway,
    Gateway.of({
      send: (broadcast) =>
        timed(
          "do",
          Effect.promise(() => executeBroadcast(broadcast)),
        ),
    }),
  );
}

/**
 * The rate limiter Durable Object, failing closed. `null` means allowed;
 * otherwise the 429 (or 503 when the limiter is down) to answer with.
 */
export class RateLimiter extends Context.Service<
  RateLimiter,
  {
    readonly check: (
      shardId: string,
      action: string,
      options: RateLimitOptions,
    ) => Effect.Effect<Response | null>;
  }
>()("ralph-meet/server/RateLimiter") {
  static readonly layer: Layer.Layer<RateLimiter> = Layer.succeed(
    RateLimiter,
    RateLimiter.of({
      check: (shardId, action, options) =>
        timed(
          "do",
          Effect.promise(() =>
            checkRateLimitDOFailClosed(shardId, action, options),
          ),
        ),
    }),
  );
}

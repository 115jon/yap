/**
 * The one way into Postgres (through the `PG` Hyperdrive binding).
 *
 * D1 stays the source of truth; Postgres holds derived data only (today: the
 * message search index, services/message-search-pg.ts). Everything here is a
 * trial behind `POSTGRES_ENABLED`: with the flag off, or no `PG` binding,
 * `withPostgres` returns null without touching the binding, so nothing
 * connects and nothing is imported.
 *
 * Rules for callers of `withPostgres`:
 * - Exactly one statement in flight per client. Hyperdrive breaks pipelined
 *   or batched statements when named prepared statements are on (postgres.js
 *   `prepare: true`, which Hyperdrive needs for its caching and pooling):
 *   "prepared statement already exists". So `await` each statement in turn:
 *   never `Promise.all` over the same client and never `sql.begin`
 *   pipelines. A multi-row write is ONE statement over arrays, for example
 *   `unnest($1::text[], $2::int[])`.
 * - Schema-qualify every name (`yap_search.messages`): Hyperdrive ignores the
 *   `search_path` startup parameter.
 * - Arrays go in as Postgres array literals (`pgArray`) cast in the SQL
 *   (`$1::text[]`): the client runs with `fetch_types: false` (no catalog
 *   round trip per connection), so it cannot serialize or parse arrays
 *   itself. Array results are parsed with `parsePgTextArray`.
 */

import type { Options, Sql } from "postgres";

import { measureCurrent } from "@/server/timing";

/** The Hyperdrive binding and flags a caller's env may carry. */
export interface PostgresEnv {
  PG?: Hyperdrive;
  POSTGRES_ENABLED?: string;
  /** Dev builds only: "1" also lets local dev use Postgres. */
  POSTGRES_DEV?: string;
}

/** Hands a promise to the request's `waitUntil`. */
export type WaitUntil = (promise: Promise<unknown>) => void;

export type PostgresClient = Sql;

/** Makes a postgres.js client; tests swap it for a fake. */
export type PostgresFactory = (
  connectionString: string,
  options: Options<Record<string, never>>,
) => Promise<PostgresClient> | PostgresClient;

const ON_VALUES = new Set(["true", "1"]);

/** A `vite dev` build (never a production bundle, never a vitest run). */
function isDevBuild(): boolean {
  return import.meta.env.DEV && import.meta.env.MODE !== "test";
}

/**
 * The flag allows Postgres (only "true" or "1", trimmed, in any case; unset
 * or anything else is off), the Hyperdrive binding exists and, in a dev
 * build, `POSTGRES_DEV` is "1". Reads no property of the binding.
 */
export function postgresEnabled(
  env: PostgresEnv,
  dev: boolean = isDevBuild(),
): boolean {
  const flag = env.POSTGRES_ENABLED?.trim().toLowerCase();
  if (flag === undefined || !ON_VALUES.has(flag)) return false;
  if (dev && env.POSTGRES_DEV?.trim() !== "1") return false;
  return Boolean(env.PG);
}

/** Loaded on first use: cold paths never pay for the driver. */
const defaultFactory: PostgresFactory = async (connectionString, options) => {
  const { default: postgres } = await import("postgres");
  return postgres(connectionString, options);
};

let factory: PostgresFactory = defaultFactory;

/** Test seam: replace the client factory; `null` restores the real one. */
export function setPostgresFactory(next: PostgresFactory | null): void {
  factory = next ?? defaultFactory;
}

/** Seconds to wait for a connection. */
export const POSTGRES_CONNECT_TIMEOUT_S = 3;
/** Milliseconds a statement may run before the server cancels it. */
export const POSTGRES_STATEMENT_TIMEOUT_MS = 2000;

/**
 * Runs `run` with a one-connection client for this call, timed as the `pg`
 * segment of the request. Returns null, touching nothing, when Postgres is
 * off. Errors from `run` propagate; the client is always ended afterwards,
 * through `waitUntil` when given (the response need not wait for the close),
 * awaited otherwise.
 */
export async function withPostgres<T>(
  env: PostgresEnv,
  run: (sql: PostgresClient) => Promise<T>,
  waitUntil?: WaitUntil,
): Promise<T | null> {
  if (!postgresEnabled(env)) return null;
  const hyperdrive = env.PG;
  if (!hyperdrive) return null;

  const sql = await factory(hyperdrive.connectionString, {
    max: 1,
    prepare: true,
    fetch_types: false,
    connect_timeout: POSTGRES_CONNECT_TIMEOUT_S,
    connection: {
      application_name: "yap",
      statement_timeout: POSTGRES_STATEMENT_TIMEOUT_MS,
    },
  });
  try {
    return await measureCurrent("pg", () => run(sql));
  } finally {
    const closing = endClient(sql);
    if (waitUntil) waitUntil(closing);
    else await closing;
  }
}

/** Ends a client, warning (never throwing) when it does not close cleanly. */
export async function endClient(sql: PostgresClient): Promise<void> {
  try {
    await sql.end({ timeout: 5 });
  } catch (error: unknown) {
    console.warn("Postgres client did not close cleanly", error);
  }
}

/** A Postgres array literal for a `$n::text[]` or `$n::int[]` parameter. */
export function pgArray(values: readonly (string | number)[]): string {
  return `{${values
    .map((value) =>
      typeof value === "number"
        ? String(value)
        : // NUL is not valid in Postgres text.
          `"${value.replaceAll("\0", "").replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`,
    )
    .join(",")}}`;
}

/** Text with the one character Postgres text cannot hold removed. */
export function pgText(value: string): string {
  return value.replaceAll("\0", "");
}

/**
 * A text[] result as strings: the array itself, or the `{a,"b c"}` literal
 * an untyped client returns.
 */
export function parsePgTextArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string" || !value.startsWith("{")) return [];
  const out: string[] = [];
  let i = 1;
  while (i < value.length && value[i] !== "}") {
    if (value[i] === ",") {
      i += 1;
      continue;
    }
    if (value[i] === '"') {
      let item = "";
      i += 1;
      while (i < value.length && value[i] !== '"') {
        if (value[i] === "\\") i += 1;
        item += value[i] ?? "";
        i += 1;
      }
      i += 1;
      out.push(item);
    } else {
      let end = i;
      while (end < value.length && value[end] !== "," && value[end] !== "}") {
        end += 1;
      }
      const item = value.slice(i, end);
      if (item !== "NULL") out.push(item);
      i = end;
    }
  }
  return out;
}

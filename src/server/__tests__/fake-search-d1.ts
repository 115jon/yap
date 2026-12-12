/**
 * A fake D1 for the search index tests: records every statement and answers
 * reads from canned values. `search_index_state` reads answer from `state`.
 */
export interface D1Call {
  sql: string;
  binds: unknown[];
}

export interface FakeSearchD1Options {
  /** The row `first()` answers for a messages read. */
  row?: unknown;
  /** The rows `all()` answers. */
  rows?: unknown[];
  /** `search_index_state` values by key. */
  state?: Record<string, string>;
  /** `meta.changes` that `run()` reports. */
  changes?: number;
  /** Throw from `run()` for statements containing this text. */
  failRun?: string;
}

export function fakeSearchD1(options: FakeSearchD1Options = {}) {
  const calls: D1Call[] = [];
  const state = options.state ?? {
    generation: "1",
    backfill_running_since: "",
  };
  const db = {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          calls.push({ sql, binds });
          return {
            first: async () => {
              if (sql.includes("FROM search_index_state")) {
                const value = state[String(binds[0])];
                return value === undefined ? null : { value };
              }
              return options.row ?? null;
            },
            all: async () => ({ results: options.rows ?? [] }),
            run: async () => {
              if (options.failRun && sql.includes(options.failRun)) {
                throw new Error("d1 down");
              }
              return { meta: { changes: options.changes ?? 1 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return {
    db,
    calls,
    /** Statements that bumped the generation. */
    generationBumps: () =>
      calls.filter((call) =>
        call.sql.includes("CAST(CAST(value AS INTEGER) + 1 AS TEXT)"),
      ),
  };
}

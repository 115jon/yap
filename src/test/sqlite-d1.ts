// A real SQLite (node:sqlite) behind the part of D1's API the services use, for
// tests whose answer depends on what the SQL does. `batch` is a transaction,
// as in D1.

import { createRequire } from "node:module";
import type { D1Database } from "@cloudflare/workers-types";

// node:sqlite ships in Node 22+, but the pinned @types/node (20) does not
// describe it, so it is loaded untyped and given the slice used here.
type SqliteStatement = {
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  run: (...args: unknown[]) => unknown;
};
export type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

type Statement = {
  sql: string;
  args: unknown[];
  bind: (...next: unknown[]) => Statement;
  first: () => Promise<unknown>;
  all: () => Promise<{ results: unknown[] }>;
  run: () => Promise<unknown>;
};

/** An in-memory database built from `schema`. */
export function openSqliteD1(schema: string): {
  sqlite: SqliteDatabase;
  db: D1Database;
} {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(schema);

  const statement = (sql: string, args: unknown[] = []): Statement => ({
    sql,
    args,
    bind: (...next) => statement(sql, next),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => sqlite.prepare(sql).run(...args),
  });

  const db = {
    prepare: (sql: string) => statement(sql),
    batch: async (batch: Statement[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = batch.map((item) => {
          const prepared = sqlite.prepare(item.sql);
          return /^\s*SELECT/i.test(item.sql)
            ? { results: prepared.all(...item.args) }
            : { results: [], meta: prepared.run(...item.args) };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };

  return { sqlite, db: db as unknown as D1Database };
}

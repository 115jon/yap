import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { resetPronounsColumnEnsured } from "@/lib/ensure-user-profile-schema";
import { getMe } from "@/services/user.service";

// node:sqlite ships in Node 22+, but the pinned @types/node (20) does not
// describe it, so it is loaded untyped and given the slice used here.
type SqliteStatement = {
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  run: (...args: unknown[]) => unknown;
};
type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

function d1(sqlite: SqliteDatabase, statements: string[]) {
  const statement = (sql: string, args: unknown[] = []) => ({
    sql,
    args,
    bind: (...next: unknown[]) => statement(sql, next),
    first: async () => {
      statements.push(sql);
      return sqlite.prepare(sql).get(...args) ?? null;
    },
    all: async () => {
      statements.push(sql);
      return { results: sqlite.prepare(sql).all(...args) };
    },
    run: async () => {
      statements.push(sql);
      return sqlite.prepare(sql).run(...args);
    },
  });
  type Statement = ReturnType<typeof statement>;
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (batch: Statement[]) =>
      batch.map((item) => {
        statements.push(item.sql);
        return { results: sqlite.prepare(item.sql).all(...item.args) };
      }),
  };
}

// The full schema with `users.pronouns` taken out: a database that never had
// the column, as one built before it existed would be.
const schemaWithoutPronouns = readFileSync(
  path.resolve(process.cwd(), "d1_schema.sql"),
  "utf8",
).replace(/^\s*pronouns TEXT,.*$/m, "");

describe("users.pronouns on a database that lacks the column", () => {
  let sqlite: SqliteDatabase;
  let statements: string[];

  beforeEach(() => {
    resetPronounsColumnEnsured();
    statements = [];
    sqlite = new DatabaseSync(":memory:");
    sqlite.exec(schemaWithoutPronouns);
    sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, created_at) VALUES ('u1', 'ada', 'Ada', '2026-01-01')",
      )
      .run();
  });

  it("starts without the column", () => {
    const columns = sqlite
      .prepare("SELECT name FROM pragma_table_info('users')")
      .all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).not.toContain("pronouns");
  });

  it("serves the profile (the /me body) by adding the column once", async () => {
    const db = d1(sqlite, statements);

    const profile = await getMe(db as never, "u1");
    expect(profile.username).toBe("ada");
    expect(profile.pronouns).toBeNull();

    await getMe(db as never, "u1");
    expect(
      statements.filter((sql) =>
        /ALTER TABLE users ADD COLUMN pronouns/.test(sql),
      ),
    ).toHaveLength(1);
  });

  it("leaves a database that has the column alone", async () => {
    sqlite.exec("ALTER TABLE users ADD COLUMN pronouns TEXT");
    const db = d1(sqlite, statements);

    const profile = await getMe(db as never, "u1");
    expect(profile.username).toBe("ada");
    expect(statements.some((sql) => /ALTER TABLE/.test(sql))).toBe(false);
  });
});

/**
 * A fake postgres.js client for tests: the tagged template records the
 * statement text (parameters shown as `?`) and its values, and answers with
 * canned rows.
 */
import { vi } from "vitest";

import { type PostgresClient, setPostgresFactory } from "@/server/postgres";

export interface RecordedStatement {
  text: string;
  values: unknown[];
  /** Set for `sql.unsafe(text, values, options)` calls. */
  unsafeOptions?: Record<string, unknown>;
}

export interface FakePostgres {
  statements: RecordedStatement[];
  /** Times a client was made / ended. */
  factory: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  /** The Hyperdrive binding to put in the env. */
  binding: Hyperdrive;
  /** Reads of the binding's connection string. */
  connectionStringReads: ReturnType<typeof vi.fn>;
}

/**
 * Installs the fake as the postgres factory (restore with
 * `setPostgresFactory(null)`). `answer` returns the rows for a statement.
 */
export function installFakePostgres(
  answer: (statement: RecordedStatement) => unknown[] = () => [],
): FakePostgres {
  const statements: RecordedStatement[] = [];
  const end = vi.fn(async () => undefined);
  const sql = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const statement = { text: strings.join("?"), values };
      statements.push(statement);
      return answer(statement);
    },
    {
      end,
      unsafe: async (
        text: string,
        values: unknown[] = [],
        unsafeOptions: Record<string, unknown> = {},
      ) => {
        const statement = { text, values, unsafeOptions };
        statements.push(statement);
        return answer(statement);
      },
    },
  ) as unknown as PostgresClient;
  const factory = vi.fn(() => sql);
  setPostgresFactory(factory);

  const connectionStringReads = vi.fn(() => "postgres://hyperdrive.test/db");
  const binding = {} as Hyperdrive;
  Object.defineProperty(binding, "connectionString", {
    get: connectionStringReads,
  });
  return { statements, factory, end, binding, connectionStringReads };
}

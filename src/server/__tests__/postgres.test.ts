import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type PostgresClient,
  type PostgresFactory,
  parsePgTextArray,
  pgArray,
  postgresEnabled,
  setPostgresFactory,
  withPostgres,
} from "../postgres";
import { serveWithTiming } from "../timing";

interface FakeSql {
  sql: PostgresClient;
  end: ReturnType<typeof vi.fn>;
}

function fakeSql(): FakeSql {
  const end = vi.fn(async () => undefined);
  const sql = Object.assign(vi.fn(), { end }) as unknown as PostgresClient;
  return { sql, end };
}

/** A Hyperdrive whose connection string is a spied getter. */
function hyperdrive(connectionString = "postgres://hyperdrive.test/db") {
  const read = vi.fn(() => connectionString);
  const binding = {} as Hyperdrive;
  Object.defineProperty(binding, "connectionString", { get: read });
  return { binding, read };
}

const enabled = () => ({
  PG: hyperdrive().binding,
  POSTGRES_ENABLED: "true",
});

describe("postgresEnabled", () => {
  const on = () => ({ PG: hyperdrive().binding, POSTGRES_ENABLED: "true" });

  it("needs the PG binding", () => {
    expect(postgresEnabled({})).toBe(false);
    expect(postgresEnabled({ POSTGRES_ENABLED: "true" })).toBe(false);
    expect(postgresEnabled(on())).toBe(true);
  });

  it("is off when the flag is unset", () => {
    expect(postgresEnabled({ PG: hyperdrive().binding })).toBe(false);
  });

  it.each(["", "false", "0", "off", "on", "yes", "enabled", "tru", "2"])(
    "is off for the flag %j",
    (flag) => {
      expect(
        postgresEnabled({ PG: hyperdrive().binding, POSTGRES_ENABLED: flag }),
      ).toBe(false);
    },
  );

  it.each(["true", "1", "TRUE", "True", " true ", " 1 "])(
    "is on for the flag %j with a binding",
    (flag) => {
      expect(
        postgresEnabled({ PG: hyperdrive().binding, POSTGRES_ENABLED: flag }),
      ).toBe(true);
    },
  );

  it("also needs POSTGRES_DEV=1 in a dev build", () => {
    expect(postgresEnabled(on(), true)).toBe(false);
    expect(postgresEnabled({ ...on(), POSTGRES_DEV: "0" }, true)).toBe(false);
    expect(postgresEnabled({ ...on(), POSTGRES_DEV: "true" }, true)).toBe(
      false,
    );
    expect(postgresEnabled({ ...on(), POSTGRES_DEV: "1" }, true)).toBe(true);
    expect(postgresEnabled({ ...on(), POSTGRES_DEV: " 1 " }, true)).toBe(true);
    // Not a dev build: POSTGRES_DEV is ignored.
    expect(postgresEnabled(on(), false)).toBe(true);
  });

  it("is not a dev build under vitest", () => {
    expect(postgresEnabled(on())).toBe(true);
  });

  it("never reads the connection string", () => {
    const { binding, read } = hyperdrive();
    postgresEnabled({ PG: binding, POSTGRES_ENABLED: "true" });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("withPostgres", () => {
  afterEach(() => setPostgresFactory(null));

  it("returns null and touches nothing when the flag is off", async () => {
    const factory = vi.fn<PostgresFactory>();
    setPostgresFactory(factory);
    const pgGetter = vi.fn(() => hyperdrive().binding);
    const env = { POSTGRES_ENABLED: "false" } as {
      PG?: Hyperdrive;
      POSTGRES_ENABLED: string;
    };
    Object.defineProperty(env, "PG", { get: pgGetter });
    const run = vi.fn(async () => "ran");

    await expect(withPostgres(env, run)).resolves.toBeNull();

    expect(run).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
    expect(pgGetter).not.toHaveBeenCalled();
  });

  it("returns null when there is no binding", async () => {
    const factory = vi.fn<PostgresFactory>();
    setPostgresFactory(factory);
    await expect(withPostgres({}, async () => "ran")).resolves.toBeNull();
    expect(factory).not.toHaveBeenCalled();
  });

  it("opens one client, runs, and ends it", async () => {
    const { sql, end } = fakeSql();
    const factory = vi.fn<PostgresFactory>(() => sql);
    setPostgresFactory(factory);
    const { binding, read } = hyperdrive("postgres://hyperdrive.test/db");

    const result = await withPostgres(
      { PG: binding, POSTGRES_ENABLED: "true" },
      async (client) => {
        expect(client).toBe(sql);
        return 42;
      },
    );

    expect(result).toBe(42);
    expect(read).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenCalledWith("postgres://hyperdrive.test/db", {
      max: 1,
      prepare: true,
      fetch_types: false,
      connect_timeout: 3,
      connection: { application_name: "yap", statement_timeout: 2000 },
    });
    expect(end).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledWith({ timeout: 5 });
  });

  it("hands the close to waitUntil when given, and does not await it", async () => {
    const { sql, end } = fakeSql();
    let release: () => void = () => undefined;
    end.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    setPostgresFactory(() => sql);
    const waitUntil = vi.fn();

    await expect(
      withPostgres(enabled(), async () => "done", waitUntil),
    ).resolves.toBe("done");

    expect(end).toHaveBeenCalledWith({ timeout: 5 });
    expect(waitUntil).toHaveBeenCalledOnce();
    release();
    await waitUntil.mock.calls[0]?.[0];
  });

  it("awaits the close when there is no waitUntil", async () => {
    const { sql, end } = fakeSql();
    let closed = false;
    end.mockImplementation(async () => {
      closed = true;
    });
    setPostgresFactory(() => sql);
    await withPostgres(enabled(), async () => "done");
    expect(closed).toBe(true);
  });

  it("propagates errors from run and still ends the client", async () => {
    const { sql, end } = fakeSql();
    setPostgresFactory(() => sql);
    const failure = new Error("boom");

    await expect(
      withPostgres({ ...enabled() }, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(end).toHaveBeenCalledOnce();
  });

  it("does not let an end error mask the result", async () => {
    const { sql, end } = fakeSql();
    end.mockRejectedValue(new Error("close failed"));
    setPostgresFactory(() => sql);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      withPostgres({ ...enabled() }, async () => "ok"),
    ).resolves.toBe("ok");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("times the work as the pg segment of the request", async () => {
    const { sql } = fakeSql();
    setPostgresFactory(() => sql);
    const response = await serveWithTiming(
      new Request("https://example.test/api/ping"),
      async () => {
        await withPostgres({ ...enabled() }, async () => 1);
        return new Response("ok");
      },
    );
    expect(response.headers.get("Server-Timing")).toMatch(/pg;dur=/);
  });
});

describe("pgArray and parsePgTextArray", () => {
  it("builds literals that survive quotes, backslashes and NUL", () => {
    expect(pgArray(["a", 'b"c', "d\\e", "f\0g"])).toBe(
      '{"a","b\\"c","d\\\\e","fg"}',
    );
    expect(pgArray([1, 2])).toBe("{1,2}");
    expect(pgArray([])).toBe("{}");
  });

  it("parses array results and literals", () => {
    expect(parsePgTextArray(["a", "b"])).toEqual(["a", "b"]);
    expect(parsePgTextArray("{}")).toEqual([]);
    expect(parsePgTextArray("{abc,def}")).toEqual(["abc", "def"]);
    expect(parsePgTextArray('{"a b","c\\"d",e}')).toEqual(["a b", 'c"d', "e"]);
    expect(parsePgTextArray(null)).toEqual([]);
  });
});

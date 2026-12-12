import { afterEach, describe, expect, it, vi } from "vitest";

import { setPostgresFactory } from "@/server/postgres";
import { installFakePostgres } from "@/server/__tests__/fake-postgres";
import { fakeSearchD1 } from "@/server/__tests__/fake-search-d1";
import {
  SEARCH_BACKFILL_PAGE_SIZE,
  backfillSearchPage,
  claimSearchBackfill,
  getSearchGeneration,
  indexMessage,
  markSearchIndexDirty,
  purgeChannelsFromIndex,
  readSearchIndexStatus,
  releaseSearchBackfill,
  resetSearchGenerationCache,
  toIsoUtc,
} from "../message-search-index.service";

const fakeD1 = fakeSearchD1;

const message = {
  id: "m1",
  channel_id: "c1",
  author_id: "u1",
  content: "hello world",
  created_at: "2026-12-01T10:00:00.000Z",
  content_revision: 3,
};

const ON = { POSTGRES_ENABLED: "true" };

afterEach(() => {
  setPostgresFactory(null);
  resetSearchGenerationCache();
  vi.useRealTimers();
});

describe("toIsoUtc", () => {
  it("keeps ISO instants and reads zone-less values as UTC", () => {
    expect(toIsoUtc("2026-12-01T10:00:00.000Z")).toBe(
      "2026-12-01T10:00:00.000Z",
    );
    expect(toIsoUtc("2026-12-01T10:00:00Z")).toBe("2026-12-01T10:00:00.000Z");
    expect(toIsoUtc("2026-12-01 10:00:00")).toBe("2026-12-01T10:00:00.000Z");
    expect(toIsoUtc("2026-12-01T10:00:00")).toBe("2026-12-01T10:00:00.000Z");
    expect(toIsoUtc("2026-12-01T12:00:00+02:00")).toBe(
      "2026-12-01T10:00:00.000Z",
    );
  });

  it("answers null for a value that is not a date", () => {
    expect(toIsoUtc("yesterday")).toBeNull();
    expect(toIsoUtc("")).toBeNull();
  });
});

describe("indexMessage", () => {
  it("does nothing, not even a D1 read, when Postgres is off", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: message });

    for (const flag of [undefined, "false", "0", "off"]) {
      await indexMessage(
        { DB: d1.db, PG: pg.binding, POSTGRES_ENABLED: flag },
        "m1",
      );
    }

    expect(d1.calls).toHaveLength(0);
    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
  });

  it("reads the current D1 row and upserts it with the revision and tombstone guard", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: message });

    await indexMessage({ DB: d1.db, PG: pg.binding, ...ON }, "m1");

    expect(d1.calls).toEqual([
      {
        sql: expect.stringContaining(
          "SELECT id, channel_id, author_id, content, created_at, content_revision FROM messages WHERE id = ?",
        ),
        binds: ["m1"],
      },
    ]);
    expect(pg.statements).toHaveLength(1);
    const [statement] = pg.statements;
    expect(statement?.text).toContain("INSERT INTO yap_search.messages");
    expect(statement?.text).toContain("created_ts");
    expect(statement?.text).toContain("unnest(");
    expect(statement?.text).toContain("::timestamptz[]");
    expect(statement?.text).toMatch(
      /WHERE NOT yap_search\.messages\.deleted\s+AND yap_search\.messages\.revision <= excluded\.revision/,
    );
    expect(statement?.values).toEqual([
      '{"m1"}',
      '{"c1"}',
      '{"u1"}',
      '{"hello world"}',
      '{"2026-12-01T10:00:00.000Z"}',
      "{3}",
    ]);
    expect(pg.end).toHaveBeenCalledOnce();
  });

  it("writes D1's zone-less created_at as an ISO UTC instant", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({
      row: { ...message, created_at: "2026-12-01 10:00:00" },
    });
    await indexMessage({ DB: d1.db, PG: pg.binding, ...ON }, "m1");
    expect(pg.statements[0]?.values[4]).toBe('{"2026-12-01T10:00:00.000Z"}');
  });

  it("skips a row whose date is not a date", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: { ...message, created_at: "nope" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await indexMessage({ DB: d1.db, PG: pg.binding, ...ON }, "m1");
    expect(pg.statements).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("tombstones the message when it is gone from D1", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: null });

    await indexMessage({ DB: d1.db, PG: pg.binding, ...ON }, "m1");

    expect(pg.statements).toHaveLength(1);
    const [statement] = pg.statements;
    expect(statement?.text).not.toContain("DELETE");
    expect(statement?.text).toContain("INSERT INTO yap_search.messages");
    expect(statement?.text).toContain("true)");
    expect(statement?.text).toContain(
      "ON CONFLICT (id) DO UPDATE SET deleted = true, content = ''",
    );
    expect(statement?.values).toEqual(["m1"]);
  });

  it("keeps an emptied message as a normal row, not a tombstone", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: { ...message, content: "   " } });

    await indexMessage({ DB: d1.db, PG: pg.binding, ...ON }, "m1");

    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain("unnest(");
    expect(pg.statements[0]?.values[3]).toBe('{"   "}');
  });

  it("lets a Postgres error propagate so the queue retries", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("connection reset");
    });
    const d1 = fakeD1({ row: message });

    await expect(
      indexMessage({ DB: d1.db, PG: pg.binding, ...ON }, "m1"),
    ).rejects.toThrow("connection reset");
    expect(pg.end).toHaveBeenCalledOnce();
  });
});

describe("purgeChannelsFromIndex", () => {
  it("does nothing when Postgres is off or there are no ids", async () => {
    const pg = installFakePostgres();
    await purgeChannelsFromIndex({ PG: pg.binding }, ["c1"]);
    await purgeChannelsFromIndex({ PG: pg.binding, ...ON }, []);
    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
  });

  it("deletes the channels' rows with one statement", async () => {
    const pg = installFakePostgres();
    await purgeChannelsFromIndex({ PG: pg.binding, ...ON }, ["c1", "c2"]);
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain("DELETE FROM yap_search.messages");
    expect(pg.statements[0]?.text).toContain("channel_id = ANY(?::text[])");
    expect(pg.statements[0]?.values).toEqual(['{"c1","c2"}']);
    expect(pg.end).toHaveBeenCalledOnce();
  });

  it("lets a Postgres error propagate so the queue retries", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("connection reset");
    });
    await expect(
      purgeChannelsFromIndex({ PG: pg.binding, ...ON }, ["c1"]),
    ).rejects.toThrow("connection reset");
  });
});

describe("backfillSearchPage", () => {
  const page = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ...message,
      id: `m${String(i).padStart(4, "0")}`,
      created_at: `2026-12-01T10:00:${String(i % 60).padStart(2, "0")}.000Z`,
    }));

  it("does nothing when Postgres is off", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ rows: page(3) });

    const next = await backfillSearchPage(
      { DB: d1.db, PG: pg.binding },
      undefined,
      "5",
    );

    expect(next).toBeNull();
    expect(d1.calls).toHaveLength(0);
    expect(pg.factory).not.toHaveBeenCalled();
  });

  it("upserts a full page with one statement and returns the next cursor", async () => {
    const pg = installFakePostgres();
    const rows = page(SEARCH_BACKFILL_PAGE_SIZE);
    const d1 = fakeD1({ rows });

    const next = await backfillSearchPage(
      { DB: d1.db, PG: pg.binding, ...ON },
      undefined,
      "5",
    );

    const last = rows[rows.length - 1]!;
    expect(next).toEqual({ createdAt: last.created_at, id: last.id });
    expect(d1.calls[0]?.sql).toContain("ORDER BY created_at ASC, id ASC");
    expect(d1.calls[0]?.sql).not.toContain("created_at >");
    expect(d1.calls[0]?.binds).toEqual([SEARCH_BACKFILL_PAGE_SIZE]);
    // One statement: the page. The index is not marked complete yet, and the
    // lock stays.
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain("INSERT INTO yap_search.messages");
    expect(d1.calls).toHaveLength(1);
  });

  it("reads after the cursor with the index-friendly bound", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ rows: page(SEARCH_BACKFILL_PAGE_SIZE) });

    await backfillSearchPage(
      { DB: d1.db, PG: pg.binding, ...ON },
      { createdAt: "2026-12-01T09:00:00.000Z", id: "m-prev" },
      "5",
    );

    const sql = d1.calls[0]?.sql.replaceAll(/\s+/g, " ");
    expect(sql).toContain(
      "AND created_at >= ? AND (created_at > ? OR id > ?) ORDER BY created_at ASC, id ASC",
    );
    expect(d1.calls[0]?.binds).toEqual([
      "2026-12-01T09:00:00.000Z",
      "2026-12-01T09:00:00.000Z",
      "m-prev",
      SEARCH_BACKFILL_PAGE_SIZE,
    ]);
  });

  it("marks the index complete for the generation after a short page and releases the lock", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ rows: page(2) });

    const next = await backfillSearchPage(
      { DB: d1.db, PG: pg.binding, ...ON },
      undefined,
      "7",
    );

    expect(next).toBeNull();
    expect(pg.statements).toHaveLength(2);
    expect(pg.statements[0]?.text).toContain("INSERT INTO yap_search.messages");
    expect(pg.statements[1]?.text).toContain("INSERT INTO yap_search.state");
    expect(pg.statements[1]?.values).toEqual(["backfill_complete", "7"]);
    const release = d1.calls.at(-1);
    expect(release?.sql).toContain("SET value = ''");
    expect(release?.binds[1]).toBe("backfill_running_since");
  });

  it("marks the index complete when there is nothing to index", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ rows: [] });

    await backfillSearchPage(
      { DB: d1.db, PG: pg.binding, ...ON },
      undefined,
      "2",
    );

    expect(pg.statements.map((s) => s.text)).toEqual([
      expect.stringContaining("INSERT INTO yap_search.state"),
    ]);
  });

  it("propagates Postgres errors and keeps the lock", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("down");
    });
    const d1 = fakeD1({ rows: page(1) });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      backfillSearchPage({ DB: d1.db, PG: pg.binding, ...ON }, undefined, "1"),
    ).rejects.toThrow("down");
    expect(d1.calls).toHaveLength(1);
  });
});

describe("search generation", () => {
  it("bumps the generation in D1 only", async () => {
    const d1 = fakeD1();
    await markSearchIndexDirty(d1.db);
    expect(d1.generationBumps()).toHaveLength(1);
    expect(d1.calls[0]?.sql).toContain(
      "SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)",
    );
    expect(d1.calls[0]?.binds[1]).toBe("generation");
  });

  it("caches the generation for 15 s per isolate", async () => {
    const d1 = fakeD1({ state: { generation: "3" } });
    await expect(getSearchGeneration(d1.db, 1_000)).resolves.toBe("3");
    await expect(getSearchGeneration(d1.db, 15_999)).resolves.toBe("3");
    expect(d1.calls).toHaveLength(1);
    await getSearchGeneration(d1.db, 16_001);
    expect(d1.calls).toHaveLength(2);
  });

  it("forgets the cache when this isolate bumps the generation", async () => {
    const d1 = fakeD1({ state: { generation: "3" } });
    await getSearchGeneration(d1.db, 1_000);
    await markSearchIndexDirty(d1.db);
    await getSearchGeneration(d1.db, 2_000);
    expect(
      d1.calls.filter((call) => call.sql.startsWith("SELECT value")),
    ).toHaveLength(2);
  });
});

describe("backfill lock", () => {
  const now = new Date("2026-12-11T12:00:00.000Z");

  it("claims with one conditional update", async () => {
    const d1 = fakeD1({ changes: 1 });
    await expect(claimSearchBackfill(d1.db, false, now)).resolves.toBe(true);
    expect(d1.calls[0]?.sql).toContain(
      "WHERE key = ? AND (? = 1 OR value = '' OR value < ?)",
    );
    expect(d1.calls[0]?.binds).toEqual([
      now.toISOString(),
      now.toISOString(),
      "backfill_running_since",
      0,
      "2026-12-11T11:30:00.000Z",
    ]);
  });

  it("is refused while a fresh claim holds it", async () => {
    const d1 = fakeD1({ changes: 0 });
    await expect(claimSearchBackfill(d1.db, false, now)).resolves.toBe(false);
  });

  it("forces past a claim", async () => {
    const d1 = fakeD1({ changes: 1 });
    await expect(claimSearchBackfill(d1.db, true, now)).resolves.toBe(true);
    expect(d1.calls[0]?.binds[3]).toBe(1);
  });

  it("releases the lock", async () => {
    const d1 = fakeD1();
    await releaseSearchBackfill(d1.db);
    expect(d1.calls[0]?.sql).toContain("SET value = ''");
  });
});

describe("readSearchIndexStatus", () => {
  it("reads D1 and asks Postgres for the completed generation", async () => {
    const pg = installFakePostgres(() => [{ value: "6" }]);
    const d1 = fakeD1({
      state: {
        generation: "7",
        backfill_running_since: "2026-12-11T12:00:00.000Z",
      },
    });

    await expect(
      readSearchIndexStatus({ DB: d1.db, PG: pg.binding, ...ON }),
    ).resolves.toEqual({
      generation: "7",
      running_since: "2026-12-11T12:00:00.000Z",
      complete_generation: "6",
    });
    expect(pg.statements[0]?.text).toContain("FROM yap_search.state");
  });

  it("makes no Postgres call when it is off", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({
      state: { generation: "7", backfill_running_since: "" },
    });

    for (const flag of [undefined, "false"]) {
      await expect(
        readSearchIndexStatus({
          DB: d1.db,
          PG: pg.binding,
          POSTGRES_ENABLED: flag,
        }),
      ).resolves.toEqual({
        generation: "7",
        running_since: null,
        complete_generation: null,
      });
    }
    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
  });

  it("answers null when Postgres has no completed generation or fails", async () => {
    const d1 = fakeD1({
      state: { generation: "7", backfill_running_since: "" },
    });
    const none = installFakePostgres(() => []);
    await expect(
      readSearchIndexStatus({ DB: d1.db, PG: none.binding, ...ON }),
    ).resolves.toMatchObject({ complete_generation: null });

    const down = installFakePostgres(() => {
      throw new Error("pg down");
    });
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await expect(
      readSearchIndexStatus({ DB: d1.db, PG: down.binding, ...ON }),
    ).resolves.toMatchObject({ complete_generation: null });
    error.mockRestore();
  });
});

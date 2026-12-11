import { afterEach, describe, expect, it, vi } from "vitest";

import { setPostgresFactory } from "@/server/postgres";
import { installFakePostgres } from "@/server/__tests__/fake-postgres";
import {
  SEARCH_BACKFILL_PAGE_SIZE,
  backfillSearchPage,
  indexMessage,
} from "../message-search-index.service";

interface D1Call {
  sql: string;
  binds: unknown[];
}

/** A D1 whose reads return the given row / rows. */
function fakeD1(options: { row?: unknown; rows?: unknown[] }) {
  const calls: D1Call[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          calls.push({ sql, binds });
          return {
            first: async () => options.row ?? null,
            all: async () => ({ results: options.rows ?? [] }),
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, calls };
}

const message = {
  id: "m1",
  channel_id: "c1",
  author_id: "u1",
  content: "hello world",
  created_at: "2026-12-01T10:00:00.000Z",
  content_revision: 3,
};

afterEach(() => setPostgresFactory(null));

describe("indexMessage", () => {
  it("does nothing, not even a D1 read, when Postgres is off", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: message });

    await indexMessage(
      { DB: d1.db, PG: pg.binding, POSTGRES_ENABLED: "false" },
      "m1",
    );

    expect(d1.calls).toHaveLength(0);
    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
  });

  it("reads the current D1 row and upserts it with the revision guard", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: message });

    await indexMessage({ DB: d1.db, PG: pg.binding }, "m1");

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
    expect(statement?.text).toContain("unnest(");
    expect(statement?.text).toContain(
      "WHERE yap_search.messages.revision <= excluded.revision",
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

  it("deletes the index row when the message is gone from D1", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: null });

    await indexMessage({ DB: d1.db, PG: pg.binding }, "m1");

    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain(
      "DELETE FROM yap_search.messages WHERE id = ?",
    );
    expect(pg.statements[0]?.values).toEqual(["m1"]);
  });

  it("deletes the index row when the content is empty", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ row: { ...message, content: "   " } });

    await indexMessage({ DB: d1.db, PG: pg.binding }, "m1");

    expect(pg.statements.map((s) => s.text)).toEqual([
      expect.stringContaining("DELETE FROM yap_search.messages"),
    ]);
  });

  it("lets a Postgres error propagate so the queue retries", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("connection reset");
    });
    const d1 = fakeD1({ row: message });

    await expect(
      indexMessage({ DB: d1.db, PG: pg.binding }, "m1"),
    ).rejects.toThrow("connection reset");
    expect(pg.end).toHaveBeenCalledOnce();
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
      { DB: d1.db, PG: pg.binding, POSTGRES_ENABLED: "off" },
      undefined,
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
      { DB: d1.db, PG: pg.binding },
      undefined,
    );

    const last = rows[rows.length - 1]!;
    expect(next).toEqual({ createdAt: last.created_at, id: last.id });
    expect(d1.calls[0]?.sql).toContain("ORDER BY created_at ASC, id ASC");
    expect(d1.calls[0]?.sql).not.toContain("created_at >");
    expect(d1.calls[0]?.binds).toEqual([SEARCH_BACKFILL_PAGE_SIZE]);
    // One statement: the page. The index is not marked complete yet.
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain("INSERT INTO yap_search.messages");
  });

  it("reads after the cursor", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ rows: page(SEARCH_BACKFILL_PAGE_SIZE) });

    await backfillSearchPage(
      { DB: d1.db, PG: pg.binding },
      { createdAt: "2026-12-01T09:00:00.000Z", id: "m-prev" },
    );

    expect(d1.calls[0]?.sql).toContain(
      "created_at > ? OR (created_at = ? AND id > ?)",
    );
    expect(d1.calls[0]?.binds).toEqual([
      "2026-12-01T09:00:00.000Z",
      "2026-12-01T09:00:00.000Z",
      "m-prev",
      SEARCH_BACKFILL_PAGE_SIZE,
    ]);
  });

  it("marks the index complete after a short page, in a second statement", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ rows: page(2) });
    const finished = new Date("2026-12-11T12:00:00.000Z");

    const next = await backfillSearchPage(
      { DB: d1.db, PG: pg.binding },
      undefined,
      () => finished,
    );

    expect(next).toBeNull();
    expect(pg.statements).toHaveLength(2);
    expect(pg.statements[0]?.text).toContain("INSERT INTO yap_search.messages");
    expect(pg.statements[1]?.text).toContain("INSERT INTO yap_search.state");
    expect(pg.statements[1]?.values).toEqual([
      "backfill_complete",
      finished.toISOString(),
    ]);
  });

  it("marks the index complete when there is nothing to index", async () => {
    const pg = installFakePostgres();
    const d1 = fakeD1({ rows: [] });

    await backfillSearchPage({ DB: d1.db, PG: pg.binding }, undefined);

    expect(pg.statements.map((s) => s.text)).toEqual([
      expect.stringContaining("INSERT INTO yap_search.state"),
    ]);
  });

  it("propagates Postgres errors", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("down");
    });
    const d1 = fakeD1({ rows: page(1) });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      backfillSearchPage({ DB: d1.db, PG: pg.binding }, undefined),
    ).rejects.toThrow("down");
  });
});

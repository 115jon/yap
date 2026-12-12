import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SearchSort } from "@/lib/message-search";
import { setPostgresFactory } from "@/server/postgres";
import { installFakePostgres } from "@/server/__tests__/fake-postgres";
import { fakeSearchD1 } from "@/server/__tests__/fake-search-d1";
import type { TextSearchRequest } from "../message-search.service";
import { resetSearchGenerationCache } from "../message-search-index.service";
import {
  SEARCH_DEADLINE_MS,
  SEARCH_ORDER,
  allowsFuzzyMatch,
  prefixTsQuery,
  pgTextSearch,
  searchStatement,
  usesFuzzyMatch,
} from "../message-search-pg";

beforeEach(() => resetSearchGenerationCache());
afterEach(() => {
  setPostgresFactory(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const request = (over: Partial<TextSearchRequest> = {}): TextSearchRequest => ({
  channelIds: ["c1", "c2"],
  text: "hello world",
  authorIds: [],
  after: null,
  before: null,
  sort: "relevant",
  limit: 25,
  offset: 0,
  ...over,
});

const on = (pg: ReturnType<typeof installFakePostgres>) => ({
  PG: pg.binding,
  POSTGRES_ENABLED: "true",
});

describe("pgTextSearch", () => {
  it("answers null without touching Postgres or D1 when the flag is off", async () => {
    const pg = installFakePostgres();
    const d1 = fakeSearchD1();

    for (const flag of [undefined, "false", "0", "off"]) {
      await expect(
        pgTextSearch(
          { PG: pg.binding, POSTGRES_ENABLED: flag },
          d1.db,
        )(request()),
      ).resolves.toBeNull();
    }

    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
    expect(d1.calls).toHaveLength(0);
  });

  it("answers null when the index is not complete for the generation", async () => {
    const pg = installFakePostgres(() => [
      { ready: false, id: null, revision: null, total: null },
    ]);
    const d1 = fakeSearchD1({ state: { generation: "4" } });

    await expect(pgTextSearch(on(pg), d1.db)(request())).resolves.toBeNull();

    // The D1 generation is the ready check's parameter.
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.values[0]).toBe("4");
    expect(pg.statements[0]?.text).toContain(
      "key = 'backfill_complete' AND value = $1::text",
    );
  });

  it("answers null when the index was completed for another generation", async () => {
    // The fake answers like Postgres would: the stored generation (3) is not
    // the one passed in (4).
    const stored = "3";
    const pg = installFakePostgres((statement) => [
      {
        ready: statement.values[0] === stored,
        id: null,
        revision: null,
        total: null,
      },
    ]);
    const d1 = fakeSearchD1({ state: { generation: "4" } });
    await expect(pgTextSearch(on(pg), d1.db)(request())).resolves.toBeNull();
  });

  it("pages: returns the hits, their revisions and the total", async () => {
    const pg = installFakePostgres(() => [
      { ready: true, id: "m2", revision: 3, total: "42" },
      { ready: true, id: "m1", revision: "0", total: "42" },
    ]);
    const d1 = fakeSearchD1({ state: { generation: "7" } });

    const page = await pgTextSearch(
      on(pg),
      d1.db,
    )(request({ limit: 2, offset: 10 }));

    expect(page).toEqual({
      hits: [
        { id: "m2", revision: 3 },
        { id: "m1", revision: 0 },
      ],
      total: 42,
    });
    const [statement] = pg.statements;
    expect(statement?.text).toContain("count(*) OVER () AS total");
    expect(statement?.text).toContain("LIMIT $8::int OFFSET $9::int");
    expect(statement?.text).toContain("NOT m.deleted");
    expect(statement?.text).toContain("m.channel_id = ANY($2::text[])");
    expect(statement?.text).not.toContain("1000");
    expect(statement?.unsafeOptions).toEqual({ prepare: true });
    expect(statement?.values).toEqual([
      "7",
      '{"c1","c2"}',
      "hello world",
      true,
      null,
      null,
      null,
      2,
      10,
      "hello:* & world:*",
    ]);
  });

  it("answers an empty page for a ready index with no match", async () => {
    const pg = installFakePostgres(() => [
      { ready: true, id: null, revision: null, total: null },
    ]);
    const d1 = fakeSearchD1();
    await expect(pgTextSearch(on(pg), d1.db)(request())).resolves.toEqual({
      hits: [],
      total: 0,
    });
  });

  it("passes authors and the date window", async () => {
    const pg = installFakePostgres(() => [
      { ready: true, id: null, revision: null, total: null },
    ]);
    const d1 = fakeSearchD1();

    await pgTextSearch(
      on(pg),
      d1.db,
    )(
      request({
        authorIds: ["u1", "u2"],
        after: "2026-12-01T00:00:00.000Z",
        before: "2026-12-05T00:00:00.000Z",
      }),
    );

    const [statement] = pg.statements;
    expect(statement?.text).toContain(
      "($5::text[] IS NULL OR m.author_id = ANY($5::text[]))",
    );
    expect(statement?.text).toContain("m.created_ts >= $6::timestamptz");
    expect(statement?.text).toContain("m.created_ts < $7::timestamptz");
    expect(statement?.values.slice(4, 7)).toEqual([
      '{"u1","u2"}',
      "2026-12-01T00:00:00.000Z",
      "2026-12-05T00:00:00.000Z",
    ]);
  });

  it("lets a Postgres error propagate for the caller to fall back", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("pg down");
    });
    await expect(
      pgTextSearch(on(pg), fakeSearchD1().db)(request()),
    ).rejects.toThrow("pg down");
  });

  it("lets a D1 generation error propagate before any Postgres call", async () => {
    const pg = installFakePostgres();
    const d1 = fakeSearchD1({ state: {} });
    await expect(pgTextSearch(on(pg), d1.db)(request())).rejects.toThrow(
      "no generation row",
    );
    expect(pg.factory).not.toHaveBeenCalled();
  });

  it("uses the generation it is given and never reads D1", async () => {
    const pg = installFakePostgres(() => [
      { ready: true, id: null, revision: null, total: null },
    ]);
    const d1 = fakeSearchD1({ state: { generation: "2" } });

    await pgTextSearch(on(pg), d1.db, undefined, "5")(request());

    expect(pg.statements[0]?.values[0]).toBe("5");
    expect(d1.calls).toHaveLength(0);
  });

  it("reads the D1 generation once per 15 s", async () => {
    vi.useFakeTimers();
    const pg = installFakePostgres(() => [
      { ready: true, id: null, revision: null, total: null },
    ]);
    const d1 = fakeSearchD1({ state: { generation: "2" } });
    const search = pgTextSearch(on(pg), d1.db);
    const reads = () =>
      d1.calls.filter((call) => call.sql.includes("search_index_state"));

    await search(request());
    await search(request());
    expect(reads()).toHaveLength(1);

    vi.advanceTimersByTime(15_001);
    await search(request());
    expect(reads()).toHaveLength(2);
  });

  it("ends the client through waitUntil when given", async () => {
    const pg = installFakePostgres(() => [
      { ready: true, id: null, revision: null, total: null },
    ]);
    const waitUntil = vi.fn();
    await pgTextSearch(on(pg), fakeSearchD1().db, waitUntil)(request());
    expect(waitUntil).toHaveBeenCalledOnce();
    expect(pg.end).toHaveBeenCalledOnce();
  });

  describe("deadline", () => {
    it("rejects after 2.5 s and still ends the abandoned client", async () => {
      vi.useFakeTimers();
      const pg = installFakePostgres(() => []);
      // A statement that never answers.
      const hung = new Promise<never>(() => undefined);
      const client = (
        pg.factory as unknown as () => {
          unsafe: (...args: unknown[]) => unknown;
        }
      )();
      client.unsafe = () => hung;
      const waitUntil = vi.fn();

      const outcome = pgTextSearch(
        on(pg),
        fakeSearchD1().db,
        waitUntil,
      )(request()).then(
        () => "answered",
        (error: Error) => error.message,
      );

      await vi.advanceTimersByTimeAsync(SEARCH_DEADLINE_MS - 1);
      expect(pg.end).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      await expect(outcome).resolves.toContain("deadline");
      expect(pg.end).toHaveBeenCalledWith({ timeout: 5 });
      expect(waitUntil).toHaveBeenCalledOnce();
    });

    it("does not fire after a prompt answer", async () => {
      vi.useFakeTimers();
      const pg = installFakePostgres(() => [
        { ready: true, id: null, revision: null, total: null },
      ]);
      await pgTextSearch(on(pg), fakeSearchD1().db)(request());
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe("search statement sorts", () => {
  const cases: [SearchSort, string][] = [
    ["relevant", "score DESC, created_ts DESC, id DESC"],
    ["newest", "created_ts DESC, id DESC"],
    ["oldest", "created_ts ASC, id ASC"],
  ];

  it.each(cases)("%s orders by %s", (sort, order) => {
    expect(SEARCH_ORDER[sort]).toBe(order);
    const text = searchStatement(sort);
    // Ordered where the page is cut, and again over the joined result.
    expect(text).toContain(`ORDER BY ${order}\n      LIMIT`);
    expect(text.trimEnd()).toMatch(/ORDER BY hits\.\w+ (ASC|DESC)/);
    expect(text).toContain(
      `ORDER BY ${order.replaceAll(/\b(score|created_ts|id)\b/g, "hits.$1")}`,
    );
  });

  it("builds the sort into the statement sent", async () => {
    for (const [sort, order] of cases) {
      const pg = installFakePostgres(() => [
        { ready: true, id: null, revision: null, total: null },
      ]);
      await pgTextSearch(on(pg), fakeSearchD1().db)(request({ sort }));
      expect(pg.statements[0]?.text).toContain(`ORDER BY ${order}`);
      resetSearchGenerationCache();
    }
  });

  it("matches by tsquery, by prefix tsquery and by trigram only when asked", () => {
    const text = searchStatement("newest").replaceAll(/\s+/g, " ");
    expect(text).toContain("m.tsv @@ websearch_to_tsquery('simple', $3::text)");
    expect(text).toContain(
      "($10::text IS NOT NULL AND m.tsv @@ to_tsquery('simple', $10::text))",
    );
    expect(text).toContain("($4::boolean AND $3::text <% m.content)");
  });

  it("ranks by the prefix query when there is one", () => {
    expect(searchStatement("relevant").replaceAll(/\s+/g, " ")).toContain(
      "ts_rank_cd(m.tsv, COALESCE( to_tsquery('simple', $10::text), websearch_to_tsquery('simple', $3::text)))",
    );
  });
});

describe("prefixTsQuery", () => {
  it("leaves one-letter words out of the prefix query", () => {
    expect(prefixTsQuery("a")).toBeNull();
    expect(prefixTsQuery("a b 1")).toBeNull();
    expect(prefixTsQuery("a pizza")).toBe("pizza:*");
    expect(prefixTsQuery("go")).toBe("go:*");
  });
  it("turns each word into a prefix term", () => {
    expect(prefixTsQuery("piz")).toBe("piz:*");
    expect(prefixTsQuery("Pizza night")).toBe("pizza:* & night:*");
    expect(prefixTsQuery("re-deploy")).toBe("re:* & deploy:*");
    expect(prefixTsQuery("café 2026")).toBe("café:* & 2026:*");
  });

  it("is null for phrases and exclusions, which ask for exact matching", () => {
    expect(prefixTsQuery('"exact phrase"')).toBeNull();
    expect(prefixTsQuery("pizza -tonight")).toBeNull();
  });

  it("is null when there are no words", () => {
    expect(prefixTsQuery("")).toBeNull();
    expect(prefixTsQuery("  ")).toBeNull();
    expect(prefixTsQuery("!?...")).toBeNull();
  });

  it("never lets a tsquery operator through", () => {
    const query = prefixTsQuery("ab:* & bc | !cd <-> (de) 'ef' \\fg");
    expect(query).toBe("ab:* & bc:* & cd:* & de:* & ef:* & fg:*");
    expect(prefixTsQuery("xy:yz&za")).toBe("xy:* & yz:* & za:*");
    expect(prefixTsQuery(":&|!")).toBeNull();
  });

  it("is sent as the tenth parameter, null when absent", async () => {
    const param = async (text: string) => {
      const pg = installFakePostgres(() => [
        { ready: true, id: null, revision: null, total: null },
      ]);
      await pgTextSearch(on(pg), fakeSearchD1().db)(request({ text }));
      resetSearchGenerationCache();
      return pg.statements[0]?.values[9];
    };
    expect(await param("piz")).toBe("piz:*");
    expect(await param('"exact phrase"')).toBeNull();
  });
});

describe("fuzzy matching", () => {
  it("allows plain words, hyphenated words included", () => {
    expect(allowsFuzzyMatch("pizza tonight")).toBe(true);
    expect(allowsFuzzyMatch("re-deploy")).toBe(true);
  });

  it("refuses phrases and exclusions, which ask for exact matching", () => {
    expect(allowsFuzzyMatch('"pipeline is broken"')).toBe(false);
    expect(allowsFuzzyMatch("pizza -tonight")).toBe(false);
    expect(allowsFuzzyMatch("-pizza")).toBe(false);
  });

  it("needs three characters of trimmed text", () => {
    expect(usesFuzzyMatch("ab")).toBe(false);
    expect(usesFuzzyMatch("  ab  ")).toBe(false);
    expect(usesFuzzyMatch("abc")).toBe(true);
    expect(usesFuzzyMatch("  abc ")).toBe(true);
    expect(usesFuzzyMatch('"abc"')).toBe(false);
    expect(usesFuzzyMatch("abc -def")).toBe(false);
  });

  it("sends the fuzzy decision as a parameter", async () => {
    const fuzzyParam = async (text: string) => {
      const pg = installFakePostgres(() => [
        { ready: true, id: null, revision: null, total: null },
      ]);
      await pgTextSearch(on(pg), fakeSearchD1().db)(request({ text }));
      resetSearchGenerationCache();
      return pg.statements[0]?.values[3];
    };
    expect(await fuzzyParam("ab")).toBe(false);
    expect(await fuzzyParam("abc")).toBe(true);
    expect(await fuzzyParam('"abc def"')).toBe(false);
  });
});

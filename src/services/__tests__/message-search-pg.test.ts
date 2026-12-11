import { afterEach, describe, expect, it } from "vitest";

import { setPostgresFactory } from "@/server/postgres";
import { installFakePostgres } from "@/server/__tests__/fake-postgres";
import { allowsFuzzyMatch, pgTextCandidates } from "../message-search-pg";

afterEach(() => setPostgresFactory(null));

describe("pgTextCandidates", () => {
  it("answers null without touching Postgres when it is off", async () => {
    const pg = installFakePostgres();
    const candidates = pgTextCandidates({
      PG: pg.binding,
      POSTGRES_ENABLED: "false",
    });

    await expect(candidates(["c1"], "hello")).resolves.toBeNull();

    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
  });

  it("answers null while the index is not backfilled", async () => {
    const pg = installFakePostgres(() => [{ ready: false, ids: "{a,b}" }]);
    const candidates = pgTextCandidates({ PG: pg.binding });

    await expect(candidates(["c1"], "hello")).resolves.toBeNull();
    expect(pg.statements).toHaveLength(1);
  });

  it("runs one statement and returns the ranked ids", async () => {
    const pg = installFakePostgres(() => [{ ready: true, ids: "{m2,m1}" }]);
    const candidates = pgTextCandidates({ PG: pg.binding });

    await expect(candidates(["c1", "c2"], "hello world")).resolves.toEqual([
      "m2",
      "m1",
    ]);

    expect(pg.statements).toHaveLength(1);
    const [statement] = pg.statements;
    expect(statement?.text).toContain("yap_search.state");
    expect(statement?.text).toContain("yap_search.messages");
    expect(statement?.text).toContain("websearch_to_tsquery('simple'");
    expect(statement?.text).toContain("word_similarity(");
    expect(statement?.values).toContain('{"c1","c2"}');
    expect(statement?.values).toContain("hello world");
    expect(statement?.values).toContain(1000);
  });

  it("answers an empty list when the index has no match", async () => {
    const pg = installFakePostgres(() => [{ ready: true, ids: "{}" }]);
    await expect(
      pgTextCandidates({ PG: pg.binding })(["c1"], "zzz"),
    ).resolves.toEqual([]);
  });

  it("lets a Postgres error propagate for the caller to fall back", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("pg down");
    });
    await expect(
      pgTextCandidates({ PG: pg.binding })(["c1"], "hello"),
    ).rejects.toThrow("pg down");
  });
});

describe("allowsFuzzyMatch", () => {
  it("allows plain words, hyphenated words included", () => {
    expect(allowsFuzzyMatch("pizza tonight")).toBe(true);
    expect(allowsFuzzyMatch("re-deploy")).toBe(true);
  });

  it("refuses phrases and exclusions, which ask for exact matching", () => {
    expect(allowsFuzzyMatch('"pipeline is broken"')).toBe(false);
    expect(allowsFuzzyMatch("pizza -tonight")).toBe(false);
    expect(allowsFuzzyMatch("-pizza")).toBe(false);
  });
});

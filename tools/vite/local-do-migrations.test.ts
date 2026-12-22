import path from "node:path";
import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";

import { LOCAL_DO_MIGRATIONS } from "./local-do-migrations";

describe("local Durable Object migrations", () => {
  it("creates each bound class exactly once", () => {
    const config = unstable_readConfig(
      { config: path.resolve(import.meta.dirname, "../../wrangler.toml") },
      { hideWarnings: true },
    );
    const created = [...config.migrations, ...LOCAL_DO_MIGRATIONS].flatMap(
      (migration) => migration.new_sqlite_classes ?? [],
    );
    const bound = config.durable_objects.bindings.map(
      (binding) => binding.class_name,
    );

    expect(bound.length).toBeGreaterThan(0);
    expect(
      bound.map((name) => [name, created.filter((c) => c === name).length]),
    ).toEqual(bound.map((name) => [name, 1]));
  });
});

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CARRIED_ASSETS_PREFIX,
  assetContentType,
  isCarriableName,
  parseIndex,
  syncCarriedAssets,
} from "../../scripts/lib/carry-assets.mjs";
import { wranglerStore } from "../../scripts/lib/wrangler-store.mjs";
import {
  CARRIED_ASSETS_PREFIX as WORKER_PREFIX,
  carriedAssetName,
} from "../server/carried-assets";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 12);

let work: string;
let dist: string;

beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), "carry-assets-"));
  dist = path.join(work, "dist", "client");
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

/** Replace dist/client with a build that has exactly these files. */
function build(
  files: Record<string, string>,
  extra: Record<string, string> = {},
) {
  rmSync(path.join(work, "dist"), { recursive: true, force: true });
  mkdirSync(path.join(dist, "assets"), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(dist, "assets", name), text);
  }
  for (const [name, text] of Object.entries(extra)) {
    writeFileSync(path.join(dist, name), text);
  }
}

/** The object store, in memory. `fail` makes chosen operations throw. */
function memoryStore() {
  const objects = new Map<string, string>();
  let index: string | null = null;
  const fail = {
    read: false,
    put: new Set<string>(),
    delete: new Set<string>(),
  };
  const calls = { put: [] as string[], delete: [] as string[] };
  return {
    objects,
    fail,
    calls,
    get index() {
      return index;
    },
    set index(text: string | null) {
      index = text;
    },
    async readIndex() {
      if (fail.read) throw new Error("network down");
      return index;
    },
    async put(name: string, file: string) {
      calls.put.push(name);
      if (fail.put.has(name)) throw new Error("upload refused");
      objects.set(name, readFileSync(file, "utf8"));
    },
    async delete(name: string) {
      calls.delete.push(name);
      if (fail.delete.has(name)) throw new Error("delete refused");
      objects.delete(name);
    },
    async writeIndex(text: string) {
      index = text;
    },
  };
}

type Store = ReturnType<typeof memoryStore>;

function sync(
  store: Store,
  id: string,
  at: number,
  options: { keepBuilds?: number; keepDays?: number } = {},
) {
  return syncCarriedAssets({
    distDir: dist,
    store,
    buildId: id,
    now: new Date(at),
    ...options,
  });
}

const stored = (store: Store) => [...store.objects.keys()].sort();
const indexed = (store: Store) =>
  Object.keys(parseIndex(store.index).index.files).sort();

describe("isCarriableName", () => {
  it("accepts hashed files and rejects everything else", () => {
    expect(isCarriableName("main-Dki8OQg4.js")).toBe(true);
    expect(isCarriableName("share._token-Dki8OQg4.js")).toBe(true);
    expect(isCarriableName("font-a_b-c123.woff2")).toBe(true);
    expect(isCarriableName("index.html")).toBe(false);
    expect(isCarriableName("page-Dki8OQg4.html")).toBe(false);
    expect(isCarriableName("worker-entry.js")).toBe(false);
    expect(isCarriableName("../main-Dki8OQg4.js")).toBe(false);
    expect(isCarriableName("sub/main-Dki8OQg4.js")).toBe(false);
    expect(isCarriableName("..")).toBe(false);
  });

  it("matches what the Worker looks up, under the same keys", () => {
    expect(WORKER_PREFIX).toBe(CARRIED_ASSETS_PREFIX);
    for (const name of [
      "main-Dki8OQg4.js",
      "font-a_b-c123.woff2",
      "page-Dki8OQg4.html",
      "worker-entry.js",
      "..",
    ]) {
      expect(carriedAssetName(`/assets/${name}`) !== null).toBe(
        isCarriableName(name),
      );
    }
    expect(carriedAssetName("/assets/sub/main-Dki8OQg4.js")).toBeNull();
  });

  it("names a content type for each stored file", () => {
    expect(assetContentType("main-Dki8OQg4.js")).toMatch(/^text\/javascript/);
    expect(assetContentType("app-Dki8OQg4.css")).toMatch(/^text\/css/);
    expect(assetContentType("font-Dki8OQg4.woff2")).toBe("font/woff2");
    expect(assetContentType("x-Dki8OQg4.bin")).toBe("application/octet-stream");
  });
});

describe("syncCarriedAssets", () => {
  it("starts from an empty store and stores the build's hashed files", async () => {
    build(
      { "a-AAAAAAAA.js": "a1", "plain.js": "p" },
      { "index.html": "<html>" },
    );
    const store = memoryStore();
    const result = await sync(store, "1", T0);

    expect(result.uploaded).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(stored(store)).toEqual(["a-AAAAAAAA.js"]);
    expect(parseIndex(store.index).index.files["a-AAAAAAAA.js"]).toMatchObject({
      build: "1",
      lastBuild: "1",
      firstSeen: new Date(T0).toISOString(),
    });
  });

  it("uploads only files the store does not have", async () => {
    const store = memoryStore();
    build({ "a-AAAAAAAA.js": "a1", "keep-KKKKKKKK.js": "k" });
    await sync(store, "1", T0);
    store.calls.put.length = 0;

    build({ "b-BBBBBBBB.js": "b1", "keep-KKKKKKKK.js": "k" });
    const result = await sync(store, "2", T0 + DAY);

    expect(store.calls.put).toEqual(["b-BBBBBBBB.js"]);
    expect(result.uploaded).toBe(1);
    expect(stored(store)).toEqual([
      "a-AAAAAAAA.js",
      "b-BBBBBBBB.js",
      "keep-KKKKKKKK.js",
    ]);
    expect(
      parseIndex(store.index).index.files["keep-KKKKKKKK.js"],
    ).toMatchObject({ build: "1", lastBuild: "2" });
  });

  it("keeps the last 5 builds or 7 days, whichever keeps more", async () => {
    const store = memoryStore();
    build({ "old-OOOOOOOO.js": "o" });
    await sync(store, "0", T0);
    // Five more builds within a day: "0" leaves the last 5 but is recent.
    for (let i = 1; i <= 5; i++) {
      build({ [`b${i}-BBBBBBB${i}.js`]: String(i) });
      await sync(store, String(i), T0 + i * 1000);
    }
    expect(stored(store)).toContain("old-OOOOOOOO.js");

    // Eight days on: only the last 5 builds remain.
    build({ "new-NNNNNNNN.js": "n" });
    const result = await sync(store, "6", T0 + 8 * DAY);
    expect(result.pruned).toBe(2);
    expect(stored(store)).toEqual([
      "b2-BBBBBBB2.js",
      "b3-BBBBBBB3.js",
      "b4-BBBBBBB4.js",
      "b5-BBBBBBB5.js",
      "new-NNNNNNNN.js",
    ]);
    expect(indexed(store)).toEqual(stored(store));
    expect(parseIndex(store.index).index.builds.map((b) => b.id)).toEqual([
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
  });

  it("keeps old builds for 7 days even past 5 builds", async () => {
    const store = memoryStore();
    build({ "old-OOOOOOOO.js": "o" });
    await sync(store, "0", T0);
    for (let i = 1; i <= 6; i++) {
      build({ [`b${i}-BBBBBBB${i}.js`]: String(i) });
      await sync(store, String(i), T0 + 6 * DAY + i);
    }
    expect(stored(store)).toContain("old-OOOOOOOO.js");
  });

  it("leaves a failed upload out of the index so the next run retries it", async () => {
    const store = memoryStore();
    build({ "a-AAAAAAAA.js": "a", "b-BBBBBBBB.js": "b" });
    store.fail.put.add("b-BBBBBBBB.js");
    const result = await sync(store, "1", T0);

    expect(result.warnings).toEqual([
      "Could not store b-BBBBBBBB.js: upload refused",
    ]);
    expect(indexed(store)).toEqual(["a-AAAAAAAA.js"]);

    store.fail.put.clear();
    store.calls.put.length = 0;
    await sync(store, "2", T0 + 1000);
    expect(store.calls.put).toEqual(["b-BBBBBBBB.js"]);
    expect(indexed(store)).toEqual(["a-AAAAAAAA.js", "b-BBBBBBBB.js"]);
  });

  it("keeps a file whose delete failed in the index, to prune it again", async () => {
    const store = memoryStore();
    build({ "old-OOOOOOOO.js": "o" });
    await sync(store, "0", T0);
    build({ "new-NNNNNNNN.js": "n" });
    store.fail.delete.add("old-OOOOOOOO.js");
    const first = await sync(store, "1", T0 + 8 * DAY, { keepBuilds: 1 });
    expect(first.warnings[0]).toMatch(/Could not prune old-OOOOOOOO\.js/);
    expect(indexed(store)).toContain("old-OOOOOOOO.js");

    store.fail.delete.clear();
    await sync(store, "2", T0 + 9 * DAY, { keepBuilds: 1 });
    expect(stored(store)).toEqual(["new-NNNNNNNN.js"]);
    expect(indexed(store)).toEqual(["new-NNNNNNNN.js"]);
  });

  it("writes the index before pruning, and prunes nothing when that fails", async () => {
    const store = memoryStore();
    build({ "old-OOOOOOOO.js": "o" });
    await sync(store, "0", T0);
    build({ "new-NNNNNNNN.js": "n" });
    const order: string[] = [];
    const write = store.writeIndex.bind(store);
    const remove = store.delete.bind(store);
    store.writeIndex = async (text: string) => {
      order.push("index");
      await write(text);
    };
    store.delete = async (name: string) => {
      order.push(`delete ${name}`);
      await remove(name);
    };
    await sync(store, "1", T0 + 8 * DAY, { keepBuilds: 1 });
    expect(order).toEqual(["index", "delete old-OOOOOOOO.js"]);

    build({ "newer-MMMMMMMM.js": "m" });
    const before = store.index;
    store.writeIndex = async () => {
      throw new Error("index write refused");
    };
    await expect(
      sync(store, "2", T0 + 20 * DAY, { keepBuilds: 1 }),
    ).rejects.toThrow("index write refused");
    expect(store.index).toBe(before);
    expect(stored(store)).toContain("new-NNNNNNNN.js");
  });

  it("treats an unreadable index as an empty store", async () => {
    const store = memoryStore();
    store.index = "{ not json";
    build({ "a-AAAAAAAA.js": "a1" });
    const result = await sync(store, "1", T0);
    expect(result.warnings[0]).toMatch(/Ignoring the carried asset index/);
    expect(stored(store)).toEqual(["a-AAAAAAAA.js"]);
  });

  it("leaves the store alone when its index cannot be read", async () => {
    const store = memoryStore();
    build({ "a-AAAAAAAA.js": "a1" });
    await sync(store, "1", T0);
    const before = store.index;
    store.fail.read = true;
    build({ "b-BBBBBBBB.js": "b1" });

    await expect(
      sync(store, "2", T0 + 8 * DAY, { keepBuilds: 1 }),
    ).rejects.toThrow("network down");
    expect(store.index).toBe(before);
    expect(stored(store)).toEqual(["a-AAAAAAAA.js"]);
  });
});

/** `count` hashed chunk files, named so their order is stable. */
function chunks(count: number): Record<string, string> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `chunk${i}-${String(i).padStart(8, "0")}.js`,
      `export const n = ${i};`,
    ]),
  );
}

describe("a run that is cut short", () => {
  it("leaves an index the next run continues from", async () => {
    build(chunks(60));
    const store = memoryStore();
    const put = store.put.bind(store);
    // The step's time limit: after 50 uploads nothing more ever finishes.
    store.put = (name: string, file: string) =>
      store.calls.put.length >= 50
        ? new Promise<void>(() => {})
        : put(name, file);
    void syncCarriedAssets({
      distDir: dist,
      store,
      buildId: "build-1",
      now: new Date(T0),
      checkpointEvery: 25,
    });
    await vi.waitFor(() => expect(indexed(store)).toHaveLength(50));
    expect(stored(store)).toHaveLength(50);
    // The files it lists name this build, so the index lists the build too.
    expect(
      parseIndex(store.index).index.builds.map((build) => build.id),
    ).toEqual(["build-1"]);

    store.put = put;
    store.calls.put.length = 0;
    const result = await sync(store, "build-1", T0 + 60_000);
    expect(result.uploaded).toBe(10);
    expect(store.calls.put).toHaveLength(10);
    expect(indexed(store)).toHaveLength(60);
    expect(stored(store)).toHaveLength(60);
  });
});

describe("the store over the wrangler CLI", () => {
  it("tries a failed upload twice more", async () => {
    build({ "a-AAAAAAAA.js": "a", "b-BBBBBBBB.js": "b" });
    const attempts = new Map<string, number>();
    const run = async (args: string[]) => {
      if (args[0] === "get") {
        return { ok: false, output: "The specified key does not exist." };
      }
      const key = args[1] ?? "";
      const n = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, n);
      if (key.endsWith("a-AAAAAAAA.js") && n < 3) {
        return { ok: false, output: "flaky network" };
      }
      if (key.endsWith("b-BBBBBBBB.js")) {
        return { ok: false, output: "upload refused" };
      }
      return { ok: true, output: "" };
    };
    const waits: number[] = [];
    const result = await syncCarriedAssets({
      distDir: dist,
      store: wranglerStore("carried", run, async (ms) => {
        waits.push(ms);
      }),
      buildId: "build-1",
      now: new Date(T0),
    });
    // 1 s before the second try and 3 s before the third, for each file.
    expect(waits.sort((x, y) => x - y)).toEqual([1_000, 1_000, 3_000, 3_000]);
    expect(attempts.get("carried/assets/a-AAAAAAAA.js")).toBe(3);
    expect(attempts.get("carried/assets/b-BBBBBBBB.js")).toBe(3);
    expect(result.uploaded).toBe(1);
    expect(result.warnings).toEqual([
      "Could not store b-BBBBBBBB.js: upload refused",
    ]);
  });

  it("runs uploads 8 at once", async () => {
    build(chunks(20));
    let inFlight = 0;
    let peak = 0;
    const puts: string[][] = [];
    const run = async (args: string[]) => {
      if (args[0] === "get") {
        return { ok: false, output: "The specified key does not exist." };
      }
      const asset = args[0] === "put" && args[1]?.includes("/assets/");
      if (asset) {
        puts.push(args);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (asset) inFlight -= 1;
      return { ok: true, output: "" };
    };
    const result = await syncCarriedAssets({
      distDir: dist,
      store: wranglerStore("carried", run),
      buildId: "build-1",
      now: new Date(T0),
    });
    expect(result.uploaded).toBe(20);
    expect(peak).toBe(8);
    expect(puts[0]).toEqual(
      expect.arrayContaining([
        "carried/assets/chunk0-00000000.js",
        "--content-type",
        "--cache-control",
        "public, max-age=31536000, immutable",
      ]),
    );
  });
});

/** The workflow step that runs scripts/store-carried-assets.mjs. */
function storeStep(): string {
  const workflow = readFileSync(
    new URL("../../.github/workflows/deploy-web.yml", import.meta.url),
    "utf8",
  );
  const start = workflow.indexOf(
    "- name: Store this build's assets for later deploys",
  );
  const end = workflow.indexOf("\n      - name:", start + 1);
  return workflow.slice(start, end === -1 ? undefined : end);
}

describe("the deploy step", () => {
  it("counts builds by the deployed commit, so reruns do not use up the kept builds", () => {
    // The checked-out commit: github.sha is the default branch's tip for a
    // workflow_run, and the manual run's ref may name another commit.
    expect(storeStep()).toMatch(
      /^\s+BUILD_ID: \$\{\{ steps\.commit\.outputs\.sha \}\}$/m,
    );
    const workflow = readFileSync(
      new URL("../../.github/workflows/deploy-web.yml", import.meta.url),
      "utf8",
    );
    expect(workflow).toMatch(
      /id: commit\r?\n[\s\S]*?sha="\$\(git rev-parse HEAD\)"/,
    );
  });

  it("can never hold up or fail the deploy", () => {
    const step = storeStep();
    expect(step).toMatch(/^\s+timeout-minutes: \d+$/m);
    expect(step).toMatch(/^\s+continue-on-error: true$/m);
  });
});

describe("moving off the Actions cache", () => {
  /** The old cache store: index.json and assets/, as the old merge kept it. */
  function earlierStore(
    files: Record<string, { text: string; lastSeen: number; onDisk?: boolean }>,
  ) {
    const dir = path.join(work, ".asset-carry");
    mkdirSync(path.join(dir, "assets"), { recursive: true });
    const index = {
      version: 1,
      builds: [{ id: "old-run-1", at: new Date(T0 - DAY).toISOString() }],
      files: Object.fromEntries(
        Object.entries(files).map(([name, file]) => {
          if (file.onDisk !== false) {
            writeFileSync(path.join(dir, "assets", name), file.text);
          }
          const seen = new Date(file.lastSeen).toISOString();
          return [
            name,
            {
              firstSeen: seen,
              build: "old-run-1",
              lastSeen: seen,
              lastBuild: "old-run-1",
            },
          ];
        }),
      ),
    };
    writeFileSync(path.join(dir, "index.json"), JSON.stringify(index));
    return dir;
  }

  it("stores the cached builds' files the store lacks, with their history", async () => {
    const earlierDir = earlierStore({
      "prev-PPPPPPPP.js": { text: "prev", lastSeen: T0 - DAY },
      "shared-SSSSSSSS.js": { text: "old copy", lastSeen: T0 - DAY },
      "stale-TTTTTTTT.js": { text: "stale", lastSeen: T0 - 10 * DAY },
      "gone-GGGGGGGG.js": { text: "", lastSeen: T0 - DAY, onDisk: false },
    });
    build({ "shared-SSSSSSSS.js": "build copy", "new-NNNNNNNN.js": "new" });
    const store = memoryStore();
    const result = await syncCarriedAssets({
      distDir: dist,
      store,
      buildId: "abc123",
      now: new Date(T0),
      earlierDir,
    });

    expect(stored(store)).toEqual([
      "new-NNNNNNNN.js",
      "prev-PPPPPPPP.js",
      "shared-SSSSSSSS.js",
    ]);
    // A file the build has comes from the build.
    expect(store.objects.get("shared-SSSSSSSS.js")).toBe("build copy");
    expect(result.uploaded).toBe(3);
    const { index } = parseIndex(store.index);
    expect(index.files["prev-PPPPPPPP.js"]).toMatchObject({
      build: "old-run-1",
      lastBuild: "old-run-1",
      lastSeen: new Date(T0 - DAY).toISOString(),
    });
    // The cache's builds do not count among the kept builds.
    expect(index.builds.map((b) => b.id)).toEqual(["abc123"]);
    expect(store.calls.delete).toEqual([]);

    // Taken once: the next run finds them in the store.
    store.calls.put.length = 0;
    await syncCarriedAssets({
      distDir: dist,
      store,
      buildId: "def456",
      now: new Date(T0 + DAY),
      earlierDir,
    });
    expect(store.calls.put).toEqual([]);

    // And they go once they are past the retention.
    await syncCarriedAssets({
      distDir: dist,
      store,
      buildId: "ghi789",
      now: new Date(T0 + 7 * DAY),
      earlierDir,
    });
    expect(stored(store)).not.toContain("prev-PPPPPPPP.js");
    expect(store.calls.put).toEqual([]);

    // Without a cached store it goes on with the build alone.
    const fresh = memoryStore();
    const alone = await syncCarriedAssets({
      distDir: dist,
      store: fresh,
      buildId: "abc123",
      now: new Date(T0),
      earlierDir: path.join(work, "missing"),
    });
    expect(alone.uploaded).toBe(2);
    expect(alone.warnings).toEqual([]);
  });

  it("is wired into the deploy until the store has its own 5 builds", () => {
    const step = storeStep();
    expect(step).toContain("--earlier .asset-carry");
    const workflow = readFileSync(
      new URL("../../.github/workflows/deploy-web.yml", import.meta.url),
      "utf8",
    );
    expect(workflow.indexOf("uses: actions/cache/restore@")).toBeGreaterThan(
      -1,
    );
    expect(workflow.indexOf("uses: actions/cache/restore@")).toBeLessThan(
      workflow.indexOf("- name: Store this build's assets for later deploys"),
    );
    expect(workflow).not.toMatch(/uses: actions\/cache@/);
  });
});

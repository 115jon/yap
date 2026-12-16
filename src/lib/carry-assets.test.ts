import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CARRIED_ASSETS_PREFIX,
  assetContentType,
  isCarriableName,
  parseIndex,
  syncCarriedAssets,
} from "../../scripts/lib/carry-assets.mjs";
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

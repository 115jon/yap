import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  isCarriableName,
  mergePreviousAssets,
  readIndex,
} from "../../scripts/lib/carry-assets.mjs";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 12);

let work: string;
let dist: string;
let store: string;

beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), "carry-assets-"));
  dist = path.join(work, "dist", "client");
  store = path.join(work, "store");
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

function merge(
  id: string,
  at: number,
  options: Partial<Parameters<typeof mergePreviousAssets>[0]> = {},
) {
  return mergePreviousAssets({
    distDir: dist,
    storeDir: store,
    buildId: id,
    now: new Date(at),
    ...options,
  });
}

const assets = () => readdirSync(path.join(dist, "assets")).sort();
const stored = () => readdirSync(path.join(store, "assets")).sort();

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
});

describe("mergePreviousAssets", () => {
  it("starts from a missing store and stores the build's files", () => {
    build({ "a-AAAAAAAA.js": "a1" });
    const result = merge("1", T0);

    expect(result.copied).toBe(0);
    expect(result.added).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(stored()).toEqual(["a-AAAAAAAA.js"]);
    expect(readIndex(store).index.files["a-AAAAAAAA.js"]).toMatchObject({
      build: "1",
      lastBuild: "1",
      firstSeen: new Date(T0).toISOString(),
    });
  });

  it("treats an unreadable index as an empty store", () => {
    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, "index.json"), "{ not json");
    build({ "a-AAAAAAAA.js": "a1" });

    const result = merge("1", T0);

    expect(result.warnings[0]).toMatch(/Ignoring the carried asset index/);
    expect(stored()).toEqual(["a-AAAAAAAA.js"]);
  });

  it("adds a file from an earlier build to the new build", () => {
    build({ "a-AAAAAAAA.js": "a1", "keep-KKKKKKKK.js": "k" });
    merge("1", T0);

    build({ "b-BBBBBBBB.js": "b1", "keep-KKKKKKKK.js": "k" });
    const result = merge("2", T0 + DAY);

    expect(result.copied).toBe(1);
    expect(assets()).toEqual([
      "a-AAAAAAAA.js",
      "b-BBBBBBBB.js",
      "keep-KKKKKKKK.js",
    ]);
    expect(
      readFileSync(path.join(dist, "assets", "a-AAAAAAAA.js"), "utf8"),
    ).toBe("a1");
  });

  it("never overwrites a file the current build has", () => {
    build({ "a-AAAAAAAA.js": "old" });
    merge("1", T0);

    build({ "a-AAAAAAAA.js": "current" });
    const result = merge("2", T0 + DAY);

    expect(result.copied).toBe(0);
    expect(
      readFileSync(path.join(dist, "assets", "a-AAAAAAAA.js"), "utf8"),
    ).toBe("current");
    expect(
      readFileSync(path.join(store, "assets", "a-AAAAAAAA.js"), "utf8"),
    ).toBe("old");
  });

  it("carries only hashed files from assets, never HTML or other files", () => {
    build(
      { "a-AAAAAAAA.js": "a1", "page-HHHHHHHH.html": "<html>" },
      { "index.html": "<html>", "manifest.webmanifest": "{}" },
    );
    writeFileSync(path.join(dist, "assets", "unhashed.js"), "x");
    merge("1", T0);
    expect(stored()).toEqual(["a-AAAAAAAA.js"]);

    // A planted index entry for a name that is not a hashed file is ignored,
    // and so is a file in the store that the index does not list.
    const index = readIndex(store).index;
    const seen = new Date(T0).toISOString();
    writeFileSync(
      path.join(store, "index.json"),
      JSON.stringify({
        ...index,
        files: {
          ...index.files,
          "index.html": {
            firstSeen: seen,
            build: "1",
            lastSeen: seen,
            lastBuild: "1",
          },
        },
      }),
    );
    writeFileSync(path.join(store, "assets", "index.html"), "<html>");
    writeFileSync(path.join(store, "assets", "stray-SSSSSSSS.js"), "s");

    build({ "b-BBBBBBBB.js": "b1" });
    merge("2", T0 + DAY);

    expect(assets()).toEqual(["a-AAAAAAAA.js", "b-BBBBBBBB.js"]);
    expect(stored()).toEqual(["a-AAAAAAAA.js", "b-BBBBBBBB.js"]);
  });

  it("prunes files that left the last N builds and are older than the age", () => {
    // One build per 10 days, so age never keeps an earlier build's files.
    for (let n = 1; n <= 4; n += 1) {
      build({ [`f${n}-${String(n).repeat(8)}.js`]: `f${n}` });
      merge(String(n), T0 + n * 10 * DAY, { keepBuilds: 2 });
    }

    // Files of builds 3 and 4 remain; build 5 will be carried too.
    expect(stored()).toEqual(["f3-33333333.js", "f4-44444444.js"]);
    expect(readIndex(store).index.builds.map((b) => b.id)).toEqual(["3", "4"]);

    build({ "f5-55555555.js": "f5" });
    merge("5", T0 + 50 * DAY, { keepBuilds: 2 });
    expect(stored()).toEqual(["f4-44444444.js", "f5-55555555.js"]);
    expect(assets()).toEqual(["f4-44444444.js", "f5-55555555.js"]);
  });

  it("keeps files newer than the age even when their build is out of count", () => {
    build({ "old-OOOOOOOO.js": "o" });
    merge("1", T0);
    build({ "mid-MMMMMMMM.js": "m" });
    merge("2", T0 + DAY);
    build({ "new-NNNNNNNN.js": "n" });
    merge("3", T0 + 2 * DAY, { keepBuilds: 1, keepDays: 7 });

    expect(stored()).toEqual([
      "mid-MMMMMMMM.js",
      "new-NNNNNNNN.js",
      "old-OOOOOOOO.js",
    ]);

    // Eight days on, the first two files were last shipped more than a week
    // ago and are out of the last build; the third was last shipped six days
    // ago.
    build({ "next-XXXXXXXX.js": "x" });
    merge("4", T0 + 8 * DAY, { keepBuilds: 1, keepDays: 7 });

    expect(stored()).toEqual(["new-NNNNNNNN.js", "next-XXXXXXXX.js"]);
    expect(assets()).toEqual(["new-NNNNNNNN.js", "next-XXXXXXXX.js"]);
  });

  it("keeps a file by the build it was last shipped in, not the first", () => {
    // `shared` ships in builds 1 to 3 and then goes away.
    for (const id of ["1", "2", "3"]) {
      build({ "shared-SSSSSSSS.js": "s" });
      merge(id, T0 + Number(id) * 30 * DAY, { keepBuilds: 2, keepDays: 1 });
    }
    build({ "next-NNNNNNNN.js": "n" });
    merge("4", T0 + 4 * 30 * DAY, { keepBuilds: 2, keepDays: 1 });

    // Build 3 is one of the last two builds, so build 4's HTML cannot 404 on
    // anything build 3 served.
    expect(assets()).toEqual(["next-NNNNNNNN.js", "shared-SSSSSSSS.js"]);
  });

  it("skips the oldest carried files when the file limit would be exceeded", () => {
    build({ "a-AAAAAAAA.js": "a" });
    merge("1", T0);
    build({ "b-BBBBBBBB.js": "b" });
    merge("2", T0 + DAY);
    build({ "c-CCCCCCCC.js": "c" }, { "favicon.ico": "i" });

    // The build has 2 files; room for 1 more means only the newest earlier
    // file (b) is carried.
    const result = merge("3", T0 + 2 * DAY, { maxFiles: 3 });

    expect(assets()).toEqual(["b-BBBBBBBB.js", "c-CCCCCCCC.js"]);
    expect(result.skippedForLimits).toBe(1);
    expect(result.warnings.join(" ")).toMatch(/oldest builds first/);
  });

  it("skips a carried file larger than the file size limit", () => {
    build({ "big-BBBBBBBB.js": "x".repeat(100) });
    merge("1", T0);
    build({ "a-AAAAAAAA.js": "a" });
    const result = merge("2", T0 + DAY, { maxFileBytes: 50 });

    expect(assets()).toEqual(["a-AAAAAAAA.js"]);
    expect(result.skippedForLimits).toBe(1);
  });

  it("is idempotent when the same build runs twice", () => {
    build({ "a-AAAAAAAA.js": "a" });
    merge("1", T0);
    merge("1", T0 + 1000);

    expect(readIndex(store).index.builds).toHaveLength(1);
    expect(existsSync(path.join(store, "assets", "a-AAAAAAAA.js"))).toBe(true);
  });
});

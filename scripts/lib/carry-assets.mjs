/**
 * Logic behind `scripts/merge-previous-assets.mjs`: keep the hashed client
 * files of earlier builds deployable.
 *
 * A Worker deploy serves only the static files of the build it uploads, so a
 * hashed file from any earlier build answers 404. HTML from the previous build
 * can still be served for a short while after a deploy, and tabs that stayed
 * open across a deploy request lazy chunks of their own build. This module
 * keeps those files in a store between runs and copies the ones still worth
 * serving into the new build's `assets/` folder before it is uploaded.
 *
 * Store layout (`storeDir`):
 *   index.json   which files are kept and when they were seen
 *   assets/      the kept files
 *
 * Only plain, hashed files directly under `assets/` are ever carried. HTML,
 * the server bundle and every other file stay out, and a file the new build
 * already has is never replaced.
 *
 * The functions touch only the two folders they are given, so the unit test
 * (src/lib/carry-assets.test.ts) runs them on temporary folders.
 */
import {
  copyFileSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const INDEX_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_KEEP_BUILDS = 5;
export const DEFAULT_KEEP_DAYS = 7;
/** Static assets limit per Worker version on the free plan; the lowest one. */
export const DEFAULT_MAX_FILES = 20_000;
/** Static assets limit for a single file. */
export const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024;

/**
 * Vite's `name-<8 base64url characters>.ext`. Anything else (no hash, a path
 * separator, `.html`) is not carried.
 */
const HASHED_FILE = /^[A-Za-z0-9_.@$+~-]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]{1,8}$/;
const NEVER_CARRIED = /\.html?$/i;

/** @param {string} name */
export function isCarriableName(name) {
  return (
    HASHED_FILE.test(name) &&
    !NEVER_CARRIED.test(name) &&
    name !== "." &&
    name !== ".."
  );
}

/**
 * @typedef {{
 *   firstSeen: string,
 *   build: string,
 *   lastSeen: string,
 *   lastBuild: string,
 * }} StoredFile
 * `firstSeen` and `build` are the first build that shipped the file;
 * `lastSeen` and `lastBuild` the latest one. Retention follows the latest, so a
 * chunk that has not changed for many builds is still kept for the builds that
 * follow the last one that shipped it.
 *
 * @typedef {{
 *   version: number,
 *   builds: { id: string, at: string }[],
 *   files: Record<string, StoredFile>,
 * }} StoreIndex
 */

/** @returns {StoreIndex} */
function emptyIndex() {
  return { version: INDEX_VERSION, builds: [], files: {} };
}

/**
 * Read the index. A missing, unreadable or foreign index is an empty store: a
 * cache miss must never fail a deploy.
 *
 * @param {string} storeDir
 * @returns {{ index: StoreIndex, problem: string | null }}
 */
export function readIndex(storeDir) {
  const file = path.join(storeDir, "index.json");
  if (!existsSync(file)) return { index: emptyIndex(), problem: null };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (
      parsed?.version !== INDEX_VERSION ||
      !Array.isArray(parsed.builds) ||
      typeof parsed.files !== "object" ||
      parsed.files === null
    ) {
      return { index: emptyIndex(), problem: "unrecognised index" };
    }
    /** @type {StoreIndex} */
    const index = emptyIndex();
    for (const build of parsed.builds) {
      if (
        typeof build?.id === "string" &&
        Number.isFinite(Date.parse(build.at))
      ) {
        index.builds.push({ id: build.id, at: build.at });
      }
    }
    for (const [name, entry] of Object.entries(parsed.files)) {
      if (
        isCarriableName(name) &&
        typeof entry?.build === "string" &&
        typeof entry?.lastBuild === "string" &&
        Number.isFinite(Date.parse(entry.firstSeen)) &&
        Number.isFinite(Date.parse(entry.lastSeen))
      ) {
        index.files[name] = {
          firstSeen: entry.firstSeen,
          build: entry.build,
          lastSeen: entry.lastSeen,
          lastBuild: entry.lastBuild,
        };
      }
    }
    return { index, problem: null };
  } catch (error) {
    return {
      index: emptyIndex(),
      problem: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * @param {string} storeDir
 * @param {StoreIndex} index
 */
function writeIndex(storeDir, index) {
  mkdirSync(storeDir, { recursive: true });
  const target = path.join(storeDir, "index.json");
  const temp = `${target}.tmp`;
  writeFileSync(temp, `${JSON.stringify(index, null, 2)}\n`);
  renameSync(temp, target);
}

/**
 * Plain files directly in `dir` that may be carried; the others are counted
 * out. A missing folder is an empty one.
 *
 * @param {string} dir
 * @returns {string[]}
 */
function listCarriable(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isCarriableName(entry.name))
    .map((entry) => entry.name);
}

/**
 * @param {string} dir
 * @returns {number}
 */
function countFiles(dir) {
  if (!existsSync(dir)) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    count += entry.isDirectory()
      ? countFiles(path.join(dir, entry.name))
      : entry.isFile()
        ? 1
        : 0;
  }
  return count;
}

/**
 * Copy `from` to `to` unless `to` exists. Returns whether it copied.
 *
 * @param {string} from
 * @param {string} to
 */
function copyIfAbsent(from, to) {
  try {
    copyFileSync(from, to, constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Merge the earlier builds' hashed files into `distDir/assets`, record this
 * build's files in the store and prune the store.
 *
 * Kept in the store: files that were part of one of the last `keepBuilds`
 * builds, or that were last part of a build less than `keepDays` days ago,
 * whichever keeps more.
 *
 * Copied into the build: every kept file the build does not have, newest
 * builds first, until `maxFiles` (counted over the whole `distDir`) or
 * `maxFileBytes` would be exceeded. The files that do not fit are the oldest.
 *
 * @param {{
 *   distDir: string,
 *   storeDir: string,
 *   buildId: string,
 *   now?: Date,
 *   keepBuilds?: number,
 *   keepDays?: number,
 *   maxFiles?: number,
 *   maxFileBytes?: number,
 * }} options
 */
export function mergePreviousAssets({
  distDir,
  storeDir,
  buildId,
  now = new Date(),
  keepBuilds = DEFAULT_KEEP_BUILDS,
  keepDays = DEFAULT_KEEP_DAYS,
  maxFiles = DEFAULT_MAX_FILES,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
}) {
  const assetsDir = path.join(distDir, "assets");
  const storeAssets = path.join(storeDir, "assets");
  const nowIso = now.toISOString();
  const warnings = [];

  const { index, problem } = readIndex(storeDir);
  if (problem) warnings.push(`Ignoring the carried asset index: ${problem}.`);

  // 1. Register this build and what it ships.
  if (!index.builds.some((build) => build.id === buildId)) {
    index.builds.push({ id: buildId, at: nowIso });
  }
  const current = listCarriable(assetsDir);
  const currentSet = new Set(current);
  mkdirSync(storeAssets, { recursive: true });
  let added = 0;
  for (const name of current) {
    const known = index.files[name];
    index.files[name] = {
      firstSeen: known?.firstSeen ?? nowIso,
      build: known?.build ?? buildId,
      lastSeen: nowIso,
      lastBuild: buildId,
    };
    if (
      copyIfAbsent(path.join(assetsDir, name), path.join(storeAssets, name))
    ) {
      added += 1;
    }
  }

  // 2. Prune: the last `keepBuilds` builds, or anything newer than `keepDays`.
  index.builds = index.builds.slice(-Math.max(1, keepBuilds));
  const recentBuilds = new Set(index.builds.map((build) => build.id));
  const cutoff = now.getTime() - keepDays * DAY_MS;
  let pruned = 0;
  for (const [name, entry] of Object.entries(index.files)) {
    const keep =
      currentSet.has(name) ||
      recentBuilds.has(entry.lastBuild) ||
      Date.parse(entry.lastSeen) > cutoff;
    const stored = existsSync(path.join(storeAssets, name));
    if (keep && stored) continue;
    delete index.files[name];
    if (stored) {
      rmSync(path.join(storeAssets, name), { force: true });
      pruned += 1;
    }
  }
  // Files nothing in the index accounts for are dropped too.
  for (const name of readdirSync(storeAssets)) {
    if (!(name in index.files)) {
      rmSync(path.join(storeAssets, name), { recursive: true, force: true });
      pruned += 1;
    }
  }

  // 3. Copy what the build lacks, newest builds first, within the limits.
  const buildOrder = new Map(
    index.builds.map((build, position) => [build.id, position]),
  );
  const candidates = Object.entries(index.files)
    .filter(([name]) => !currentSet.has(name))
    .sort(([, a], [, b]) => {
      const byBuild =
        (buildOrder.get(b.lastBuild) ?? -1) -
        (buildOrder.get(a.lastBuild) ?? -1);
      return byBuild || Date.parse(b.lastSeen) - Date.parse(a.lastSeen);
    });
  let total = countFiles(distDir);
  let copied = 0;
  let skippedForLimits = 0;
  mkdirSync(assetsDir, { recursive: true });
  for (const [name] of candidates) {
    const source = path.join(storeAssets, name);
    const target = path.join(assetsDir, name);
    if (existsSync(target)) continue;
    if (statSync(source).size > maxFileBytes || total + 1 > maxFiles) {
      skippedForLimits += 1;
      continue;
    }
    if (copyIfAbsent(source, target)) {
      copied += 1;
      total += 1;
    }
  }
  if (skippedForLimits > 0) {
    warnings.push(
      `Skipped ${skippedForLimits} carried file(s), the oldest builds first, to stay within the static assets limits (${maxFiles} files, ${maxFileBytes} bytes each).`,
    );
  }

  writeIndex(storeDir, index);
  return {
    buildFiles: current.length,
    added,
    copied,
    pruned,
    skippedForLimits,
    stored: Object.keys(index.files).length,
    builds: index.builds.length,
    warnings,
  };
}

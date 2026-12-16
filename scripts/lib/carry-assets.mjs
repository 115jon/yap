/**
 * Logic behind `scripts/store-carried-assets.mjs`: keep the hashed client
 * files of earlier builds available after a deploy.
 *
 * A Worker deploy serves only the static files of the build it uploads, so a
 * hashed file from any earlier build would answer 404. HTML from the previous
 * build can still be served for a short while after a deploy, and tabs that
 * stayed open across a deploy request lazy chunks of their own build. Each
 * deploy stores its files in the object store the Worker reads, and the
 * Worker serves a stored file when the current build lacks it
 * (src/server/carried-assets.ts).
 *
 * The store is a bucket of its own (bound as CARRIED_ASSETS), so its keys
 * mirror the site's paths:
 *   index.json      which files are stored, and their builds
 *   assets/<name>   the stored files
 *
 * Only plain, hashed files directly under `assets/` are ever stored. HTML,
 * the server bundle and every other file stay out.
 *
 * The functions take the store as an object (readIndex, put, delete,
 * writeIndex), so the unit test (src/lib/carry-assets.test.ts) runs them on
 * one in memory.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const INDEX_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_KEEP_BUILDS = 5;
export const DEFAULT_KEEP_DAYS = 7;
/** Uploads and deletes in flight at once. */
export const DEFAULT_CONCURRENCY = 8;
/** Uploads between two progress writes of the index. */
export const DEFAULT_CHECKPOINT_EVERY = 25;

/** Key prefix of a stored file; the Worker reads the same keys. */
export const CARRIED_ASSETS_PREFIX = "assets/";
export const CARRIED_ASSETS_INDEX_KEY = "index.json";

/**
 * Vite's `name-<8 base64url characters>.ext`. Anything else (no hash, a path
 * separator, `.html`) is not carried. src/server/carried-assets.ts has the
 * same rule.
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

/** @type {Record<string, string>} */
const CONTENT_TYPES = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  wasm: "application/wasm",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  webm: "video/webm",
  mp4: "video/mp4",
  txt: "text/plain; charset=utf-8",
};

/** @param {string} name */
export function assetContentType(name) {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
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
 *
 * @typedef {{
 *   readIndex(): Promise<string | null>,
 *   put(name: string, file: string): Promise<void>,
 *   delete(name: string): Promise<void>,
 *   writeIndex(text: string): Promise<void>,
 * }} CarryStore
 * `readIndex` resolves null when there is no index yet and rejects on any
 * other failure, so a store that cannot be read is never mistaken for an
 * empty one.
 */

/** @returns {StoreIndex} */
function emptyIndex() {
  return { version: INDEX_VERSION, builds: [], files: {} };
}

/**
 * Parse the index. A missing, unreadable or foreign index is an empty store.
 * The objects a corrupt index listed are then orphaned: no later run knows
 * them, so they stay in the bucket (the Worker still serves them by name) and
 * are never pruned. They are only ever earlier builds' hashed files; clearing
 * the bucket's `assets/` by hand reclaims the space.
 *
 * @param {string | null} text
 * @returns {{ index: StoreIndex, problem: string | null }}
 */
export function parseIndex(text) {
  if (text === null) return { index: emptyIndex(), problem: null };
  try {
    const parsed = JSON.parse(text);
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
 * What one deploy does to the store: register the build and its files, and
 * prune. Kept: files that were part of one of the last `keepBuilds` builds, or
 * that were last part of a build less than `keepDays` days ago, whichever
 * keeps more. Pure: the caller does the uploads and deletes.
 *
 * @param {{
 *   index: StoreIndex,
 *   current: string[],
 *   buildId: string,
 *   now: Date,
 *   keepBuilds: number,
 *   keepDays: number,
 * }} options
 * @returns {{ next: StoreIndex, upload: string[], prune: string[] }}
 */
export function planCarry({
  index,
  current,
  buildId,
  now,
  keepBuilds,
  keepDays,
}) {
  const nowIso = now.toISOString();
  /** @type {StoreIndex} */
  const next = {
    version: INDEX_VERSION,
    builds: [...index.builds],
    files: { ...index.files },
  };
  if (!next.builds.some((build) => build.id === buildId)) {
    next.builds.push({ id: buildId, at: nowIso });
  }
  const currentSet = new Set(current);
  const upload = [];
  for (const name of current) {
    const known = next.files[name];
    if (!known) upload.push(name);
    next.files[name] = {
      firstSeen: known?.firstSeen ?? nowIso,
      build: known?.build ?? buildId,
      lastSeen: nowIso,
      lastBuild: buildId,
    };
  }
  next.builds = next.builds.slice(-Math.max(1, keepBuilds));
  const recentBuilds = new Set(next.builds.map((build) => build.id));
  const cutoff = now.getTime() - keepDays * DAY_MS;
  const prune = [];
  for (const [name, entry] of Object.entries(next.files)) {
    if (
      currentSet.has(name) ||
      recentBuilds.has(entry.lastBuild) ||
      Date.parse(entry.lastSeen) > cutoff
    ) {
      continue;
    }
    delete next.files[name];
    prune.push(name);
  }
  return { next, upload, prune };
}

/**
 * Plain files directly in `dir` that may be carried. A missing folder is an
 * empty one.
 *
 * @param {string} dir
 * @returns {string[]}
 */
function listCarriable(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isCarriableName(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Run `task` over `items`, at most `limit` at once. Returns the items whose
 * task rejected, with the reason.
 *
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<void>} task
 */
async function eachLimited(items, limit, task) {
  /** @type {{ item: T, reason: unknown }[]} */
  const failed = [];
  let at = 0;
  const worker = async () => {
    while (at < items.length) {
      const item = items[at++];
      try {
        await task(item);
      } catch (reason) {
        failed.push({ item, reason });
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker),
  );
  return failed;
}

/** @param {unknown} reason */
const message = (reason) =>
  reason instanceof Error ? reason.message : String(reason);

/**
 * Earlier builds' files from the store the deploy kept in the Actions cache
 * before this one (the same index format, files under `assets/`): the files
 * its index lists that are on disk. A missing folder or index is none.
 *
 * @param {string} dir
 * @returns {{ files: Record<string, StoredFile>, problem: string | null }}
 */
function readEarlier(dir) {
  const file = path.join(dir, "index.json");
  if (!existsSync(file)) return { files: {}, problem: null };
  const { index, problem } = parseIndex(readFileSync(file, "utf8"));
  /** @type {Record<string, StoredFile>} */
  const files = {};
  for (const [name, entry] of Object.entries(index.files)) {
    if (existsSync(path.join(dir, "assets", name))) files[name] = entry;
  }
  return { files, problem };
}

/** @param {StoreIndex} index */
const serialize = (index) => `${JSON.stringify(index, null, 2)}\n`;

/**
 * Store the build's new files, write the index, then prune the store. A file
 * whose upload failed is left out of the index (the next deploy tries again),
 * and one whose delete failed stays in it (the next deploy prunes it again).
 * A store whose index cannot be read is left alone: the promise rejects.
 *
 * Every `checkpointEvery` uploads the index is written with the files stored
 * so far, so a run that is cut short (the deploy step's time limit) leaves an
 * index the next run continues from instead of uploading everything again.
 *
 * `earlierDir`, for the move from the Actions cache: the cached store of the
 * builds before this store existed. Its files the store lacks are uploaded
 * with their own history (first and last build, and when), so the first
 * deploys keep carrying the builds before them. Its builds are not counted:
 * those files stay as long as they were last part of a build less than
 * `keepDays` days ago.
 *
 * @param {{
 *   distDir: string,
 *   store: CarryStore,
 *   buildId: string,
 *   now?: Date,
 *   keepBuilds?: number,
 *   keepDays?: number,
 *   concurrency?: number,
 *   checkpointEvery?: number,
 *   earlierDir?: string,
 * }} options
 */
export async function syncCarriedAssets({
  distDir,
  store,
  buildId,
  now = new Date(),
  keepBuilds = DEFAULT_KEEP_BUILDS,
  keepDays = DEFAULT_KEEP_DAYS,
  concurrency = DEFAULT_CONCURRENCY,
  checkpointEvery = DEFAULT_CHECKPOINT_EVERY,
  earlierDir,
}) {
  const assetsDir = path.join(distDir, "assets");
  const warnings = [];
  const { index, problem } = parseIndex(await store.readIndex());
  if (problem) warnings.push(`Ignoring the carried asset index: ${problem}.`);

  const current = listCarriable(assetsDir);
  const earlier = earlierDir
    ? readEarlier(earlierDir)
    : { files: {}, problem: null };
  if (earlier.problem) {
    warnings.push(`Ignoring the earlier builds' index: ${earlier.problem}.`);
  }
  const currentSet = new Set(current);
  /** @type {StoreIndex} */
  const known = { ...index, files: { ...index.files } };
  /** @type {Set<string>} */
  const ingest = new Set();
  for (const [name, entry] of Object.entries(earlier.files)) {
    if (index.files[name] || currentSet.has(name)) continue;
    known.files[name] = entry;
    ingest.add(name);
  }
  const plan = planCarry({
    index: known,
    current,
    buildId,
    now,
    keepBuilds,
    keepDays,
  });
  const next = plan.next;
  // An earlier file past the retention is simply not taken; it was never here.
  const prune = plan.prune.filter((name) => !ingest.has(name));
  const upload = [
    ...plan.upload.map((name) => ({ name, file: path.join(assetsDir, name) })),
    ...[...ingest]
      .filter((name) => next.files[name])
      .map((name) => ({
        name,
        file: path.join(/** @type {string} */ (earlierDir), "assets", name),
      })),
  ];

  // What a checkpoint records: the stored index, the files uploaded so far,
  // and this build, which those files name as their last build.
  const thisBuild = next.builds.find((build) => build.id === buildId);
  /** @type {StoreIndex} */
  const progress = {
    version: INDEX_VERSION,
    builds:
      index.builds.some((build) => build.id === buildId) || !thisBuild
        ? [...index.builds]
        : [...index.builds, thisBuild],
    files: { ...index.files },
  };
  let sinceCheckpoint = 0;
  let checkpoint = Promise.resolve();
  const failedUploads = await eachLimited(upload, concurrency, async (item) => {
    await store.put(item.name, item.file);
    progress.files[item.name] = next.files[item.name];
    if (++sinceCheckpoint < checkpointEvery) return;
    sinceCheckpoint = 0;
    const text = serialize(progress);
    checkpoint = checkpoint
      .then(() => store.writeIndex(text))
      .catch((reason) => {
        warnings.push(`Could not record progress: ${message(reason)}`);
      });
  });
  await checkpoint;
  for (const { item, reason } of failedUploads) {
    delete next.files[item.name];
    warnings.push(`Could not store ${item.name}: ${message(reason)}`);
  }
  // The index goes first: if writing it fails nothing is deleted, and the
  // index already stored still lists every object for the next run to prune.
  await store.writeIndex(serialize(next));
  const failedPrunes = await eachLimited(prune, concurrency, (name) =>
    store.delete(name),
  );
  if (failedPrunes.length > 0) {
    for (const { item, reason } of failedPrunes) {
      next.files[item] = index.files[item];
      warnings.push(`Could not prune ${item}: ${message(reason)}`);
    }
    try {
      await store.writeIndex(serialize(next));
    } catch (reason) {
      warnings.push(
        `Could not list the ${failedPrunes.length} file(s) left after a failed prune; they stay in the store unpruned: ${message(reason)}`,
      );
    }
  }
  return {
    buildFiles: current.length,
    uploaded: upload.length - failedUploads.length,
    pruned: prune.length - failedPrunes.length,
    stored: Object.keys(next.files).length,
    builds: next.builds.length,
    warnings,
  };
}

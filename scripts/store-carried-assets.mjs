#!/usr/bin/env node
// Stores this build's hashed client files in the object store the Worker
// reads, so a later deploy can still serve them to HTML from this build and to
// tabs left open on it (src/server/carried-assets.ts serves them).
//
//   node scripts/store-carried-assets.mjs --build <id> --config <wrangler.json>
//     [--dist dist/client] [--keep-builds 5] [--keep-days 7]
//
// Run it after `pnpm run build`, with the deploy's own generated Worker config
// (`dist/server/wrangler.json` for production): the store is the bucket that
// config binds as CARRIED_ASSETS (a bucket of its own), so a Preview config
// can only ever reach the Preview's own bucket. The rules are in lib/carry-assets.mjs.
//
// It never fails the deploy: any error is reported as a warning.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CARRIED_ASSETS_PREFIX,
  CARRIED_ASSETS_INDEX_KEY,
  DEFAULT_KEEP_BUILDS,
  DEFAULT_KEEP_DAYS,
  assetContentType,
  syncCarriedAssets,
} from "./lib/carry-assets.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

/** @param {string} flag @param {string} fallback */
function option(flag, fallback) {
  const at = args.indexOf(flag);
  return at === -1 || args[at + 1] === undefined ? fallback : args[at + 1];
}

/** @param {string} flag @param {number} fallback */
function number(flag, fallback) {
  const parsed = Number(option(flag, ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const inActions = process.env.GITHUB_ACTIONS === "true";
/** @param {string} message */
const warn = (message) =>
  console.log(inActions ? `::warning::${message}` : `warning: ${message}`);

const IMMUTABLE = "public, max-age=31536000, immutable";
/** The wrangler CLI script; resolved on first use. */
function wranglerBin() {
  const manifest = createRequire(import.meta.url).resolve(
    "wrangler/package.json",
  );
  return path.join(path.dirname(manifest), "bin", "wrangler.js");
}

/**
 * One `wrangler r2 object` call against the remote bucket.
 *
 * @param {string[]} command
 */
function wrangler(command) {
  const result = spawnSync(
    process.execPath,
    [wranglerBin(), "r2", "object", ...command, "--remote"],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { ok: result.status === 0, output };
}

/** @param {string} output */
function lastLine(output) {
  return (
    output
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .at(-1) ?? "no output"
  );
}

/**
 * The store, as lib/carry-assets.mjs wants it, over the wrangler CLI.
 *
 * @param {string} bucket
 */
function wranglerStore(bucket) {
  const object = (/** @type {string} */ key) => `${bucket}/${key}`;
  return {
    async readIndex() {
      const dir = mkdtempSync(path.join(tmpdir(), "carried-index-"));
      try {
        const file = path.join(dir, "index.json");
        const { ok, output } = wrangler([
          "get",
          object(CARRIED_ASSETS_INDEX_KEY),
          "--file",
          file,
        ]);
        if (ok) return readFileSync(file, "utf8");
        if (/The specified key does not exist/.test(output)) return null;
        throw new Error(`reading the index failed: ${lastLine(output)}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    async put(/** @type {string} */ name, /** @type {string} */ file) {
      const { ok, output } = wrangler([
        "put",
        object(`${CARRIED_ASSETS_PREFIX}${name}`),
        "--file",
        file,
        "--content-type",
        assetContentType(name),
        "--cache-control",
        IMMUTABLE,
      ]);
      if (!ok) throw new Error(lastLine(output));
    },
    async delete(/** @type {string} */ name) {
      const { ok, output } = wrangler([
        "delete",
        object(`${CARRIED_ASSETS_PREFIX}${name}`),
      ]);
      if (!ok) throw new Error(lastLine(output));
    },
    async writeIndex(/** @type {string} */ text) {
      const dir = mkdtempSync(path.join(tmpdir(), "carried-index-"));
      try {
        const file = path.join(dir, "index.json");
        writeFileSync(file, text);
        const { ok, output } = wrangler([
          "put",
          object(CARRIED_ASSETS_INDEX_KEY),
          "--file",
          file,
          "--content-type",
          "application/json",
          "--cache-control",
          "no-store",
        ]);
        if (!ok)
          throw new Error(`writing the index failed: ${lastLine(output)}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * The bucket the given Worker config binds as CARRIED_ASSETS.
 *
 * @param {string} configPath
 */
function boundBucket(configPath) {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const binding = (config.r2_buckets ?? []).find(
    (/** @type {{ binding?: string }} */ entry) =>
      entry.binding === "CARRIED_ASSETS",
  );
  return typeof binding?.bucket_name === "string" ? binding.bucket_name : "";
}

try {
  const buildId = option("--build", "");
  const configPath = option("--config", "");
  if (!buildId || !configPath) {
    warn(
      "store-carried-assets: --build and --config are required; nothing stored.",
    );
    process.exit(0);
  }
  const bucket = boundBucket(path.resolve(root, configPath));
  if (!bucket) {
    warn(
      `store-carried-assets: ${configPath} binds no CARRIED_ASSETS; nothing stored.`,
    );
    process.exit(0);
  }
  const result = await syncCarriedAssets({
    distDir: path.resolve(root, option("--dist", "dist/client")),
    store: wranglerStore(bucket),
    buildId,
    keepBuilds: number("--keep-builds", DEFAULT_KEEP_BUILDS),
    keepDays: number("--keep-days", DEFAULT_KEEP_DAYS),
  });
  for (const warning of result.warnings) warn(warning);
  console.log(
    `Carried assets: ${result.uploaded} new file(s) stored, ${result.pruned} pruned, ` +
      `${result.stored} kept from ${result.builds} build(s).`,
  );
} catch (error) {
  warn(
    `store-carried-assets failed; later deploys may not serve this build's files: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
}

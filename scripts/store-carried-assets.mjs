#!/usr/bin/env node
// Stores this build's hashed client files in the object store the Worker
// reads, so a later deploy can still serve them to HTML from this build and to
// tabs left open on it (src/server/carried-assets.ts serves them).
//
//   node scripts/store-carried-assets.mjs --build <id> --config <wrangler.json>
//     [--dist dist/client] [--keep-builds 5] [--keep-days 7]
//     [--earlier .asset-carry]
//
// Run it after `pnpm run build`, with the deploy's own generated Worker config
// (`dist/server/wrangler.json` for production): the store is the bucket that
// config binds as CARRIED_ASSETS (a bucket of its own), so a Preview config
// can only ever reach the Preview's own bucket. The rules are in lib/carry-assets.mjs.
//
// --earlier is the store of earlier builds' files the deploy kept in the
// Actions cache before this one; the files of it the store lacks are stored
// too, so the first deploys after the move still carry the builds before them.
//
// It never fails the deploy: any error is reported as a warning.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_KEEP_BUILDS,
  DEFAULT_KEEP_DAYS,
  syncCarriedAssets,
} from "./lib/carry-assets.mjs";
import { wranglerRunner, wranglerStore } from "./lib/wrangler-store.mjs";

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
    store: wranglerStore(bucket, wranglerRunner(root)),
    buildId,
    keepBuilds: number("--keep-builds", DEFAULT_KEEP_BUILDS),
    keepDays: number("--keep-days", DEFAULT_KEEP_DAYS),
    earlierDir: option("--earlier", "")
      ? path.resolve(root, option("--earlier", ""))
      : undefined,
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

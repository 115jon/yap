#!/usr/bin/env node
// Keeps the hashed client files of earlier builds deployable, so HTML from the
// previous build (or a tab opened before a deploy) can still load its
// /assets/* files after a new build goes out.
//
//   node scripts/merge-previous-assets.mjs --build <id> [--store <dir>]
//     [--dist <dir>] [--keep-builds 5] [--keep-days 7]
//     [--max-files 20000] [--max-file-bytes 26214400]
//
// Run it after `pnpm run build` and before any deploy. --store is a folder
// that survives between runs (the workflow restores it from the Actions
// cache); it may be empty or missing. The rules are in lib/carry-assets.mjs.
//
// It never fails the deploy: any error is reported as a warning and the build
// is left as it is.
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_KEEP_BUILDS,
  DEFAULT_KEEP_DAYS,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_FILE_BYTES,
  mergePreviousAssets,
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

try {
  const buildId = option("--build", "");
  if (!buildId) {
    warn("merge-previous-assets: --build is required; nothing carried.");
    process.exit(0);
  }
  const result = mergePreviousAssets({
    distDir: path.resolve(root, option("--dist", "dist/client")),
    storeDir: path.resolve(root, option("--store", ".asset-carry")),
    buildId,
    keepBuilds: number("--keep-builds", DEFAULT_KEEP_BUILDS),
    keepDays: number("--keep-days", DEFAULT_KEEP_DAYS),
    maxFiles: number("--max-files", DEFAULT_MAX_FILES),
    maxFileBytes: number("--max-file-bytes", DEFAULT_MAX_FILE_BYTES),
  });
  for (const warning of result.warnings) warn(warning);
  const line =
    `Carried assets: ${result.copied} earlier file(s) added to the build, ` +
    `${result.added} new file(s) stored, ${result.pruned} pruned, ` +
    `${result.stored} kept from ${result.builds} build(s).`;
  console.log(line);
} catch (error) {
  warn(
    `merge-previous-assets failed, deploying without carried assets: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
}

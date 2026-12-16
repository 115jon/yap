/**
 * The carried-assets store (lib/carry-assets.mjs) over the wrangler CLI: one
 * `wrangler r2 object` process per call, started without waiting on the
 * others, so uploads really run `concurrency` at once.
 *
 * `run` is injectable so a test can count the calls in flight.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CARRIED_ASSETS_INDEX_KEY,
  CARRIED_ASSETS_PREFIX,
  assetContentType,
} from "./carry-assets.mjs";

const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * @typedef {(args: string[]) => Promise<{ ok: boolean, output: string }>} Run
 * Runs `wrangler r2 object <args> --remote`.
 */

/** The wrangler CLI script; resolved on first use. */
function wranglerBin() {
  const manifest = createRequire(import.meta.url).resolve(
    "wrangler/package.json",
  );
  return path.join(path.dirname(manifest), "bin", "wrangler.js");
}

/**
 * The real runner: a child process that does not block the others.
 *
 * @param {string} cwd
 * @returns {Run}
 */
export function wranglerRunner(cwd) {
  return (args) =>
    new Promise((resolve) => {
      let output = "";
      const child = spawn(
        process.execPath,
        [wranglerBin(), "r2", "object", ...args, "--remote"],
        { cwd, stdio: ["ignore", "pipe", "pipe"] },
      );
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("error", (error) =>
        resolve({ ok: false, output: `${output}${String(error)}` }),
      );
      child.on("close", (code) => resolve({ ok: code === 0, output }));
    });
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

/** Pauses before the second and third try of an upload. */
const RETRY_DELAYS_MS = [1_000, 3_000];

/**
 * The store, as lib/carry-assets.mjs wants it.
 *
 * @param {string} bucket
 * @param {Run} run
 * @param {(ms: number) => Promise<void>} [wait] pauses between upload tries
 */
export function wranglerStore(
  bucket,
  run,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const object = (/** @type {string} */ key) => `${bucket}/${key}`;
  return {
    async readIndex() {
      const dir = mkdtempSync(path.join(tmpdir(), "carried-index-"));
      try {
        const file = path.join(dir, "index.json");
        const { ok, output } = await run([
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
      let output = "";
      // A failed upload is tried twice more, 1 s and then 3 s later, before
      // it is left to the next run.
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await wait(RETRY_DELAYS_MS[attempt - 1] ?? 0);
        const result = await run([
          "put",
          object(`${CARRIED_ASSETS_PREFIX}${name}`),
          "--file",
          file,
          "--content-type",
          assetContentType(name),
          "--cache-control",
          IMMUTABLE,
        ]);
        if (result.ok) return;
        output = result.output;
      }
      throw new Error(lastLine(output));
    },
    async delete(/** @type {string} */ name) {
      const { ok, output } = await run([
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
        const { ok, output } = await run([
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

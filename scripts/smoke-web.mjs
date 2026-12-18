#!/usr/bin/env node
// Smoke test for a deployed Yap web Worker (a Preview or production).
//
//   node scripts/smoke-web.mjs <baseUrl> [--label <name>] [--expect-dist <dir>]
//
// No dependencies. Each check retries to ride out deploy propagation:
// SMOKE_ATTEMPTS (default 6) tries, SMOKE_RETRY_DELAY_MS (default 5000) apart,
// SMOKE_TIMEOUT_MS (default 15000) per request. Prints a result table and
// exits 1 if any check fails. When GITHUB_STEP_SUMMARY is set, the table is
// also appended there as Markdown.
//
// --expect-dist <dir> (the build's client output, e.g. dist/client) makes the
// smoke test prove it is looking at that exact build. The expected entry
// script is the one main-*.js the build emitted under <dir>/assets. The
// GET / check refetches / on every try and passes only when the page names
// that entry, because a URL can keep serving the previous deploy's HTML for a
// while after an upload. That check gets SMOKE_ENTRY_ATTEMPTS tries (default
// 24, about two minutes at the default delay); a page that never names the
// expected entry fails as "wrong build". The asset check then loads the entry
// the freshly fetched page names. Without the flag nothing changes.
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const usage =
  "usage: node scripts/smoke-web.mjs <baseUrl> [--label <name>] [--expect-dist <dir>]";
const positional = [];
const flags = new Map();
const rawArgs = process.argv.slice(2);
for (let index = 0; index < rawArgs.length; index += 1) {
  const arg = rawArgs[index];
  if (arg === "--label" || arg === "--expect-dist") {
    index += 1;
    flags.set(arg, rawArgs[index]);
  } else {
    positional.push(arg);
  }
}
const label = flags.get("--label");
const expectDist = flags.get("--expect-dist");
const rawBase = positional[0];
if (
  !rawBase ||
  !/^https?:\/\//u.test(rawBase) ||
  (flags.has("--expect-dist") && !expectDist)
) {
  console.error(usage);
  process.exit(2);
}
const base = rawBase.replace(/\/+$/u, "");
const attempts = positiveInt(process.env.SMOKE_ATTEMPTS, 6);
const retryDelayMs = positiveInt(process.env.SMOKE_RETRY_DELAY_MS, 5000);
const timeoutMs = positiveInt(process.env.SMOKE_TIMEOUT_MS, 15000);
// Tries for the GET / check under --expect-dist (about two minutes by default).
const entryAttempts = positiveInt(process.env.SMOKE_ENTRY_ATTEMPTS, 24);

const entryPattern = /\/assets\/(main-[\w.-]+\.js)/u;

/** The entry script file name the build under `dir` emitted. */
function expectedEntryFrom(dir) {
  const assets = join(dir, "assets");
  const found = existsSync(assets)
    ? readdirSync(assets).filter((name) => /^main-[\w.-]+\.js$/u.test(name))
    : [];
  if (found.length !== 1) {
    console.error(
      `--expect-dist ${dir}: expected one assets/main-*.js entry, found ${found.length}`,
    );
    process.exit(2);
  }
  return found[0];
}

const expectedEntry = expectDist ? expectedEntryFrom(expectDist) : undefined;

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, init = {}) {
  const started = performance.now();
  const response = await fetch(`${base}${path}`, {
    redirect: "manual",
    ...init,
    headers: { "User-Agent": "ralph-meet-smoke/1", ...init.headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  return {
    status: response.status,
    type: response.headers.get("content-type") ?? "",
    body,
    ms: Math.round(performance.now() - started),
  };
}

const isHtml = (res) => /text\/html/iu.test(res.type);
const appShell = (res) =>
  isHtml(res) &&
  /<title>[^<]*Yap/iu.test(res.body) &&
  /\/assets\/[\w.-]+\.js/u.test(res.body);

let assetPath;

const firstAssetPath = (html) =>
  /(?:src|href)="(\/assets\/[\w.-]+\.js)"/u.exec(html)?.[1];

/**
 * Each check returns { ok, detail, ms }. `detail` explains a failure or adds
 * context to a pass.
 */
const checks = [
  {
    name: "GET /api/healthz",
    expect: "200 JSON ok:true",
    async run() {
      const res = await request("/api/healthz");
      let json;
      try {
        json = JSON.parse(res.body);
      } catch {
        json = undefined;
      }
      const ok = res.status === 200 && json?.ok === true;
      return {
        ok,
        ms: res.ms,
        detail: ok
          ? `${res.status} version ${json.version ?? "?"}`
          : `${res.status} ${res.type} ${res.body.slice(0, 80)}`,
      };
    },
  },
  {
    name: "GET /",
    expect: expectedEntry
      ? `200 HTML app shell, entry ${expectedEntry}`
      : "200 HTML app shell",
    attempts: expectedEntry ? entryAttempts : attempts,
    async run() {
      const res = await request("/", { headers: { Accept: "text/html" } });
      const shell = res.status === 200 && appShell(res);
      if (shell) assetPath = firstAssetPath(res.body);
      const served = entryPattern.exec(res.body)?.[1];
      if (shell && expectedEntry && served !== expectedEntry) {
        return {
          ok: false,
          ms: res.ms,
          detail: `wrong build: expected ${expectedEntry}, served ${served ?? "no entry"}`,
        };
      }
      return {
        ok: shell,
        ms: res.ms,
        detail: `${res.status} ${res.type}${shell ? "" : " (no app shell)"}${expectedEntry ? ` entry ${served}` : ""}`,
      };
    },
  },
  ...["/sign-in", "/activate"].map((path) => ({
    name: `GET ${path}`,
    expect: "200 HTML app shell",
    async run() {
      const res = await request(path, { headers: { Accept: "text/html" } });
      const ok = res.status === 200 && appShell(res);
      return {
        ok,
        ms: res.ms,
        detail: `${res.status} ${res.type}${ok ? "" : " (no app shell)"}`,
      };
    },
  })),
  {
    name: "GET hashed JS asset",
    expect: "200 JavaScript",
    async run() {
      if (expectedEntry) {
        // Take the asset from a fresh page, not one an earlier try saw.
        const page = await request("/", { headers: { Accept: "text/html" } });
        assetPath = firstAssetPath(page.body);
      }
      if (!assetPath) {
        return { ok: false, ms: 0, detail: "no /assets/*.js found in GET /" };
      }
      const res = await request(assetPath);
      const ok =
        res.status === 200 && /javascript/iu.test(res.type) && res.body.length;
      return {
        ok: Boolean(ok),
        ms: res.ms,
        detail: `${assetPath} ${res.status} ${res.type}`,
      };
    },
  },
  {
    name: "GET /api/users/me (no auth)",
    expect: "401",
    async run() {
      const res = await request("/api/users/me", {
        headers: { Accept: "application/json" },
      });
      return { ok: res.status === 401, ms: res.ms, detail: `${res.status}` };
    },
  },
  {
    // Unauthenticated read that queries D1: a 5xx means a missing binding or
    // an unmigrated database.
    name: "GET /api/invites/<unknown>",
    expect: "404 JSON (D1 query)",
    async run() {
      const res = await request("/api/invites/smoke-nonexistent-0000", {
        headers: { Accept: "application/json" },
      });
      const ok = res.status === 404 && /json/iu.test(res.type);
      return { ok, ms: res.ms, detail: `${res.status} ${res.type}` };
    },
  },
  {
    name: "GET /api/gateway (no upgrade)",
    expect: "4xx, not 5xx",
    async run() {
      const res = await request("/api/gateway");
      return {
        ok: res.status >= 400 && res.status < 500,
        ms: res.ms,
        detail: `${res.status} ${res.body.slice(0, 60).trim()}`,
      };
    },
  },
];

const results = [];
for (const check of checks) {
  let result;
  const maxAttempts = check.attempts ?? attempts;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      result = await check.run();
    } catch (error) {
      result = {
        ok: false,
        ms: 0,
        detail:
          error instanceof Error
            ? `${error.name}: ${error.message}`
            : String(error),
      };
    }
    result.attempts = attempt;
    if (result.ok) break;
    if (attempt < maxAttempts) await sleep(retryDelayMs);
  }
  results.push({ ...check, ...result });
}

const host = new URL(base).host;
const failed = results.filter((result) => !result.ok);
const rows = results.map((result) => [
  result.ok ? "PASS" : "FAIL",
  result.name,
  result.expect,
  result.detail.replace(/\s+/gu, " "),
  `${result.ms} ms`,
  String(result.attempts),
]);
const header = ["", "check", "expected", "got", "time", "tries"];
const widths = header.map((cell, column) =>
  Math.max(cell.length, ...rows.map((row) => row[column].length)),
);
const line = (cells) =>
  cells.map((cell, column) => cell.padEnd(widths[column])).join("  ");

console.log(`Smoke test${label ? ` (${label})` : ""}: ${host}`);
console.log(line(header));
console.log(line(widths.map((width) => "-".repeat(width))));
for (const row of rows) console.log(line(row));
console.log(
  failed.length === 0
    ? `All ${results.length} checks passed.`
    : `${failed.length} of ${results.length} checks failed.`,
);

if (process.env.GITHUB_STEP_SUMMARY) {
  const escape = (cell) => cell.replaceAll("|", "\\|");
  const markdown = [
    `### Smoke test${label ? `: ${label}` : ""} (${host})`,
    "",
    `| ${header.map(escape).join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(escape).join(" | ")} |`),
    "",
  ].join("\n");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

process.exit(failed.length === 0 ? 0 : 1);

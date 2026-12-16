/// <reference types="@cloudflare/workers-types" />
/**
 * Serves the hashed client files of earlier builds.
 *
 * A deploy serves only the static files of its own build, so a hashed file of
 * any earlier build would answer 404, and HTML from the previous build (still
 * served for a short while after a deploy) or a tab left open across a deploy
 * would stall. Each production deploy stores its hashed files in a bucket of
 * their own, bound as CARRIED_ASSETS (scripts/store-carried-assets.mjs, which
 * also prunes it); nothing user-writable shares that bucket. A request for a
 * file the current build lacks reaches the Worker, which serves the stored
 * copy here, with the same immutable caching as a build file, or a plain 404.
 *
 * Keep the key layout and the file-name rule in step with
 * scripts/lib/carry-assets.mjs (a test checks both).
 */

/**
 * Object key prefix of a stored file: the prefix plus its name. The bucket is
 * dedicated, so keys mirror the site's paths.
 */
export const CARRIED_ASSETS_PREFIX = "assets/";

/**
 * Vite's `name-<8 base64url characters>.ext`, as scripts/lib/carry-assets.mjs
 * stores. Anything else is never looked up.
 */
const HASHED_FILE = /^[A-Za-z0-9_.@$+~-]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]{1,8}$/;
const NEVER_CARRIED = /\.html?$/i;

const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * The content type comes from the name alone, never from what was stored with
 * the object: only these types are ever served as what they are. Anything else
 * goes out as application/octet-stream with nosniff, which a browser neither
 * runs as a script nor applies as a stylesheet.
 */
const CONTENT_TYPES = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  wasm: "application/wasm",
  woff2: "font/woff2",
  woff: "font/woff",
} as const;

/** The stored name for an `/assets/<name>` path, or null. */
export function carriedAssetName(pathname: string): string | null {
  const match = /^\/assets\/([^/]+)$/.exec(pathname);
  const name = match?.[1];
  if (!name || !HASHED_FILE.test(name) || NEVER_CARRIED.test(name)) {
    return null;
  }
  return name;
}

function contentTypeFor(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return Object.hasOwn(CONTENT_TYPES, ext)
    ? CONTENT_TYPES[ext as keyof typeof CONTENT_TYPES]
    : "application/octet-stream";
}

function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * The answer for an `/assets/*` request that reached the Worker (the current
 * build's files never do): the stored copy of an earlier build's file, or a
 * plain 404 when the name is not a build file, nothing is stored, the read
 * fails or the bucket is not bound.
 */
export async function serveCarriedAsset(
  request: Request,
  bucket: R2Bucket | undefined,
): Promise<Response> {
  if (!bucket || (request.method !== "GET" && request.method !== "HEAD")) {
    return notFound();
  }
  const name = carriedAssetName(new URL(request.url).pathname);
  if (!name) return notFound();
  const key = CARRIED_ASSETS_PREFIX + name;
  let object: R2Object | R2ObjectBody | null;
  try {
    object =
      request.method === "HEAD"
        ? await bucket.head(key)
        : await bucket.get(key);
  } catch (error) {
    console.warn("Carried asset read failed", { name, error: String(error) });
    return notFound();
  }
  if (!object) return notFound();
  const headers = new Headers({
    "Content-Type": contentTypeFor(name),
    "Cache-Control": IMMUTABLE,
    ETag: object.httpEtag,
    "X-Content-Type-Options": "nosniff",
  });
  const body = request.method === "HEAD" ? null : (object as R2ObjectBody).body;
  return new Response(body, { headers });
}

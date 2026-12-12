// ── KV Cache Layer ──────────────────────────────────────────────────────────
//
// A key-value cache for data that is costly to fetch and is not edited in
// place: the soundboard catalog and answers from third-party services (link
// previews, media lookups, gifs, listen-together searches).
//
// Strategy:
//   - Cache-aside with TTL: read → check KV → miss → fetch → populate KV
//   - Writes run on the request's `waitUntil`: a put never delays a response,
//     and is not dropped when the response ends
//
// What is NOT cached here:
//   ❌ Server lists, channels and members: read from D1 on every request. A
//      KV read from a location without the value costs about what a D1 read
//      does, and another location can serve a stale copy after an edit.
//   ❌ Messages, reactions, typing, presence: written too often to cache.
// ────────────────────────────────────────────────────────────────────────────

import { env, waitUntil } from "cloudflare:workers";
import { clog } from "@/lib/console-logger";
import { timedKv } from "@/server/timed-bindings";
import { singleFlight } from "@/lib/single-flight";

const log = clog("cache");

// ── Cache key prefix (version bump to bust all caches) ──────────────────

const CACHE_VERSION = "v1";

// ── TTL constants (seconds) ─────────────────────────────────────────────

export const CacheTTL = {
  /** Server soundboard catalog — low write frequency */
  SERVER_SOUNDBOARD: 300, // 5 minutes
} as const;

// ── Cache key builders ──────────────────────────────────────────────────

export const CacheKey = {
  serverSoundboard: (serverId: string) =>
    `${CACHE_VERSION}:server:soundboard:${serverId}`,
} as const;

// ── KV edge cache ───────────────────────────────────────────────────────

/**
 * KV `cacheTtl` (seconds; 60 is the minimum KV accepts): a value a read
 * returned is reused for this long instead of asking the store again. The
 * cost is staleness: a write or delete (invalidation below) reaches such a
 * reader up to this much later.
 */
export const KV_EDGE_CACHE_SECONDS = 60;

interface CacheReadOptions {
  /** Let this read be reused for KV_EDGE_CACHE_SECONDS. */
  edgeCache?: boolean;
}

/** The KV read options for a JSON get. */
export function kvJsonReadOptions(options?: CacheReadOptions): {
  type: "json";
  cacheTtl?: number;
} {
  return options?.edgeCache
    ? { type: "json", cacheTtl: KV_EDGE_CACHE_SECONDS }
    : { type: "json" };
}

// ── KV accessor ─────────────────────────────────────────────────────────

function getKV(): any {
  try {
    return timedKv(env.CACHE);
  } catch {
    // KV not available (e.g. local dev without --kv flag)
    return null;
  }
}

// ── Core cache operations ───────────────────────────────────────────────

/**
 * Read from KV cache. Returns parsed JSON or null on miss/error.
 * Designed to be non-blocking — cache failures never break the app.
 */
export async function cacheGet<T>(
  key: string,
  options?: CacheReadOptions,
): Promise<T | null> {
  try {
    const kv = getKV();
    if (!kv) return null;

    const value = await kv.get(key, kvJsonReadOptions(options));
    return value as T | null;
  } catch (e) {
    log.warn(`GET error for key="${key}":`, e);
    return null;
  }
}

/**
 * Read from KV cache, but let a failed read throw. For a value whose absence
 * means "allowed" (a revocation marker): the caller must tell "not there"
 * from "could not look". A missing KV binding is "could not look": a marker
 * may well exist behind it, so it throws too.
 */
export async function cacheGetStrict<T>(key: string): Promise<T | null> {
  const kv = getKV();
  if (!kv) throw new Error("KV binding unavailable");
  const value = await kv.get(key, kvJsonReadOptions());
  return value as T | null;
}

/**
 * Read up to 100 JSON values in one KV operation.
 * Missing keys are omitted from the returned map.
 */
export async function cacheGetMany<T>(
  keys: string[],
  options?: CacheReadOptions,
): Promise<Map<string, T>> {
  if (keys.length === 0) return new Map();

  try {
    const kv = getKV();
    if (!kv) return new Map();

    const values = await kv.get(keys, kvJsonReadOptions(options));
    const result = new Map<string, T>();
    for (const key of keys) {
      const value = values.get(key);
      if (value !== null && value !== undefined) {
        result.set(key, value as T);
      }
    }
    return result;
  } catch (e) {
    log.warn(`BULK GET error for ${keys.length} keys:`, e);
    return new Map();
  }
}

/**
 * Keep a write running after the response ends. Outside a request (tests,
 * scripts) there is nothing to extend: the promise still runs.
 */
function keepAlive(work: Promise<unknown>): void {
  if (typeof waitUntil !== "function") return;
  try {
    waitUntil(work);
  } catch {
    // No request in scope.
  }
}

/**
 * Write to KV cache with a TTL.
 * Uses `expirationTtl` (seconds) for automatic expiry. The put is handed to
 * `waitUntil`, so it outlives the response; the returned promise settles when
 * the put does and never rejects. Don't await it on a response path.
 */
export function cacheSet(
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  const write = (async () => {
    try {
      const kv = getKV();
      if (!kv) return;

      await kv.put(key, JSON.stringify(value), {
        expirationTtl: ttlSeconds,
      });
    } catch (e) {
      log.warn(`SET error for key="${key}":`, e);
    }
  })();
  keepAlive(write);
  return write;
}

/**
 * Write to KV cache and wait for it, letting a failed write throw. For a value
 * that must not be lost silently (a revocation marker): the caller answers
 * with an error, or has its delivery retried, when this throws. A missing KV
 * binding throws too.
 */
export async function cacheSetStrict(
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  const kv = getKV();
  if (!kv) throw new Error("KV binding unavailable");
  await kv.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds });
}

/**
 * Delete a cache key (invalidation on write).
 * Non-blocking — cache failures never break the app.
 */
export async function cacheDel(key: string): Promise<void> {
  try {
    const kv = getKV();
    if (!kv) return;

    await kv.delete(key);
  } catch (e) {
    log.warn(`DEL error for key="${key}":`, e);
  }
}

/**
 * Delete multiple cache keys at once (batch invalidation).
 * KV doesn't have native batch delete, so we fire them in parallel.
 * Non-blocking — cache failures never break the app.
 */
export async function cacheDelMany(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await Promise.allSettled(keys.map((k) => cacheDel(k)));
}

// ── Cache-aside helper ──────────────────────────────────────────────────

/**
 * Cache-aside pattern: try cache first, fall through to `fetcher` on miss,
 * populate cache on success.
 *
 * @param key     - KV cache key
 * @param ttl     - TTL in seconds
 * @param fetcher - async function that fetches from D1
 * @param options - `edgeCache: true` (default off) lets a read be reused for
 *                  KV_EDGE_CACHE_SECONDS, so an invalidation can take up to
 *                  that much longer to reach readers. Only
 *                  for read-mostly entries nobody edits and re-reads.
 * @returns The cached or freshly-fetched data
 *
 * This is the primary interface — routes call this instead of raw KV ops.
 *
 * Example:
 * ```ts
 * const sounds = await cacheFetch(
 *   CacheKey.serverSoundboard(serverId),
 *   CacheTTL.SERVER_SOUNDBOARD,
 *   () => db.prepare("SELECT ...").bind(userId).all().then(r => r.results)
 * );
 * ```
 */
const cacheFetchFlights = new Map<string, Promise<unknown>>();

export async function cacheFetch<T>(
  key: string,
  ttl: number,
  fetcher: () => Promise<T>,
  options?: CacheReadOptions,
): Promise<T> {
  // Off unless the caller asks: entries users edit and re-read at once
  // (the soundboard) must see their own writes.
  const cached = await cacheGet<T>(key, { edgeCache: options?.edgeCache });
  if (cached !== null) {
    return cached;
  }

  return singleFlight(cacheFetchFlights, key, async () => {
    // Not from a reused read: this confirms the miss against the store.
    const cachedAgain = await cacheGet<T>(key);
    if (cachedAgain !== null) {
      return cachedAgain;
    }

    const fresh = await fetcher();
    void cacheSet(key, fresh, ttl);
    return fresh;
  }) as Promise<T>;
}

// ── KV Cache Layer ──────────────────────────────────────────────────────────
//
// Production-grade caching using Cloudflare Workers KV, designed for the
// free tier (100K reads/day, 1K writes/day, 1GB storage).
//
// Strategy:
//   - Cache-aside with TTL: read → check KV → miss → query D1 → populate KV
//   - Write-through invalidation: mutations DELETE affected cache keys
//   - Stale-while-revalidate: serve stale data while refreshing in background
//   - Conservative writes: only invalidate (delete) on mutation, never eager-repopulate
//
// What gets cached:
//   ✅ Server list per user (user:servers:{userId})      — 5min TTL
//   ✅ Channels per server  (server:channels:{serverId}) — 5min TTL
//   ✅ Members per server   (server:members:{serverId})  — 2min TTL
//   ✅ Server metadata      (server:{serverId})          — 10min TTL
//   ✅ User profile         (user:{userId})              — 10min TTL
//   ✅ Invite lookup        (invite:{code})              — 5min TTL
//
// What is NOT cached (too many writes for KV free tier):
//   ❌ Messages — high write frequency, cursor-paginated (hard to cache-key)
//   ❌ Reactions — frequent mutations
//   ❌ Typing — ephemeral, broadcast-only
//   ❌ Presence — real-time via WebSocket
// ────────────────────────────────────────────────────────────────────────────

import { env } from "cloudflare:workers";
import { clog } from "@/lib/console-logger";
import { timedKv } from "@/server/timed-bindings";
import { singleFlight } from "@/lib/single-flight";

const log = clog("cache");

// ── Cache key prefix (version bump to bust all caches) ──────────────────

const CACHE_VERSION = "v1";

// ── TTL constants (seconds) ─────────────────────────────────────────────

export const CacheTTL = {
  /** User's server list — moderate change frequency */
  USER_SERVERS: 300, // 5 minutes
  /** Server metadata — rarely changes */
  SERVER: 600, // 10 minutes
  /** Server soundboard catalog — low write frequency */
  SERVER_SOUNDBOARD: 300, // 5 minutes
  /** Channel list for a server — rarely changes */
  SERVER_CHANNELS: 300, // 5 minutes
  /** Member list for a server — moderately changes */
  SERVER_MEMBERS: 120, // 2 minutes
  /** User profile data — rarely changes */
  USER_PROFILE: 600, // 10 minutes
  /** Invite code lookup — rarely changes, expires naturally */
  INVITE: 300, // 5 minutes
} as const;

// ── Cache key builders ──────────────────────────────────────────────────

export const CacheKey = {
  userServers: (userId: string) => `${CACHE_VERSION}:user:servers:${userId}`,
  server: (serverId: string) => `${CACHE_VERSION}:server:${serverId}`,
  serverSoundboard: (serverId: string) =>
    `${CACHE_VERSION}:server:soundboard:${serverId}`,
  serverChannels: (serverId: string) =>
    `${CACHE_VERSION}:server:channels:${serverId}`,
  serverMembers: (serverId: string) =>
    `${CACHE_VERSION}:server:members:${serverId}`,
  userProfile: (userId: string) => `${CACHE_VERSION}:user:${userId}`,
  invite: (code: string) => `${CACHE_VERSION}:invite:${code}`,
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
 * from "could not look". No KV binding at all is "not there": nothing could
 * have been written either.
 */
export async function cacheGetStrict<T>(key: string): Promise<T | null> {
  const kv = getKV();
  if (!kv) return null;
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
 * Write to KV cache with a TTL.
 * Uses `expirationTtl` (seconds) for automatic expiry.
 * Non-blocking — cache write failures never break the app.
 */
export async function cacheSet(
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  try {
    const kv = getKV();
    if (!kv) return;

    await kv.put(key, JSON.stringify(value), {
      expirationTtl: ttlSeconds,
    });
  } catch (e) {
    log.warn(`SET error for key="${key}":`, e);
  }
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
 * const servers = await cacheFetch(
 *   CacheKey.userServers(userId),
 *   CacheTTL.USER_SERVERS,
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
  // (servers, channels, members, soundboard) must see their own writes.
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
    cacheSet(key, fresh, ttl).catch(() => {});
    return fresh;
  }) as Promise<T>;
}

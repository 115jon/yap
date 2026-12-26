// ── Kova session cache ──────────────────────────────────────────────────────
// Every authenticated request asks Kova (get-session) who it is, a network
// call of its own. A found session is kept for `KOVA_SESSION_CACHE_TTL_S`:
//
//   layer 1  isolate memory, an LRU of `KOVA_SESSION_CACHE_MAX_ENTRIES`
//   layer 2  `caches.default` (shared by isolates), under a synthetic URL
//
// Only found identities are stored. `Unauthenticated` and `AuthUnavailable`
// are never cached: a sign-in must work on the next request, and an outage
// must not outlast Kova's recovery.
//
// Keys are the SHA-256 hex of `authorization + "\n" + cookie`: a raw token is
// never a key, a URL or a log field.
//
// Sign-out of a session Yap hears about (DELETE /api/sessions, the Kova
// webhook) is a revocation marker, kept in isolate memory and in KV for
// `KOVA_REVOCATION_TTL_S` (longer than any cached entry lives). A cached
// identity cached before its session's (or its user's) marker is refused.
// Layer 2 reads check KV; layer 1 reads check memory only, so a revocation
// handled by another isolate reaches this one within the 60 s TTL, not
// sooner. A sign-out Kova alone performs is not seen until the entry expires.
// A layer 2 read whose marker lookup fails (KV unreachable) is a miss: Kova is
// asked, since the entry may belong to a session that was signed out.
//
// What is stored is the projection in `storable`: the identity fields that
// callers read, never the session token, address or client string.
//
// Where the liveness layer is configured (server/session-liveness), the
// markers above are also recorded in a strongly consistent registry, and every
// served entry (either layer) and every app JWT additionally needs a recent
// "live" answer from it, so a sign-out reaches every isolate and colo within
// about two seconds instead of the 60 s above. An identity Kova just returned
// is checked against the registry too: Yap can end a session Kova never heard
// of. A registry that cannot answer sends each read back to the paths above.
// Without a live entry, the registry and the KV markers are read together and
// either one refuses (KV for at most 25 ms past a registry that did not):
// a revocation the registry failed to record is in KV.

import { cacheGetStrict, cacheSetStrict } from "@/lib/cache";
import type {
  KovaAuthSession,
  KovaAuthUser,
  KovaIdentity,
  SessionHeaders,
} from "@/server/kova-auth";
import { putKovaCache } from "@/server/kova-edge-cache";
import { JWT_CLOCK_SKEW_S } from "@/server/kova-jwt";
import {
  KOVA_REVOCATION_TTL_S,
  type Marker,
  type RevokeRequest,
} from "@/server/revocation-protocol";
import {
  liveLiveness,
  type Liveness,
  type LivenessIds,
} from "@/server/session-liveness";
import { currentTiming, type TimingCollector } from "@/server/timing";

export const KOVA_SESSION_CACHE_TTL_S = 60;
export const KOVA_SESSION_CACHE_MAX_ENTRIES = 5000;
/**
 * How much longer than a registry that did not refuse the KV markers are
 * waited for, when a request has no live entry (session-liveness).
 */
export const KV_BACKSTOP_WAIT_MS = 25;

type Settled<T> = { ok: true; value: T } | { ok: false };

/** Never rejects: what the work gave, or that it failed. */
function settle<T>(work: Promise<T>): Promise<Settled<T>> {
  return work.then(
    (value) => ({ ok: true, value }),
    () => ({ ok: false }),
  );
}
export { KOVA_REVOCATION_TTL_S };

// The path carries the shape of what is stored: a change to it starts a new
// key space, and entries of the old shape are never read.
const EDGE_CACHE_ORIGIN = "https://kova-session-cache.internal/v2";

/**
 * What is kept of an identity: only the fields something reads. Never the
 * session token, its address or its client string, which no caller needs
 * and which must not sit in a shared cache.
 */
function storable(identity: KovaIdentity): KovaIdentity {
  const { user, session } = identity;
  const kept: KovaAuthUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
    imageUrl: user.imageUrl,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    bio: user.bio,
    primaryEmailAddress: user.primaryEmailAddress
      ? { emailAddress: user.primaryEmailAddress.emailAddress }
      : user.primaryEmailAddress,
  };
  const keptSession: KovaAuthSession = {
    id: session.id,
    expiresAt: session.expiresAt,
    createdAt: session.createdAt,
  };
  return { user: kept, session: keptSession };
}

/**
 * Whether the identity's own session has ended: `expiresAt` is at or before
 * `now`. A session that says nothing, or something unreadable, is not expired
 * here: Kova decided that, and the entry's own TTL still bounds it.
 */
function sessionEnded(identity: KovaIdentity, now: number): boolean {
  const ms = timeMs(identity.session.expiresAt);
  return ms !== undefined && ms <= now;
}

/** A time Kova sent as a date, a number or a string, in ms; else undefined. */
function timeMs(value: string | number | Date | null | undefined) {
  if (value === undefined || value === null) return undefined;
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === "number"
        ? value
        : Number.isFinite(Number(value))
          ? Number(value)
          : Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** A session's and its user's revocation markers, from KV or the registry. */
interface Markers {
  readonly session?: Marker | null;
  readonly user?: Marker | null;
}

interface Entry {
  identity: KovaIdentity;
  cachedAt: number;
}

interface MemoryEntry extends Entry {
  expiresAt: number;
}

export interface SessionCacheDeps {
  /** Epoch ms. */
  readonly now: () => number;
  /** Layer 2. Null where the Cache API does not exist. */
  readonly edge: () => Cache | null;
  /** Throws when the store cannot be read; null is "no marker". */
  readonly kvGet: (key: string) => Promise<Marker | null>;
  /** Throws when the marker cannot be written. */
  readonly kvSet: (key: string, value: Marker, ttlS: number) => Promise<void>;
  /** The liveness layer, or null while it is not configured. */
  readonly liveness: () => Liveness | null;
  /** Resolves (with nothing) after `ms`. */
  readonly wait: (ms: number) => Promise<void>;
}

export interface SessionCache {
  /** The identity cached for this key, or null. */
  readonly get: (
    hash: string,
    timing?: TimingCollector,
    signal?: AbortSignal,
  ) => Promise<KovaIdentity | null>;
  /**
   * Whether an identity Kova just returned may be served and cached. False
   * only where the liveness layer is configured and its registry says the
   * session (or its user's sessions) was signed out here. A registry that
   * cannot answer is a yes, as without the layer.
   */
  readonly admit: (
    identity: KovaIdentity,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  readonly set: (hash: string, identity: KovaIdentity) => Promise<void>;
  /** Drops one key from both layers. */
  readonly evict: (hash: string) => Promise<void>;
  /** Refuses cached identities of this session id. */
  readonly revokeSession: (sessionId: string) => Promise<void>;
  /** Refuses cached identities of this user, except one session. */
  readonly revokeUser: (
    userId: string,
    exceptSessionId?: string,
  ) => Promise<void>;
  /**
   * Whether an app JWT (server/kova-jwt) is refused by a marker: its session
   * was signed out, or its user's sessions were (all of them, or all but
   * another one, issued before the marker). Unlike `get`, a marker that
   * cannot be read throws: no cached entry is at stake, only a token that
   * would otherwise pass unseen. A token's `iat` is Kova's clock and a marker's
   * time is this Worker's, so a token issued up to `JWT_CLOCK_SKEW_S` after a
   * user marker still counts as issued before it.
   */
  readonly tokenRevoked: (
    token: {
      readonly sub: string;
      readonly sid: string;
      readonly issuedAtMs: number;
    },
    signal?: AbortSignal,
  ) => Promise<boolean>;
}

/** SHA-256 hex of `authorization + "\n" + cookie`. */
export async function hashCredentials(
  headers: SessionHeaders,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    `${headers.authorization ?? ""}\n${headers.cookie ?? ""}`,
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function edgeUrl(hash: string): string {
  return `${EDGE_CACHE_ORIGIN}/${hash}`;
}

function liveEdge(): Cache | null {
  return typeof caches === "undefined"
    ? null
    : ((caches as unknown as { default?: Cache }).default ?? null);
}

const liveDeps: SessionCacheDeps = {
  now: () => Date.now(),
  edge: liveEdge,
  // A failed KV read throws: a marker that could not be read is not "absent".
  // Likewise a marker that could not be written is not "recorded".
  kvGet: (key) => cacheGetStrict<Marker>(key),
  kvSet: (key, value, ttlS) => cacheSetStrict(key, value, ttlS),
  liveness: liveLiveness,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function markerKey(kind: "session" | "user", id: string): string {
  return `kova-revoked:${kind}:${id}`;
}

export function createSessionCache(
  overrides: Partial<SessionCacheDeps> = {},
): SessionCache {
  const deps: SessionCacheDeps = { ...liveDeps, ...overrides };
  const ttlMs = KOVA_SESSION_CACHE_TTL_S * 1000;
  const markerTtlMs = KOVA_REVOCATION_TTL_S * 1000;

  // Insertion order is recency: a hit moves the entry to the end.
  const memory = new Map<string, MemoryEntry>();
  const markers = new Map<string, Marker>();
  // Track explicit evictions independently of memory's LRU. Only small
  // markers cross requests, never another request's pending write.
  const writes = new Set<{ hash: string; evicted: boolean }>();

  function remember(hash: string, entry: Entry) {
    memory.delete(hash);
    memory.set(hash, { ...entry, expiresAt: entry.cachedAt + ttlMs });
    while (memory.size > KOVA_SESSION_CACHE_MAX_ENTRIES) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      memory.delete(oldest);
    }
  }

  function memoryMarker(
    kind: "session" | "user",
    id: string,
  ): Marker | undefined {
    const key = markerKey(kind, id);
    const marker = markers.get(key);
    if (marker && deps.now() - marker.at > markerTtlMs) {
      markers.delete(key);
      return undefined;
    }
    return marker;
  }

  function refusedBy(
    entry: Entry,
    session: Marker | null | undefined,
    user: Marker | null | undefined,
  ): boolean {
    if (session && entry.cachedAt <= session.at) return true;
    if (
      user &&
      entry.cachedAt <= user.at &&
      (user.except === undefined || entry.identity.session.id !== user.except)
    ) {
      return true;
    }
    return false;
  }

  function refusedInMemory(entry: Entry): boolean {
    const sessionId = entry.identity.session.id;
    return refusedBy(
      entry,
      sessionId ? memoryMarker("session", sessionId) : undefined,
      memoryMarker("user", entry.identity.user.id),
    );
  }

  /** The KV markers of a session and its user. Throws when KV cannot answer. */
  async function readKvMarkers(
    ids: LivenessIds,
    timing?: TimingCollector,
  ): Promise<Markers> {
    const read = () =>
      Promise.all([
        ids.sid
          ? deps.kvGet(markerKey("session", ids.sid))
          : Promise.resolve(null),
        deps.kvGet(markerKey("user", ids.uid)),
      ]);
    const [session, user] = timing
      ? await timing.measure("kv", read)
      : await read();
    return { session, user };
  }

  async function refusedInKv(
    entry: Entry,
    timing?: TimingCollector,
  ): Promise<boolean> {
    const found = await readKvMarkers(
      { sid: entry.identity.session.id, uid: entry.identity.user.id },
      timing,
    );
    return refusedBy(entry, found.session, found.user);
  }

  /**
   * What the liveness layer says of these ids: "live" when their entry is
   * there. Otherwise the registry and the KV markers are read together, and
   * either one refusing is "refused": a revocation the registry failed to
   * record is only in KV, so the registry alone is not enough.
   *
   * The registry is the authority and KV only its backstop, so once the
   * registry has not refused, KV gets `KV_BACKSTOP_WAIT_MS` more and no
   * longer (a cold KV read can take ~100 ms). Both clear marks the entry
   * again; a clear registry with KV late or unreadable serves this request
   * without marking, so the next one reads KV again (by then warm). With the
   * registry unreadable KV decides, however long it takes; neither readable
   * is "unknown".
   */
  async function decide(
    liveness: Liveness,
    ids: LivenessIds,
    refuses: (found: Markers) => boolean,
    timing?: TimingCollector,
    signal?: AbortSignal,
  ): Promise<"live" | "refused" | "unknown"> {
    if (await liveness.isLive(ids, timing)) return "live";
    if (signal?.aborted) return "unknown";
    const checkedAt = deps.now();
    const kv = settle(readKvMarkers(ids, timing));
    const registry = await settle(liveness.check(ids));
    if (signal?.aborted) return "unknown";
    if (registry.ok && refuses(registry.value)) return "refused";
    const backstop = registry.ok
      ? await Promise.race([kv, deps.wait(KV_BACKSTOP_WAIT_MS)])
      : await kv;
    if (signal?.aborted) return "unknown";
    if (backstop?.ok && refuses(backstop.value)) return "refused";
    if (registry.ok && backstop?.ok) {
      await liveness.markLive(ids, checkedAt);
      return "live";
    }
    return registry.ok || backstop?.ok ? "live" : "unknown";
  }

  /**
   * What the liveness layer says of a cached entry: "live" (serve it),
   * "refused" (a marker refuses it), "unknown" (neither the registry nor KV
   * could answer) or "unchecked" (the layer is off, or the identity has no
   * session id to keep an entry under: use the paths without it).
   */
  async function liveVerdict(
    entry: Entry,
    timing?: TimingCollector,
    signal?: AbortSignal,
  ): Promise<"live" | "refused" | "unknown" | "unchecked"> {
    const liveness = deps.liveness();
    if (!liveness || !entry.identity.session.id) return "unchecked";
    return decide(
      liveness,
      { sid: entry.identity.session.id, uid: entry.identity.user.id },
      (found) => refusedBy(entry, found.session, found.user),
      timing,
      signal,
    );
  }

  function purgeMemory(matches: (identity: KovaIdentity) => boolean): void {
    for (const [hash, entry] of memory) {
      if (matches(entry.identity)) memory.delete(hash);
    }
  }

  function pruneMarkers() {
    if (markers.size <= KOVA_SESSION_CACHE_MAX_ENTRIES) return;
    const now = deps.now();
    for (const [key, marker] of markers) {
      if (now - marker.at > markerTtlMs) markers.delete(key);
    }
  }

  async function writeMarker(
    kind: "session" | "user",
    id: string,
    marker: Marker,
  ): Promise<void> {
    markers.set(markerKey(kind, id), marker);
    pruneMarkers();
    await deps.kvSet(markerKey(kind, id), marker, KOVA_REVOCATION_TTL_S);
  }

  async function evictEdge(hash: string): Promise<void> {
    try {
      await deps.edge()?.delete(edgeUrl(hash));
    } catch {
      // A cache that cannot delete still expires in 60 s.
    }
  }

  async function readEdge(
    hash: string,
    signal?: AbortSignal,
  ): Promise<Entry | null> {
    try {
      const response = await deps.edge()?.match(edgeUrl(hash));
      if (!response || signal?.aborted) return null;
      const body: unknown = await response.json();
      if (
        typeof body !== "object" ||
        body === null ||
        !("identity" in body) ||
        !("cachedAt" in body) ||
        typeof body.cachedAt !== "number"
      ) {
        return null;
      }
      const identity = body.identity as KovaIdentity;
      if (!identity?.user?.id || !identity.session) return null;
      return { identity, cachedAt: body.cachedAt };
    } catch {
      return null;
    }
  }

  /**
   * `writeKv`, then, where the liveness layer is on, the same revocation in
   * its registry and the purge of the entries it vouches with. The registry
   * is written even when KV is not (the layer never throws), and the KV error
   * still goes to the caller, who answers 503 and lets the client retry.
   */
  async function recorded(
    writeKv: () => Promise<void>,
    revocation: RevokeRequest,
  ): Promise<void> {
    let failure: unknown;
    let failed = false;
    try {
      await writeKv();
    } catch (error) {
      failure = error;
      failed = true;
    }
    await deps.liveness()?.revoke(revocation);
    if (failed) throw failure;
  }

  return {
    async get(hash, timing, signal) {
      const now = deps.now();

      const hot = memory.get(hash);
      if (hot) {
        if (
          now >= hot.expiresAt ||
          sessionEnded(hot.identity, now) ||
          refusedInMemory(hot)
        ) {
          memory.delete(hash);
          return null;
        }
        const verdict = await liveVerdict(hot, timing, signal);
        if (signal?.aborted) return null;
        if (verdict === "refused") {
          memory.delete(hash);
          await evictEdge(hash);
          return null;
        }
        memory.delete(hash);
        memory.set(hash, hot);
        return structuredClone(hot.identity);
      }

      const warm = await readEdge(hash, signal);
      if (!warm || signal?.aborted) return null;
      if (
        now >= warm.cachedAt + ttlMs ||
        sessionEnded(warm.identity, now) ||
        refusedInMemory(warm)
      ) {
        await evictEdge(hash);
        return null;
      }
      const verdict = await liveVerdict(warm, timing, signal);
      if (signal?.aborted) return null;
      if (verdict === "refused") {
        await evictEdge(hash);
        return null;
      }
      // No marker could be read: as below, a miss, and Kova is asked.
      if (verdict === "unknown") return null;
      if (verdict === "unchecked") {
        let refused: boolean;
        try {
          refused = await refusedInKv(warm, timing);
        } catch {
          // Revocation markers could not be read: this entry may be of a
          // signed-out session. A miss, so Kova is asked; the entry is kept
          // for when the markers can be read again.
          return null;
        }
        if (signal?.aborted) return null;
        if (refused) {
          await evictEdge(hash);
          return null;
        }
      }
      remember(hash, warm);
      return structuredClone(warm.identity);
    },

    async admit(identity, signal) {
      const liveness = deps.liveness();
      if (!liveness) return true;
      // Kova's answer is new, so a marker's time says nothing about the entry;
      // the session's own start does. A session signed out here never comes back.
      const startedAt = timeMs(identity.session.createdAt);
      const refuses = ({ session, user }: Markers) =>
        !!session ||
        (!!user &&
          startedAt !== undefined &&
          startedAt <= user.at &&
          (user.except === undefined || identity.session.id !== user.except));
      // Nothing readable is a yes, as without the layer.
      const verdict = await decide(
        liveness,
        { sid: identity.session.id, uid: identity.user.id },
        refuses,
        currentTiming(),
        signal,
      );
      return !signal?.aborted && verdict !== "refused";
    },

    async set(hash, given) {
      const entry: Entry = { identity: storable(given), cachedAt: deps.now() };
      remember(hash, entry);
      // Even permanently stalled writes cannot grow this set without bound.
      // At 5,000 such writes this isolate stops caching sessions at the edge.
      if (writes.size >= KOVA_SESSION_CACHE_MAX_ENTRIES) return;
      const write = { hash, evicted: false };
      writes.add(write);
      void putKovaCache(
        deps.edge,
        edgeUrl(hash),
        entry,
        KOVA_SESSION_CACHE_TTL_S,
        () => (write.evicted ? null : entry),
      ).then(() => writes.delete(write));
    },

    async evict(hash) {
      memory.delete(hash);
      for (const write of writes) {
        if (write.hash === hash) write.evicted = true;
      }
      await evictEdge(hash);
    },

    async tokenRevoked({ sub, sid, issuedAtMs }, signal) {
      // A signed-out session never comes back, whenever the token was made;
      // a user marker refuses what was made before it, bar its excepted session.
      const refused = (
        session: Marker | null | undefined,
        user: Marker | null | undefined,
      ) =>
        !!session ||
        refusedBy(
          {
            identity: { user: { id: sub }, session: { id: sid } },
            // Allow the clocks to differ: refuse on the side of the marker.
            cachedAt: issuedAtMs - JWT_CLOCK_SKEW_S * 1000,
          },
          null,
          user,
        );
      if (refused(memoryMarker("session", sid), memoryMarker("user", sub))) {
        return true;
      }
      const liveness = deps.liveness();
      if (liveness) {
        const verdict = await decide(
          liveness,
          { sid, uid: sub },
          (found) => refused(found.session, found.user),
          currentTiming(),
          signal,
        );
        if (signal?.aborted) return true;
        if (verdict !== "unknown") return verdict === "refused";
        // Neither could answer: KV is read once more below, and its error is
        // the caller's.
      }
      const [session, user] = await Promise.all([
        deps.kvGet(markerKey("session", sid)),
        deps.kvGet(markerKey("user", sub)),
      ]);
      return refused(session, user);
    },

    async revokeSession(sessionId) {
      purgeMemory((identity) => identity.session.id === sessionId);
      const at = deps.now();
      await recorded(() => writeMarker("session", sessionId, { at }), {
        kind: "session",
        id: sessionId,
        at,
      });
    },

    async revokeUser(userId, exceptSessionId) {
      purgeMemory(
        (identity) =>
          identity.user.id === userId &&
          (exceptSessionId === undefined ||
            identity.session.id !== exceptSessionId),
      );
      const at = deps.now();
      await recorded(
        () => writeMarker("user", userId, { at, except: exceptSessionId }),
        { kind: "user", id: userId, at, except: exceptSessionId },
      );
    },
  };
}

let live: SessionCache | undefined;

/** This isolate's cache over the live Cache API and KV. */
export function liveSessionCache(): SessionCache {
  live ??= createSessionCache();
  return live;
}

/** Drops one key (the SHA-256 hex) from both layers of the live cache. */
export function evictSession(hash: string): Promise<void> {
  return liveSessionCache().evict(hash);
}

/** Drops the entry for these headers from both layers of the live cache. */
export async function evictCredentials(headers: SessionHeaders): Promise<void> {
  await evictSession(await hashCredentials(headers));
}

/**
 * A session Yap signed out or heard was revoked. Never throws: a route that
 * already revoked must still answer.
 */
export async function revokeSessionId(sessionId: string): Promise<void> {
  await liveSessionCache()
    .revokeSession(sessionId)
    .catch(() => undefined);
}

/** Every session of this user (except one), as when the account is deleted. */
export async function revokeUserSessions(
  userId: string,
  exceptSessionId?: string,
): Promise<void> {
  await liveSessionCache()
    .revokeUser(userId, exceptSessionId)
    .catch(() => undefined);
}

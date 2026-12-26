// ── Session liveness ────────────────────────────────────────────────────────
// Revocation markers in KV reach another colo up to a minute late, so a
// session signed out in one place stayed usable elsewhere for that long. This
// layer shortens it to about two seconds, behind configuration.
//
// The authority is the revocation registry (realtime/revocation-registry-do):
// one Durable Object, read the same everywhere. Asking it on every request
// would cost a cross-colo round trip, so what it said is cached as presence:
//
//   "live" entry  one `caches.default` entry per session, put after the
//                 registry said neither the session nor its user is revoked.
//                 It carries a cache tag derived from the user (a hash, never
//                 the id), so one purge can reach all of a user's sessions
//   revocation    writes the registry, THEN purges: a session by the entry's
//                 URL, a user (all sessions, or all but one) by the tag. The
//                 purge evicts the entries in every colo within a fraction of
//                 a second
//   next request  finds no entry, asks the registry again, is refused (a
//                 session the registry does not refuse, such as the one kept
//                 by "sign out the others", simply marks itself live again)
//
// One entry per session, and none shared between sessions: a shared per-user
// entry, re-put by any session the registry still allows, would have kept a
// revoked sibling looking live.
//
// An isolate also remembers for `LIVENESS_MEMO_MS` that it just saw an entry,
// so a burst of requests costs one cache read. That memo is why a revocation
// handled by another isolate takes up to a second more here.
//
// Races: an entry is put only if the registry read that justified it is under
// `MARK_LIVE_MAX_AGE_MS` old, and the purge runs a second time
// `PURGE_AGAIN_DELAY_MS` later, to catch a request that read the registry just
// before the revocation and put after the first purge.
//
// Fail-safe: with the configuration absent this module does nothing
// (`liveLiveness()` is null) and sessions behave as before. A registry that
// cannot be reached is the caller's cue to use the KV markers, as before; and
// since a revocation the registry failed to record lives only in KV, a caller
// without a live entry reads both and refuses if either does. A revocation
// never throws: the callers still have an answer to give.
//
// The entries sit under `SESSION_LIVE_PATH_PREFIX` on the Worker's own origin,
// which the Worker answers 404 for (custom-server-entry): only the Cache API
// reads them, never a client.
//
// No token ever appears in a key, a URL or a log line.

import { env, waitUntil } from "cloudflare:workers";

import { clog } from "@/lib/console-logger";
import {
  type CheckRequest,
  type CheckResult,
  type Marker,
  type RevocationKind,
  type RevokeRequest,
} from "@/server/revocation-protocol";
import { measureCurrent, type TimingCollector } from "@/server/timing";

const log = clog("session-liveness");

/** An isolate takes an entry it saw this recently as still there. */
export const LIVENESS_MEMO_MS = 1000;
/**
 * A "live" entry is dropped by the cache after this long, purged or not.
 * Revocation works by purge, so this only bounds how long a purge that failed
 * (say, a revoked or rotated purge token) leaves a session usable; such a
 * failure is logged under `PURGE_FAILED_ALERT`, and the token is verified
 * hourly (`checkPurgeToken`).
 */
export const LIVE_ENTRY_TTL_S = 900;
/** The stable tag on the log line of a purge that failed every try. */
export const PURGE_FAILED_ALERT = "session_liveness_purge_failed";
/** The stable tag on the log line of a purge token that does not verify. */
export const PURGE_TOKEN_ALERT = "session_liveness_purge_token_invalid";
/** An entry is put only if the registry was read this recently. */
export const MARK_LIVE_MAX_AGE_MS = 2000;
/** The second purge, for a put that raced the first. */
export const PURGE_AGAIN_DELAY_MS = 5000;
/** A purge that fails is tried again this many more times. */
export const PURGE_RETRIES = 3;
const PURGE_BACKOFF_MS = 200;
const PURGE_TIMEOUT_MS = 5000;
/**
 * A registry that does not answer this fast is "unknown", and the KV markers
 * decide: an outage costs every miss this much, not more.
 */
export const REGISTRY_CHECK_TIMEOUT_MS = 400;
const REGISTRY_REVOKE_TIMEOUT_MS = 5000;
/** A registry write that fails is tried again this many more times. */
export const REGISTRY_REVOKE_RETRIES = 2;
const REGISTRY_REVOKE_BACKOFF_MS = 250;
const MEMO_MAX_ENTRIES = 5000;

/** The identity a liveness entry stands for. */
export interface LivenessIds {
  /** An identity without a session id has no entry, so no liveness. */
  readonly sid?: string;
  readonly uid: string;
}

/** Where revocations are recorded and read back, strongly consistent. */
export interface RevocationAuthority {
  /** Throws when the revocation was not recorded. */
  readonly revoke: (request: RevokeRequest) => Promise<void>;
  /** Throws when the registry cannot answer. */
  readonly check: (request: CheckRequest) => Promise<CheckResult>;
}

/** What one purge request evicts: entries by URL, or by cache tag. */
export type PurgeTarget =
  | { readonly files: readonly string[] }
  | { readonly tags: readonly string[] };

export interface LivenessDeps {
  /** Epoch ms. */
  readonly now: () => number;
  /** Null where the Cache API does not exist. */
  readonly edge: () => Cache | null;
  /** An https origin on the Worker's own zone, no trailing slash. */
  readonly origin: string;
  readonly authority: RevocationAuthority;
  /** One purge request. Throws when it did not succeed. */
  readonly purge: (target: PurgeTarget) => Promise<void>;
  readonly sleep: (ms: number) => Promise<void>;
  /** Keeps work running after the response; absent outside a request. */
  readonly waitUntil?: (work: Promise<unknown>) => void;
}

export interface Liveness {
  /**
   * Whether the session's entry is there: the registry said, recently, that
   * neither the session nor its user is revoked. False is "unknown", never
   * "revoked". Never throws.
   */
  readonly isLive: (
    ids: LivenessIds,
    timing?: TimingCollector,
  ) => Promise<boolean>;
  /** The registry's markers. Throws when it cannot answer. */
  readonly check: (ids: LivenessIds) => Promise<CheckResult>;
  /**
   * Records that the registry, read at `checkedAt`, did not refuse these ids.
   * Skipped when that read is too old to trust. Never throws.
   */
  readonly markLive: (ids: LivenessIds, checkedAt: number) => Promise<void>;
  /** Records a revocation in the registry, then purges. Never throws. */
  readonly revoke: (request: RevokeRequest) => Promise<void>;
}

/** Where the entries live on the Worker's origin; never served (404). */
export const SESSION_LIVE_PATH_PREFIX = "/__session-live/";

function entryUrl(origin: string, sid: string): string {
  return `${origin}${SESSION_LIVE_PATH_PREFIX}v2/session/${encodeURIComponent(sid)}`;
}

/**
 * The cache tag shared by all of a user's entries: a short hash, so no id is
 * ever in a tag, and a purge by it evicts every session of the user at once.
 */
export async function userTag(uid: string): Promise<string> {
  const bytes = new TextEncoder().encode(`yap/session-live/user\0${uid}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest.subarray(0, 16), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `slu-${hex}`;
}

export function createLiveness(deps: LivenessDeps): Liveness {
  // Entry URL -> when this isolate last saw the entry present (or put it).
  const memo = new Map<string, { at: number; uid: string }>();
  // "session:<id>" / "user:<id>" -> when this isolate purged it; a put from an
  // older registry read loses.
  const purgedAt = new Map<string, number>();

  function remember(url: string, uid: string, at: number) {
    memo.delete(url);
    memo.set(url, { at, uid });
    if (memo.size <= MEMO_MAX_ENTRIES) return;
    const now = deps.now();
    for (const [key, seen] of memo) {
      if (now - seen.at >= LIVENESS_MEMO_MS) memo.delete(key);
    }
    while (memo.size > MEMO_MAX_ENTRIES) {
      const oldest = memo.keys().next().value;
      if (oldest === undefined) break;
      memo.delete(oldest);
    }
  }

  /** Drops what this isolate remembers of the purged session or user. */
  function forget(kind: RevocationKind, id: string, at: number) {
    if (kind === "session") {
      memo.delete(entryUrl(deps.origin, id));
    } else {
      for (const [url, seen] of memo) {
        if (seen.uid === id) memo.delete(url);
      }
    }
    purgedAt.set(`${kind}:${id}`, at);
    for (const [key, when] of purgedAt) {
      if (at - when >= MARK_LIVE_MAX_AGE_MS) purgedAt.delete(key);
    }
  }

  async function purgeWithRetry(target: PurgeTarget): Promise<void> {
    for (let attempt = 0; attempt <= PURGE_RETRIES; attempt += 1) {
      try {
        await deps.purge(target);
        return;
      } catch (error) {
        if (attempt === PURGE_RETRIES) {
          // The message is a status or a network error: no token in it.
          log.error("Purge of liveness entries failed", {
            alert: PURGE_FAILED_ALERT,
            attempts: attempt + 1,
            error: error instanceof Error ? error.message : "unknown",
          });
          return;
        }
        await deps.sleep(PURGE_BACKOFF_MS * 2 ** attempt);
      }
    }
  }

  /**
   * The purge, and the second one that closes the race with a put from a read
   * made just before the revocation. With an execution context both run after
   * the response; without one the caller waits for the first.
   */
  async function purgeLive(
    target: PurgeTarget,
    kind: RevocationKind,
    id: string,
  ): Promise<void> {
    forget(kind, id, deps.now());
    const again = async () => {
      await deps.sleep(PURGE_AGAIN_DELAY_MS);
      forget(kind, id, deps.now());
      await purgeWithRetry(target);
    };
    const first = purgeWithRetry(target);
    const rest = first.then(again).catch(() => undefined);
    if (deps.waitUntil) {
      try {
        deps.waitUntil(rest);
        return;
      } catch {
        // No request in scope: wait for the first purge below.
      }
    }
    await first;
  }

  return {
    async isLive(ids, timing) {
      const started = timing?.now() ?? 0;
      let live = false;
      let desc: "memo" | "hit" | "miss" = "miss";
      if (ids.sid) {
        const url = entryUrl(deps.origin, ids.sid);
        const seen = memo.get(url);
        if (seen && deps.now() - seen.at < LIVENESS_MEMO_MS) {
          live = true;
          desc = "memo";
        } else {
          const done = timing?.hold("live");
          try {
            const found = await deps.edge()?.match(url);
            if (found) {
              live = true;
              desc = "hit";
              remember(url, ids.uid, deps.now());
            }
          } catch {
            // A cache that cannot be read says nothing: ask the registry.
          } finally {
            done?.();
          }
        }
      }
      timing?.record("live", timing.now() - started, desc);
      return live;
    },

    check: (ids) => deps.authority.check({ sid: ids.sid, uid: ids.uid }),

    async markLive(ids, checkedAt) {
      if (!ids.sid) return;
      if (deps.now() - checkedAt >= MARK_LIVE_MAX_AGE_MS) return;
      // Purged since that read (the session, or its user): the read may be of
      // the world before the revocation.
      if (
        (purgedAt.get(`session:${ids.sid}`) ?? -Infinity) >= checkedAt ||
        (purgedAt.get(`user:${ids.uid}`) ?? -Infinity) >= checkedAt
      ) {
        return;
      }
      try {
        const edge = deps.edge();
        if (!edge) return;
        const url = entryUrl(deps.origin, ids.sid);
        await edge.put(
          url,
          new Response(null, {
            headers: {
              "cache-control": `max-age=${LIVE_ENTRY_TTL_S}`,
              "cache-tag": await userTag(ids.uid),
            },
          }),
        );
        remember(url, ids.uid, checkedAt);
      } catch {
        // Not marked: the next request asks the registry again.
      }
    },

    async revoke(request) {
      // Order matters: a purge before the registry knows would let the next
      // request read "not revoked" and mark the session live again.
      for (let attempt = 0; attempt <= REGISTRY_REVOKE_RETRIES; attempt += 1) {
        try {
          await deps.authority.revoke(request);
          break;
        } catch (error) {
          if (attempt === REGISTRY_REVOKE_RETRIES) {
            log.error("Revocation not recorded in the registry", {
              kind: request.kind,
              attempts: attempt + 1,
              error: error instanceof Error ? error.message : "unknown",
            });
            break;
          }
          await deps.sleep(REGISTRY_REVOKE_BACKOFF_MS * 2 ** attempt);
        }
      }
      // Purged even then: a request that finds no entry reads the registry and
      // the KV markers together, and the KV marker refuses. A user's
      // sessions go by tag (the excepted one marks itself again after the
      // registry has not refused it); one session goes by URL.
      try {
        if (request.kind === "session") {
          await purgeLive(
            { files: [entryUrl(deps.origin, request.id)] },
            "session",
            request.id,
          );
        } else {
          await purgeLive(
            { tags: [await userTag(request.id)] },
            "user",
            request.id,
          );
        }
      } catch {
        // Never thrown to a caller that has an answer to give.
      }
    },
  };
}

// ── Live wiring ─────────────────────────────────────────────────────────────

export interface LivenessConfig {
  readonly origin: string;
  readonly zone: string;
  readonly token: string;
  readonly registry: DurableObjectNamespace;
}

/** The environment's configuration, or null: the layer is off. */
export function livenessConfig(): LivenessConfig | null {
  const bindings = env as unknown as {
    CACHE_PURGE_TOKEN?: string;
    CACHE_PURGE_ZONE?: string;
    REVOCATION_CACHE_ORIGIN?: string;
    REVOCATIONS?: DurableObjectNamespace;
  };
  const token = bindings.CACHE_PURGE_TOKEN?.trim();
  const zone = bindings.CACHE_PURGE_ZONE?.trim();
  const origin = bindings.REVOCATION_CACHE_ORIGIN?.trim().replace(/\/+$/, "");
  const registry = bindings.REVOCATIONS;
  if (!token || !zone || !origin || !registry) return null;
  if (!origin.startsWith("https://")) return null;
  return { origin, zone, token, registry };
}

async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function asMarker(value: unknown): Marker | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { at, except } = value as Record<string, unknown>;
  if (typeof at !== "number" || !Number.isFinite(at)) return undefined;
  return typeof except === "string" ? { at, except } : { at };
}

/**
 * The revocation registry Durable Object, one instance for everything. That is
 * the scale limit: every revocation and every liveness miss, from every colo,
 * goes to this one object. Plenty at our size; past it, shard by user id.
 */
export function registryAuthority(
  namespace: DurableObjectNamespace,
): RevocationAuthority {
  const call = async (path: string, body: unknown, timeoutMs: number) => {
    const stub = namespace.get(namespace.idFromName("global"));
    const response = await measureCurrent("do", () =>
      withTimeout(
        stub.fetch(`https://internal/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        timeoutMs,
        `registry ${path}`,
      ),
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`registry ${path}: ${response.status}`);
    }
    return response;
  };
  return {
    async revoke(request) {
      const response = await call(
        "revoke",
        request,
        REGISTRY_REVOKE_TIMEOUT_MS,
      );
      await response.body?.cancel();
    },
    async check(request) {
      const response = await call("check", request, REGISTRY_CHECK_TIMEOUT_MS);
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null) {
        throw new Error("registry check: unreadable answer");
      }
      const { session, user } = body as Record<string, unknown>;
      const result: CheckResult = {};
      const sessionMarker = asMarker(session);
      if (sessionMarker) result.session = sessionMarker;
      const userMarker = asMarker(user);
      if (userMarker) result.user = userMarker;
      return result;
    },
  };
}

/** One zone purge request, by URL or by tag. Throws unless it succeeded. */
export function zonePurger(
  config: Pick<LivenessConfig, "zone" | "token">,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): LivenessDeps["purge"] {
  return async (target) => {
    const response = await fetchImpl(
      `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(config.zone)}/purge_cache`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(target),
        signal: AbortSignal.timeout(PURGE_TIMEOUT_MS),
      },
    );
    await response.body?.cancel();
    if (!response.ok) throw new Error(`purge answered ${response.status}`);
  };
}

/**
 * Whether the configured purge token still verifies: an hourly check, so a
 * revoked or expired token shows up in the logs (under `PURGE_TOKEN_ALERT`)
 * rather than at the next sign-out. Nothing to check while the layer is off.
 * Throws when the token does not verify, so the job is recorded as failed.
 */
export async function checkPurgeToken(
  config: Pick<LivenessConfig, "token"> | null = livenessConfig(),
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<"off" | "ok"> {
  if (!config) return "off";
  let problem: string;
  try {
    const response = await fetchImpl(
      "https://api.cloudflare.com/client/v4/user/tokens/verify",
      {
        headers: { authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(PURGE_TIMEOUT_MS),
      },
    );
    const body = (await response.json().catch(() => null)) as {
      success?: boolean;
      result?: { status?: string };
    } | null;
    if (response.ok && body?.success && body.result?.status === "active") {
      return "ok";
    }
    problem = `answered ${response.status}, ${body?.result?.status ?? "no status"}`;
  } catch (error) {
    problem = error instanceof Error ? error.message : "unknown";
  }
  // The message is a status or a network error: no token in it.
  log.error("Purge token does not verify", {
    alert: PURGE_TOKEN_ALERT,
    problem,
  });
  throw new Error(`Purge token does not verify: ${problem}`);
}

function liveEdge(): Cache | null {
  return typeof caches === "undefined"
    ? null
    : ((caches as unknown as { default?: Cache }).default ?? null);
}

function keepAlive(work: Promise<unknown>): void {
  if (typeof waitUntil !== "function") throw new Error("no waitUntil");
  waitUntil(work);
}

let live: { config: LivenessConfig; liveness: Liveness } | undefined;

/**
 * This isolate's liveness layer over the live Cache API, registry and purge
 * API, or null while the configuration is incomplete. Kept for the isolate's
 * life, so the memo outlasts a request.
 */
export function liveLiveness(): Liveness | null {
  const config = livenessConfig();
  if (!config) return null;
  if (
    !live ||
    live.config.origin !== config.origin ||
    live.config.zone !== config.zone ||
    live.config.token !== config.token ||
    live.config.registry !== config.registry
  ) {
    live = {
      config,
      liveness: createLiveness({
        now: () => Date.now(),
        edge: liveEdge,
        origin: config.origin,
        authority: registryAuthority(config.registry),
        purge: zonePurger(config),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        waitUntil: typeof waitUntil === "function" ? keepAlive : undefined,
      }),
    };
  }
  return live.liveness;
}

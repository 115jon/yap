import { env } from "cloudflare:workers";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Unauthenticated } from "@/server/errors";
import {
  authenticate,
  KovaAuth,
  type KovaIdentity,
  type KovaOptions,
} from "@/server/kova-auth";
import {
  createSessionCache,
  hashCredentials,
  KV_BACKSTOP_WAIT_MS,
  type SessionCacheDeps,
} from "@/server/kova-session-cache";
import type {
  CheckRequest,
  CheckResult,
  Marker,
  RevokeRequest,
} from "@/server/revocation-protocol";
import {
  checkPurgeToken,
  createLiveness,
  LIVENESS_MEMO_MS,
  liveLiveness,
  livenessConfig,
  MARK_LIVE_MAX_AGE_MS,
  PURGE_AGAIN_DELAY_MS,
  PURGE_FAILED_ALERT,
  PURGE_RETRIES,
  PURGE_TOKEN_ALERT,
  REGISTRY_CHECK_TIMEOUT_MS,
  REGISTRY_REVOKE_RETRIES,
  registryAuthority,
  userTag,
  zonePurger,
  type Liveness,
  type PurgeTarget,
  type RevocationAuthority,
} from "@/server/session-liveness";
import { TimingCollector } from "@/server/timing";

const ORIGIN = "https://live.test";
const SESSION_URL = `${ORIGIN}/__session-live/v2/session/session-1`;
const sessionUrl = (sid: string) =>
  `${ORIGIN}/__session-live/v2/session/${encodeURIComponent(sid)}`;
const IDS = { sid: "session-1", uid: "user-1" };
const SIGNED_IN: KovaIdentity = {
  user: { id: "user-1" },
  session: { id: "session-1" },
};
const bearer = { authorization: "Bearer secret-token-1", cookie: null };

/** The Cache API of one colo: a map by URL. */
function fakeEdge() {
  const store = new Map<string, Response>();
  const calls = { match: 0, put: 0 };
  const edge = {
    match: async (url: string) => {
      calls.match += 1;
      return store.get(url)?.clone();
    },
    put: async (url: string, response: Response) => {
      calls.put += 1;
      store.set(url, response);
    },
    delete: async (url: string) => store.delete(url),
  } as unknown as Cache;
  return { edge, store, calls };
}

/** The registry: strongly consistent, shared by every isolate. */
function fakeAuthority() {
  const markers = new Map<string, Marker>();
  const log: string[] = [];
  const state = { failCheck: false, failRevoke: false };
  const authority: RevocationAuthority = {
    revoke: async (request: RevokeRequest) => {
      log.push(`revoke:${request.kind}`);
      if (state.failRevoke) throw new Error("registry down");
      const marker: Marker = { at: request.at };
      if (request.except !== undefined) marker.except = request.except;
      markers.set(`${request.kind}:${request.id}`, marker);
    },
    check: async (request: CheckRequest): Promise<CheckResult> => {
      log.push("check");
      if (state.failCheck) throw new Error("registry down");
      const result: CheckResult = {};
      const session = request.sid
        ? markers.get(`session:${request.sid}`)
        : undefined;
      if (session) result.session = session;
      const user = markers.get(`user:${request.uid}`);
      if (user) result.user = user;
      return result;
    },
  };
  return { authority, markers, log, state };
}

/**
 * One colo (a Cache API), one registry and one KV, and any number of
 * isolates over them, each with its own memory and its own memo.
 */
function fakeWorld() {
  const clock = { ms: 1_000_000 };
  const colo = fakeEdge();
  const registry = fakeAuthority();
  const kv = new Map<string, unknown>();
  const purges: Array<{ target: PurgeTarget; at: number }> = [];
  const sleeps: number[] = [];
  const background: Array<Promise<unknown>> = [];
  const state = {
    purgeFailures: 0,
    kvStale: false,
    kvDown: false,
    /** KV answers after this long; Infinity never answers. */
    kvDelayMs: 0,
    kvReads: 0,
  };

  function isolate(
    options: { liveness?: boolean; withWaitUntil?: boolean } = {},
  ) {
    const liveness: Liveness | null =
      options.liveness === false
        ? null
        : createLiveness({
            now: () => clock.ms,
            edge: () => colo.edge,
            origin: ORIGIN,
            authority: registry.authority,
            purge: async (target) => {
              registry.log.push("purge");
              purges.push({ target, at: clock.ms });
              if (state.purgeFailures > 0) {
                state.purgeFailures -= 1;
                throw new Error("purge answered 500");
              }
              // The edge evicts by URL or by the Cache-Tag the entry carries.
              for (const [url, response] of [...colo.store]) {
                const tag = response.headers.get("cache-tag") ?? "";
                if (
                  ("files" in target && target.files.includes(url)) ||
                  ("tags" in target && target.tags.includes(tag))
                ) {
                  colo.store.delete(url);
                }
              }
            },
            sleep: async (ms) => {
              sleeps.push(ms);
            },
            waitUntil:
              options.withWaitUntil === false
                ? undefined
                : (work) => {
                    background.push(work);
                  },
          });
    const deps: Partial<SessionCacheDeps> = {
      now: () => clock.ms,
      edge: () => colo.edge,
      // KV is eventually consistent: another colo may not see a marker yet.
      kvGet: async (key) => {
        state.kvReads += 1;
        if (state.kvDelayMs === Infinity) await new Promise(() => {});
        if (state.kvDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, state.kvDelayMs));
        }
        if (state.kvDown) throw new Error("kv down");
        return state.kvStale
          ? null
          : ((kv.get(key) as Marker | undefined) ?? null);
      },
      kvSet: async (key, value) => {
        kv.set(key, value);
      },
      liveness: () => liveness,
    };
    return { liveness, cache: createSessionCache(deps) };
  }

  return {
    clock,
    colo,
    registry,
    kv,
    purges,
    sleeps,
    background,
    state,
    isolate,
    settle: () => Promise.all(background.splice(0)),
  };
}

function fakeKova(identity: KovaIdentity = SIGNED_IN) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json(identity),
  );
  const options: KovaOptions = {
    url: "https://kova.test",
    publishableKey: "pk_test",
    timeout: "1 second",
    fetch,
  };
  return { fetch, options };
}

describe("configuration", () => {
  const bindings = env as unknown as Record<string, unknown>;
  afterEach(() => {
    for (const key of [
      "CACHE_PURGE_TOKEN",
      "CACHE_PURGE_ZONE",
      "REVOCATION_CACHE_ORIGIN",
      "REVOCATIONS",
    ]) {
      delete bindings[key];
    }
  });

  const registry = {} as DurableObjectNamespace;

  it("is off unless the token, zone, origin and registry are all set", () => {
    expect(livenessConfig()).toBeNull();
    expect(liveLiveness()).toBeNull();
    bindings.CACHE_PURGE_TOKEN = "t";
    bindings.CACHE_PURGE_ZONE = "z";
    bindings.REVOCATION_CACHE_ORIGIN = ORIGIN;
    expect(livenessConfig()).toBeNull();
    bindings.REVOCATIONS = registry;
    expect(livenessConfig()).toEqual({
      origin: ORIGIN,
      zone: "z",
      token: "t",
      registry,
    });
    expect(liveLiveness()).not.toBeNull();
    delete bindings.CACHE_PURGE_ZONE;
    expect(liveLiveness()).toBeNull();
  });

  it("wants an https origin and drops a trailing slash", () => {
    bindings.CACHE_PURGE_TOKEN = "t";
    bindings.CACHE_PURGE_ZONE = "z";
    bindings.REVOCATIONS = registry;
    bindings.REVOCATION_CACHE_ORIGIN = "http://live.test";
    expect(livenessConfig()).toBeNull();
    bindings.REVOCATION_CACHE_ORIGIN = `${ORIGIN}/`;
    expect(livenessConfig()?.origin).toBe(ORIGIN);
  });
});

describe("liveness entries", () => {
  it("vouches only after the authority did, and from the cache after that", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    expect(await liveness!.isLive(IDS)).toBe(false);

    await liveness!.markLive(IDS, w.clock.ms);
    expect([...w.colo.store.keys()]).toEqual([SESSION_URL]);
    const entry = w.colo.store.get(SESSION_URL)!;
    expect(entry.headers.get("cache-control")).toBe("max-age=900");
    // The tag is a hash of the user id: neither id is in it.
    const tag = entry.headers.get("cache-tag")!;
    expect(tag).toBe(await userTag("user-1"));
    expect(tag).toMatch(/^slu-[0-9a-f]{32}$/);

    // Another isolate of the colo reads the entries.
    expect(await w.isolate().liveness!.isLive(IDS)).toBe(true);
  });

  it("answers from isolate memory within the memo window, with no I/O", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.markLive(IDS, w.clock.ms);
    const before = w.colo.calls.match;

    w.clock.ms += LIVENESS_MEMO_MS - 1;
    expect(await liveness!.isLive(IDS)).toBe(true);
    expect(w.colo.calls.match).toBe(before);

    w.clock.ms += 2;
    expect(await liveness!.isLive(IDS)).toBe(true);
    expect(w.colo.calls.match).toBe(before + 1);
  });

  it("is unknown after the entries are purged", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.markLive(IDS, w.clock.ms);

    await liveness!.revoke({
      kind: "session",
      id: "session-1",
      at: w.clock.ms,
    });
    await w.settle();

    expect(w.colo.store.has(SESSION_URL)).toBe(false);
    expect(await liveness!.isLive(IDS)).toBe(false);
  });

  it("does not put an entry on an authority read older than two seconds", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    const checkedAt = w.clock.ms;
    w.clock.ms += MARK_LIVE_MAX_AGE_MS;

    await liveness!.markLive(IDS, checkedAt);
    expect(w.colo.calls.put).toBe(0);

    await liveness!.markLive(IDS, w.clock.ms - MARK_LIVE_MAX_AGE_MS + 1);
    expect(w.colo.calls.put).toBe(1);
  });

  it("does not put an entry on a read from before this isolate purged it", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    const checkedAt = w.clock.ms;
    await liveness!.revoke({
      kind: "session",
      id: "session-1",
      at: w.clock.ms,
    });
    await w.settle();

    await liveness!.markLive(IDS, checkedAt);
    expect(w.colo.calls.put).toBe(0);
  });

  it("treats a cache that throws as unknown", async () => {
    const liveness = createLiveness({
      now: () => 1,
      edge: () => {
        throw new Error("no cache");
      },
      origin: ORIGIN,
      authority: fakeAuthority().authority,
      purge: async () => undefined,
      sleep: async () => undefined,
    });
    expect(await liveness.isLive(IDS)).toBe(false);
    await expect(liveness.markLive(IDS, 1)).resolves.toBeUndefined();
  });

  it("has no entry, so no liveness, for a session without an id", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.markLive({ uid: "user-1" }, w.clock.ms);
    expect(w.colo.calls.put).toBe(0);
    expect(await liveness!.isLive({ uid: "user-1" })).toBe(false);
    expect(w.colo.calls.match).toBe(0);
  });

  it("tags every session of a user alike, and no two users alike", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.markLive({ sid: "a", uid: "user-1" }, w.clock.ms);
    await liveness!.markLive({ sid: "b", uid: "user-1" }, w.clock.ms);
    await liveness!.markLive({ sid: "c", uid: "user-2" }, w.clock.ms);
    const tag = (sid: string) =>
      w.colo.store.get(sessionUrl(sid))!.headers.get("cache-tag");
    expect(tag("a")).toBe(tag("b"));
    expect(tag("a")).not.toBe(tag("c"));
  });

  it("records a live segment with how it was answered", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    const timing = new TimingCollector(() => 0);
    await liveness!.isLive(IDS, timing);
    expect(timing.header({ total: false })).toBe('live;dur=0;desc="miss"');

    const hit = new TimingCollector(() => 0);
    await liveness!.markLive(IDS, w.clock.ms);
    await liveness!.isLive(IDS, hit);
    expect(hit.header({ total: false })).toBe('live;dur=0;desc="memo"');
  });

  it("keeps ids out of nothing but the path, URL-encoded", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.markLive({ sid: "a/b c", uid: "u?x" }, w.clock.ms);
    expect([...w.colo.store.keys()]).toEqual([
      `${ORIGIN}/__session-live/v2/session/a%2Fb%20c`,
    ]);
  });
});

describe("a revocation", () => {
  it("is recorded in the registry before the entries are purged", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.revoke({ kind: "user", id: "user-1", at: 5 });
    await w.settle();
    expect(w.registry.log.slice(0, 2)).toEqual(["revoke:user", "purge"]);
    expect(w.purges[0]?.target).toEqual({
      tags: [await userTag("user-1")],
    });
  });

  it("purges one session by URL", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.revoke({ kind: "session", id: "session-1", at: 5 });
    await w.settle();
    expect(w.purges[0]?.target).toEqual({ files: [SESSION_URL] });
  });

  it("purges a user's sessions by tag, the others' not", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    await liveness!.markLive({ sid: "a", uid: "user-1" }, w.clock.ms);
    await liveness!.markLive({ sid: "b", uid: "user-1" }, w.clock.ms);
    await liveness!.markLive({ sid: "c", uid: "user-2" }, w.clock.ms);

    await liveness!.revoke({ kind: "user", id: "user-1", at: w.clock.ms });
    await w.settle();

    expect([...w.colo.store.keys()]).toEqual([sessionUrl("c")]);
    // This isolate's memo of the user's sessions is gone too.
    expect(await liveness!.isLive({ sid: "a", uid: "user-1" })).toBe(false);
    expect(await liveness!.isLive({ sid: "b", uid: "user-1" })).toBe(false);
    expect(await liveness!.isLive({ sid: "c", uid: "user-2" })).toBe(true);
  });

  it("does not mark live on a read from before this isolate purged the user", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    const checkedAt = w.clock.ms;
    await liveness!.revoke({ kind: "user", id: "user-1", at: w.clock.ms });
    await w.settle();
    await liveness!.markLive(IDS, checkedAt);
    expect(w.colo.calls.put).toBe(0);
  });

  it("retries a failed purge, then purges again after a delay", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    w.state.purgeFailures = 2;

    await liveness!.revoke({ kind: "session", id: "session-1", at: 5 });
    await w.settle();

    // Two failures and a success, then the delayed one.
    expect(w.purges).toHaveLength(4);
    expect(w.sleeps).toEqual([200, 400, PURGE_AGAIN_DELAY_MS]);
  });

  it("gives up after the retries, logs, and does not throw", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    w.state.purgeFailures = 100;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      liveness!.revoke({ kind: "session", id: "session-1", at: 5 }),
    ).resolves.toBeUndefined();
    await w.settle();

    // The first run: one try and `PURGE_RETRIES` more; the delayed run: the same.
    expect(w.purges).toHaveLength(2 * (PURGE_RETRIES + 1));
    // Loud, under a tag an alert can match.
    expect(JSON.stringify(error.mock.calls)).toContain(PURGE_FAILED_ALERT);
    error.mockRestore();
  });

  it("retries the registry, then still purges and does not throw when it cannot record it", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    w.registry.state.failRevoke = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      liveness!.revoke({ kind: "session", id: "session-1", at: 5 }),
    ).resolves.toBeUndefined();
    await w.settle();

    expect(
      w.registry.log.filter((entry) => entry === "revoke:session"),
    ).toHaveLength(REGISTRY_REVOKE_RETRIES + 1);
    // Backs off between tries, and purges only after the last.
    expect(w.sleeps.slice(0, 2)).toEqual([250, 500]);
    expect(w.registry.log.indexOf("purge")).toBeGreaterThan(
      w.registry.log.lastIndexOf("revoke:session"),
    );
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("stops retrying once the registry records it", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate();
    let failures = 1;
    const revoke = w.registry.authority.revoke;
    (w.registry.authority as { revoke: typeof revoke }).revoke = async (
      request,
    ) => {
      if (failures-- > 0) throw new Error("blip");
      await revoke(request);
    };
    await liveness!.revoke({ kind: "session", id: "session-1", at: 5 });
    expect(w.registry.markers.has("session:session-1")).toBe(true);
    expect(w.sleeps[0]).toBe(250);
  });

  it("waits for the first purge, and leaves the second, with no execution context", async () => {
    const w = fakeWorld();
    const { liveness } = w.isolate({ withWaitUntil: false });
    await liveness!.revoke({ kind: "session", id: "session-1", at: 5 });
    // The fake sleep is instant, so the delayed purge may already have run.
    expect(w.purges.length).toBeGreaterThanOrEqual(1);
    await vi.waitFor(() => expect(w.purges).toHaveLength(2));
    expect(w.sleeps).toContain(PURGE_AGAIN_DELAY_MS);
  });
});

describe("checkPurgeToken", () => {
  const verify = (status: number, body: unknown) =>
    vi.fn<typeof fetch>(async () => Response.json(body, { status }));

  it("checks nothing while the layer is off", async () => {
    const fetchImpl = verify(200, {});
    await expect(checkPurgeToken(null, fetchImpl)).resolves.toBe("off");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("passes an active token, sent in a header only", async () => {
    const fetchImpl = verify(200, {
      success: true,
      result: { status: "active" },
    });
    await expect(
      checkPurgeToken({ token: "purge-secret" }, fetchImpl),
    ).resolves.toBe("ok");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).not.toContain("purge-secret");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer purge-secret",
    );
  });

  it("throws and logs under its alert tag for a dead token, without the token", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const fetchImpl of [
      verify(401, { success: false }),
      verify(200, { success: true, result: { status: "disabled" } }),
      vi.fn<typeof fetch>(async () => {
        throw new Error("network down");
      }),
    ]) {
      error.mockClear();
      const run = checkPurgeToken({ token: "purge-secret" }, fetchImpl);
      await expect(run).rejects.toThrow("does not verify");
      await run.catch((thrown: Error) =>
        expect(thrown.message).not.toContain("purge-secret"),
      );
      const logged = JSON.stringify(error.mock.calls);
      expect(logged).toContain(PURGE_TOKEN_ALERT);
      expect(logged).not.toContain("purge-secret");
    }
    error.mockRestore();
  });
});

describe("zonePurger", () => {
  it("posts the URLs with the token in a header only", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}"));
    await zonePurger(
      { zone: "zone 1", token: "secret-token" },
      fetchMock,
    )({ files: [SESSION_URL] });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://api.cloudflare.com/client/v4/zones/zone%201/purge_cache",
    );
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ files: [SESSION_URL] });
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer secret-token",
    );
    expect(String(url)).not.toContain("secret-token");
  });

  it("posts a tag purge as it is", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}"));
    await zonePurger(
      { zone: "z", token: "t" },
      fetchMock,
    )({ tags: ["slu-ab"] });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      tags: ["slu-ab"],
    });
  });

  it("throws on a non-2xx answer without the token in the message", async () => {
    const purge = zonePurger(
      { zone: "z", token: "secret-token" },
      async () => new Response("{}", { status: 403 }),
    );
    const failure = await purge({ files: [SESSION_URL] }).catch(
      (error: Error) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("purge answered 403");
  });
});

describe("registryAuthority", () => {
  function namespace(answer: (path: string, body: unknown) => Response) {
    const calls: Array<{ name: string; path: string; body: unknown }> = [];
    const ns = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (url: string, init: RequestInit) => {
          const path = new URL(url).pathname;
          const body = JSON.parse(String(init.body));
          calls.push({ name, path, body });
          return answer(path, body);
        },
      }),
    } as unknown as DurableObjectNamespace;
    return { ns, calls };
  }

  it("asks the one global instance and reads its markers", async () => {
    const { ns, calls } = namespace(() =>
      Response.json({ session: { at: 5 }, user: { at: 6, except: "s" } }),
    );
    const found = await registryAuthority(ns).check(IDS);
    expect(found).toEqual({ session: { at: 5 }, user: { at: 6, except: "s" } });
    expect(calls[0]).toMatchObject({
      name: "global",
      path: "/check",
      body: IDS,
    });
  });

  it("gives up on a check after the short timeout, so KV decides", async () => {
    vi.useFakeTimers();
    try {
      const ns = {
        idFromName: (name: string) => name,
        get: () => ({ fetch: () => new Promise<Response>(() => {}) }),
      } as unknown as DurableObjectNamespace;
      const check = registryAuthority(ns).check(IDS);
      const settled = expect(check).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(REGISTRY_CHECK_TIMEOUT_MS);
      await settled;
      expect(REGISTRY_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(400);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws on an error status or an unreadable answer", async () => {
    await expect(
      registryAuthority(
        namespace(() => new Response("x", { status: 500 })).ns,
      ).check(IDS),
    ).rejects.toThrow();
    await expect(
      registryAuthority(namespace(() => Response.json("nope")).ns).check(IDS),
    ).rejects.toThrow();
    await expect(
      registryAuthority(
        namespace(() => new Response("x", { status: 500 })).ns,
      ).revoke({
        kind: "session",
        id: "s",
        at: 1,
      }),
    ).rejects.toThrow();
  });
});

describe("the session cache with the layer off", () => {
  it("never touches the registry, the purge or the entries", async () => {
    const w = fakeWorld();
    const { cache } = w.isolate({ liveness: false });
    const kova = fakeKova();
    const run = () =>
      Effect.runPromise(
        authenticate(bearer).pipe(
          Effect.provide(KovaAuth.layerWith(kova.options, { cached: cache })),
        ),
      );

    await run();
    await run();
    await cache.revokeSession("session-1");
    await cache.revokeUser("user-1");
    expect(
      await cache.tokenRevoked({
        sub: "user-1",
        sid: "session-1",
        issuedAtMs: 1,
      }),
    ).toBe(true);

    expect(w.registry.log).toEqual([]);
    expect(w.purges).toEqual([]);
    expect(
      [...w.colo.store.keys()].every((url) => !url.includes("__session-live")),
    ).toBe(true);
    expect(kova.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("the session cache with the layer on", () => {
  it("refuses a session signed out in another isolate within about a second", async () => {
    const w = fakeWorld();
    const first = w.isolate();
    const second = w.isolate();
    // A KV that has not caught up: only the registry knows.
    w.state.kvStale = true;

    // The first isolate admits the session and holds it in memory.
    const hash = await hashCredentials(bearer);
    expect(await first.cache.admit(SIGNED_IN)).toBe(true);
    await first.cache.set(hash, SIGNED_IN);
    expect(await first.cache.get(hash)).toMatchObject({
      user: { id: "user-1" },
    });

    // Sign-out is handled by the other isolate (its own memory, same registry).
    w.clock.ms += 10;
    await second.cache.revokeSession("session-1");
    await w.settle();

    // The first isolate's memo is up to a second stale ...
    expect(await first.cache.get(hash)).not.toBeNull();
    // ... and then it asks, finds no entry, and is refused by the registry.
    w.clock.ms += LIVENESS_MEMO_MS + 100;
    expect(await first.cache.get(hash)).toBeNull();
    expect(await first.cache.get(hash)).toBeNull();
  });

  it("refuses a colo-cached entry once the registry has the marker", async () => {
    const w = fakeWorld();
    const hash = await hashCredentials(bearer);
    const writer = w.isolate();
    await writer.cache.admit(SIGNED_IN);
    await writer.cache.set(hash, SIGNED_IN);
    w.state.kvStale = true;

    w.clock.ms += 10;
    await w.isolate().cache.revokeSession("session-1");
    await w.settle();

    const fresh = w.isolate();
    expect(await fresh.cache.get(hash)).toBeNull();
    expect(
      w.colo.store.has(`https://kova-session-cache.internal/v2/${hash}`),
    ).toBe(false);
  });

  it("serves a live entry without reading KV", async () => {
    const w = fakeWorld();
    const hash = await hashCredentials(bearer);
    const { cache } = w.isolate();
    await cache.admit(SIGNED_IN);
    await cache.set(hash, SIGNED_IN);
    const kvGet = vi.fn(async () => null);
    const other = createSessionCache({
      now: () => w.clock.ms,
      edge: () => w.colo.edge,
      kvGet,
      kvSet: async () => undefined,
      liveness: () => w.isolate().liveness,
    });
    expect(await other.get(hash)).toMatchObject({ user: { id: "user-1" } });
    expect(kvGet).not.toHaveBeenCalled();
  });

  it("falls back to the KV markers for a colo entry when the registry throws", async () => {
    const w = fakeWorld();
    const hash = await hashCredentials(bearer);
    await w.isolate({ liveness: false }).cache.set(hash, SIGNED_IN);
    w.registry.state.failCheck = true;

    const { cache } = w.isolate();
    expect(await cache.get(hash)).not.toBeNull();

    w.clock.ms += 10;
    w.kv.set("kova-revoked:session:session-1", { at: w.clock.ms });
    const another = w.isolate();
    expect(await another.cache.get(hash)).toBeNull();
  });

  it("serves a memory entry when the registry throws, as before", async () => {
    const w = fakeWorld();
    const hash = await hashCredentials(bearer);
    const { cache } = w.isolate();
    await cache.set(hash, SIGNED_IN);
    w.registry.state.failCheck = true;
    expect(await cache.get(hash)).not.toBeNull();
  });

  it("refuses an identity Kova returns for a session signed out here", async () => {
    const w = fakeWorld();
    const kova = fakeKova();
    const { cache } = w.isolate();
    w.clock.ms += 10;
    await w.isolate().cache.revokeSession("session-1");
    await w.settle();
    w.clock.ms += 10;

    const result = await Effect.runPromise(
      authenticate(bearer).pipe(
        Effect.map(() => "served" as const),
        Effect.catch((error) =>
          Effect.succeed(
            error instanceof Unauthenticated ? error._tag : "other",
          ),
        ),
        Effect.provide(KovaAuth.layerWith(kova.options, { cached: cache })),
      ),
    );

    expect(result).not.toBe("served");
    expect(result).toBe("Unauthenticated");
    // Nothing was cached for it.
    expect(
      [...w.colo.store.keys()].some((url) =>
        url.includes("kova-session-cache"),
      ),
    ).toBe(false);
  });

  it("admits and marks live a session the registry has no marker for", async () => {
    const w = fakeWorld();
    const { cache } = w.isolate();
    expect(await cache.admit(SIGNED_IN)).toBe(true);
    expect([...w.colo.store.keys()]).toEqual([SESSION_URL]);
  });

  it("refuses a Kova identity older than its user's marker, bar the excepted session", async () => {
    const w = fakeWorld();
    const { cache } = w.isolate();
    const created = w.clock.ms - 1000;
    const identity = (id: string): KovaIdentity => ({
      user: { id: "user-1" },
      session: { id, createdAt: created },
    });
    await cache.revokeUser("user-1", "keep");
    await w.settle();

    expect(await cache.admit(identity("other"))).toBe(false);
    expect(await cache.admit(identity("keep"))).toBe(true);
    // A session begun after the marker is a new sign-in.
    expect(
      await cache.admit({
        user: { id: "user-1" },
        session: { id: "later", createdAt: w.clock.ms + 1 },
      }),
    ).toBe(true);
  });

  it("admits from the live entry without asking the registry or KV", async () => {
    const w = fakeWorld();
    expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(true);
    w.registry.log.length = 0;
    w.state.kvDown = true;

    expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(true);
    expect(w.registry.log).toEqual([]);
  });

  it("refuses a session whose revocation the registry failed to record, from its KV marker", async () => {
    const w = fakeWorld();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const hash = await hashCredentials(bearer);
    const holder = w.isolate();
    expect(await holder.cache.admit(SIGNED_IN)).toBe(true);
    await holder.cache.set(hash, SIGNED_IN);

    // Sign-out: KV gets the marker, the registry write fails every try.
    w.clock.ms += 10;
    w.registry.state.failRevoke = true;
    await w.isolate().cache.revokeSession("session-1");
    await w.settle();
    expect(w.registry.markers.size).toBe(0);
    w.clock.ms += LIVENESS_MEMO_MS + 100;

    // The registry has no marker, so it alone would say live; KV refuses.
    expect(await holder.cache.get(hash)).toBeNull();
    expect(await w.isolate().cache.get(hash)).toBeNull();
    expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(false);
    expect(
      await w.isolate().cache.tokenRevoked({
        sub: "user-1",
        sid: "session-1",
        issuedAtMs: w.clock.ms - 60_000,
      }),
    ).toBe(true);
    // And nothing marked it live again.
    expect(w.colo.store.has(SESSION_URL)).toBe(false);
    error.mockRestore();
  });

  it("admits without marking when KV cannot answer and the registry has no marker", async () => {
    const w = fakeWorld();
    w.state.kvDown = true;
    expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(true);
    expect(w.colo.store.has(SESSION_URL)).toBe(false);
  });

  describe("KV as the registry's backstop", () => {
    it("serves without marking when KV is slower than the cap, and reads it again next time", async () => {
      const w = fakeWorld();
      w.state.kvDelayMs = Infinity;
      const started = Date.now();
      expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(true);
      expect(Date.now() - started).toBeLessThan(KV_BACKSTOP_WAIT_MS + 200);
      expect(w.colo.store.has(SESSION_URL)).toBe(false);

      // Not marked, so the next request asks both again ...
      w.state.kvDelayMs = 0;
      w.registry.log.length = 0;
      expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(true);
      expect(w.registry.log).toEqual(["check"]);
      // ... and with KV in time, marks the entry.
      expect(w.colo.store.has(SESSION_URL)).toBe(true);
    });

    it("refuses on a KV marker that answers within the cap", async () => {
      const w = fakeWorld();
      w.kv.set("kova-revoked:session:session-1", { at: w.clock.ms });
      w.state.kvDelayMs = 5;
      expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(false);
      expect(w.colo.store.has(SESSION_URL)).toBe(false);
    });

    it("waits for KV past the cap when the registry cannot answer", async () => {
      const w = fakeWorld();
      w.registry.state.failCheck = true;
      w.kv.set("kova-revoked:session:session-1", { at: w.clock.ms });
      w.state.kvDelayMs = KV_BACKSTOP_WAIT_MS + 40;
      expect(await w.isolate().cache.admit(SIGNED_IN)).toBe(false);
    });

    it("refuses a cached entry and a JWT on a slow-but-in-time KV marker too", async () => {
      const w = fakeWorld();
      const hash = await hashCredentials(bearer);
      await w.isolate({ liveness: false }).cache.set(hash, SIGNED_IN);
      w.clock.ms += 10;
      w.kv.set("kova-revoked:session:session-1", { at: w.clock.ms });
      w.state.kvDelayMs = 5;
      expect(await w.isolate().cache.get(hash)).toBeNull();
      expect(
        await w.isolate().cache.tokenRevoked({
          sub: "user-1",
          sid: "session-1",
          issuedAtMs: w.clock.ms - 60_000,
        }),
      ).toBe(true);
    });
  });

  it("admits when the registry cannot answer, as without the layer", async () => {
    const w = fakeWorld();
    const { cache } = w.isolate();
    w.registry.state.failCheck = true;
    expect(await cache.admit(SIGNED_IN)).toBe(true);
    expect(w.colo.calls.put).toBe(0);
  });
});

describe("app JWTs with the layer on", () => {
  const token = { sub: "user-1", sid: "session-1", issuedAtMs: 1_000_000 };

  it("skips the registry and the KV markers once the session is live", async () => {
    const w = fakeWorld();
    const kvGet = vi.fn(async () => null);
    const { liveness } = w.isolate();
    const cache = createSessionCache({
      now: () => w.clock.ms,
      edge: () => w.colo.edge,
      kvGet,
      kvSet: async () => undefined,
      liveness: () => liveness,
    });

    // The first, with no entry yet, reads the registry and KV together ...
    expect(await cache.tokenRevoked(token)).toBe(false);
    expect(kvGet).toHaveBeenCalledTimes(2);
    kvGet.mockClear();
    // ... and once it is live, neither.
    expect(await cache.tokenRevoked(token)).toBe(false);
    expect(kvGet).not.toHaveBeenCalled();
    // The second answer came from memory: one registry read in all.
    expect(w.registry.log.filter((entry) => entry === "check")).toHaveLength(1);
  });

  it("refuses a token revoked in the registry once its live entry is purged", async () => {
    const w = fakeWorld();
    w.state.kvStale = true;
    const verifying = w.isolate();
    expect(await verifying.cache.tokenRevoked(token)).toBe(false);

    w.clock.ms += 10;
    await w.isolate().cache.revokeSession("session-1");
    await w.settle();
    w.clock.ms += LIVENESS_MEMO_MS + 1;

    expect(await verifying.cache.tokenRevoked(token)).toBe(true);
  });

  it("applies the user marker with the clock-skew rule", async () => {
    const w = fakeWorld();
    const { cache } = w.isolate();
    await cache.revokeUser("user-1", "other-session");
    await w.settle();
    expect(
      await cache.tokenRevoked({ ...token, issuedAtMs: w.clock.ms - 1 }),
    ).toBe(true);
    expect(
      await cache.tokenRevoked({ ...token, issuedAtMs: w.clock.ms + 600_000 }),
    ).toBe(false);
  });

  it("falls back to the KV markers when the registry throws", async () => {
    const w = fakeWorld();
    w.registry.state.failCheck = true;
    const { cache } = w.isolate();
    expect(await cache.tokenRevoked(token)).toBe(false);
    w.kv.set("kova-revoked:session:session-1", { at: 1 });
    expect(await cache.tokenRevoked(token)).toBe(true);
  });

  it("still throws when neither the registry nor KV can answer", async () => {
    const w = fakeWorld();
    w.registry.state.failCheck = true;
    const cache = createSessionCache({
      now: () => w.clock.ms,
      edge: () => w.colo.edge,
      kvGet: async () => {
        throw new Error("kv down");
      },
      kvSet: async () => undefined,
      liveness: () => w.isolate().liveness,
    });
    await expect(cache.tokenRevoked(token)).rejects.toThrow("kv down");
  });
});

describe("revoking through the session cache", () => {
  it("writes KV, then the registry, then purges", async () => {
    const w = fakeWorld();
    const { cache } = w.isolate();
    await cache.revokeSession("session-1");
    await w.settle();
    expect(w.kv.has("kova-revoked:session:session-1")).toBe(true);
    expect(w.registry.markers.has("session:session-1")).toBe(true);
    expect(w.registry.log.slice(0, 2)).toEqual(["revoke:session", "purge"]);
  });

  it("records a user revocation with its excepted session", async () => {
    const w = fakeWorld();
    const { cache } = w.isolate();
    await cache.revokeUser("user-1", "keep");
    await w.settle();
    expect(w.registry.markers.get("user:user-1")).toMatchObject({
      except: "keep",
    });
    expect(w.purges[0]?.target).toEqual({ tags: [await userTag("user-1")] });
  });

  it("still throws the KV error, after recording in the registry", async () => {
    const w = fakeWorld();
    const liveness = w.isolate().liveness;
    const cache = createSessionCache({
      now: () => w.clock.ms,
      edge: () => w.colo.edge,
      kvGet: async () => null,
      kvSet: async () => {
        throw new Error("kv down");
      },
      liveness: () => liveness,
    });
    await expect(cache.revokeSession("session-1")).rejects.toThrow("kv down");
    expect(w.registry.markers.has("session:session-1")).toBe(true);
  });
});

describe("signing out every other session of a user", () => {
  const identity = (sid: string): KovaIdentity => ({
    user: { id: "user-1" },
    session: { id: sid },
  });
  const credentials = (sid: string) => ({
    authorization: `Bearer token-of-${sid}`,
    cookie: null,
  });

  /** Both sessions served and live; "other" signs out everything but A. */
  async function setup() {
    const w = fakeWorld();
    // A KV that has not caught up: only the registry and the purge matter.
    w.state.kvStale = true;
    const serving = w.isolate();
    const hashes = {
      A: await hashCredentials(credentials("A")),
      X: await hashCredentials(credentials("X")),
    };
    for (const sid of ["A", "X"] as const) {
      expect(await serving.cache.admit(identity(sid))).toBe(true);
      await serving.cache.set(hashes[sid], identity(sid));
      expect(await serving.cache.get(hashes[sid])).not.toBeNull();
    }
    w.clock.ms += 10;
    await w.isolate().cache.revokeUser("user-1", "A");
    await w.settle();
    return { w, serving, hashes };
  }

  it("refuses the other session even after the kept one marks itself live again", async () => {
    const { w, serving, hashes } = await setup();

    // The kept session's next request, in another isolate of the colo: the
    // registry does not refuse it, so it puts its own entry again.
    w.clock.ms += 10;
    const keeper = w.isolate();
    expect(await keeper.cache.get(hashes.A)).not.toBeNull();
    expect(w.colo.store.has(sessionUrl("A"))).toBe(true);
    // Nothing that vouches for X came back with it.
    expect(w.colo.store.has(sessionUrl("X"))).toBe(false);

    // X's isolate may take its memo for up to a second, then it is refused.
    w.clock.ms += LIVENESS_MEMO_MS + 1;
    expect(await serving.cache.get(hashes.X)).toBeNull();
    expect(await w.isolate().cache.get(hashes.X)).toBeNull();
    expect(await serving.cache.get(hashes.A)).not.toBeNull();
  });

  it("refuses the other session's app JWT after the kept one's passes again", async () => {
    const w = fakeWorld();
    w.state.kvStale = true;
    const serving = w.isolate();
    const token = (sid: string) => ({
      sub: "user-1",
      sid,
      issuedAtMs: w.clock.ms,
    });
    expect(await serving.cache.tokenRevoked(token("A"))).toBe(false);
    expect(await serving.cache.tokenRevoked(token("X"))).toBe(false);

    const issued = { A: token("A"), X: token("X") };
    w.clock.ms += 10;
    await w.isolate().cache.revokeUser("user-1", "A");
    await w.settle();

    w.clock.ms += 10;
    expect(await w.isolate().cache.tokenRevoked(issued.A)).toBe(false);
    expect(w.colo.store.has(sessionUrl("A"))).toBe(true);

    w.clock.ms += LIVENESS_MEMO_MS + 1;
    expect(await serving.cache.tokenRevoked(issued.X)).toBe(true);
    expect(await w.isolate().cache.tokenRevoked(issued.X)).toBe(true);
    expect(await serving.cache.tokenRevoked(issued.A)).toBe(false);
  });
});

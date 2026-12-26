import { waitUntil } from "cloudflare:workers";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { AuthUnavailable, Unauthenticated } from "@/server/errors";
import {
  authenticate,
  KovaAuth,
  type Credentials,
  type KovaOptions,
} from "@/server/kova-auth";
import {
  createSessionCache,
  hashCredentials,
  KOVA_SESSION_CACHE_MAX_ENTRIES,
  KOVA_SESSION_CACHE_TTL_S,
  type SessionCacheDeps,
} from "@/server/kova-session-cache";
import type { CheckResult } from "@/server/revocation-protocol";
import { RequestTiming, TimingCollector } from "@/server/timing";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const SIGNED_IN = {
  user: { id: "user-1" },
  session: { id: "session-1" },
};

const bearer: Credentials = {
  authorization: "Bearer secret-token-1",
  cookie: null,
};

const cookieOnly: Credentials = {
  authorization: null,
  cookie: "kova.session=abc",
};

/** A Cache API stand-in: a map by URL. Shared between caches to model a colo. */
function fakeEdge() {
  const store = new Map<string, Response>();
  const edge = {
    match: async (url: string) => store.get(url)?.clone(),
    put: async (url: string, response: Response) => {
      store.set(url, response);
    },
    delete: async (url: string) => store.delete(url),
  } as unknown as Cache;
  return { edge, store };
}

function fakeWorld() {
  const clock = { ms: 1_000_000 };
  const { edge, store } = fakeEdge();
  const kv = new Map<string, unknown>();
  const deps: Partial<SessionCacheDeps> = {
    now: () => clock.ms,
    edge: () => edge,
    kvGet: async (key) => (kv.get(key) as never) ?? null,
    kvSet: async (key, value) => {
      kv.set(key, value);
    },
  };
  return { clock, edge, store, kv, deps };
}

/** A fake Kova: answers each call in turn, the last one forever. */
function fakeKova(...answers: Array<Response | Error>) {
  let calls = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const answer = answers[Math.min(calls++, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    return answer.clone();
  });
  const options: KovaOptions = {
    url: "https://kova.test",
    publishableKey: "pk_test",
    timeout: "1 second",
    fetch,
  };
  return { fetch, options };
}

function lookup(
  options: KovaOptions,
  cache: ReturnType<typeof createSessionCache>,
  credentials: Credentials = bearer,
) {
  return Effect.runPromise(
    authenticate(credentials).pipe(
      Effect.map((identity) => ({ ok: true as const, identity })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      Effect.provide(KovaAuth.layerWith(options, { cached: cache })),
    ),
  );
}

describe("session cache", () => {
  it.each([SIGNED_IN, { ...SIGNED_IN, session: {} }])(
    "a delayed put cannot restore an evicted session %j",
    async (identity) => {
      const w = fakeWorld();
      const cache = createSessionCache(w.deps);
      const release = Promise.withResolvers<void>();
      const put = w.edge.put.bind(w.edge);
      const delayed = vi
        .spyOn(w.edge, "put")
        .mockImplementationOnce(async (url, response) => {
          await release.promise;
          await put(url, response);
        });
      const background = vi.mocked(waitUntil).mockClear();
      await cache.set("session", identity);
      expect(delayed).toHaveBeenCalledOnce();
      await cache.evict("session");
      release.resolve();
      await Promise.all(background.mock.calls.map(([work]) => work));
      expect(await createSessionCache(w.deps).get("session")).toBeNull();
    },
  );

  it.each(["edge", "live", "registry"])(
    "starts no liveness work after the %s wait reaches the deadline",
    async (stage) => {
      const w = fakeWorld();
      const edge = Promise.withResolvers<Response>();
      const live = Promise.withResolvers<boolean>();
      const registry = Promise.withResolvers<CheckResult>();
      const isLive = vi.fn(async () =>
        stage === "live" ? live.promise : false,
      );
      const check = vi.fn(async () => registry.promise);
      const markLive = vi.fn(async () => {});
      const cache = createSessionCache({
        ...w.deps,
        liveness: () => ({ isLive, check, markLive, revoke: async () => {} }),
      });
      const match = vi.spyOn(w.edge, "match");
      if (stage === "edge") match.mockReturnValueOnce(edge.promise);
      const kova = fakeKova(Response.json(SIGNED_IN));
      const result = await lookup(
        { ...kova.options, timeout: "100 millis" },
        cache,
      );
      expect(!result.ok && result.error).toMatchObject({ reason: "timeout" });
      expect(match).toHaveBeenCalledOnce();
      edge.resolve(
        Response.json({ identity: SIGNED_IN, cachedAt: w.clock.ms }),
      );
      live.resolve(false);
      registry.resolve({});
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(isLive).toHaveBeenCalledTimes(stage === "edge" ? 0 : 1);
      expect(check).toHaveBeenCalledTimes(stage === "registry" ? 1 : 0);
      expect(markLive).not.toHaveBeenCalled();
      expect(kova.fetch).toHaveBeenCalledTimes(stage === "edge" ? 0 : 1);
      expect(w.store.size).toBe(0);
    },
  );

  it("keeps an accepted session in memory while the edge write hangs", async () => {
    const w = fakeWorld();
    const put = vi.spyOn(w.edge, "put").mockReturnValue(new Promise(() => {}));
    const kova = fakeKova(Response.json(SIGNED_IN));
    const cache = createSessionCache(w.deps);
    vi.mocked(waitUntil).mockClear();
    for (let i = 0; i < 2; i++) {
      expect(await lookup(kova.options, cache)).toMatchObject({
        ok: true,
        identity: SIGNED_IN,
      });
    }
    expect(put).toHaveBeenCalledOnce();
    expect(waitUntil).toHaveBeenCalledOnce();
    expect(kova.fetch).toHaveBeenCalledOnce();
  });

  it("does not remember an edge entry after the marker read timed out", async () => {
    const w = fakeWorld();
    const hash = await hashCredentials(bearer);
    await createSessionCache(w.deps).set(hash, SIGNED_IN);
    const markers = Promise.withResolvers<null>();
    const kvGet = vi.fn(() => markers.promise);
    const cache = createSessionCache({ ...w.deps, kvGet });
    const kova = fakeKova(Response.json(SIGNED_IN));
    const result = await lookup(
      { ...kova.options, timeout: "100 millis" },
      cache,
    );
    expect(!result.ok && result.error).toMatchObject({ reason: "timeout" });
    expect(kvGet).toHaveBeenCalledTimes(2);
    w.store.clear();
    markers.resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await cache.get(hash)).toBeNull();
    expect(kova.fetch).not.toHaveBeenCalled();
  });

  it("keeps the answer if the edge write fails outside a request", async () => {
    const w = fakeWorld();
    vi.spyOn(w.edge, "put").mockRejectedValue(new Error("no space"));
    vi.mocked(waitUntil).mockImplementationOnce(() => {
      throw new Error("no request");
    });
    const kova = fakeKova(Response.json(SIGNED_IN));
    expect(
      await lookup(kova.options, createSessionCache(w.deps)),
    ).toMatchObject({ ok: true });
  });

  it.each(["get", "fetch", "admit"] as const)(
    "does not resume a session check after %s runs out of time",
    async (where) => {
      const cache = createSessionCache(fakeWorld().deps);
      const kova = fakeKova(Response.json(SIGNED_IN));
      const read = Promise.withResolvers<null>();
      const answer = Promise.withResolvers<Response>();
      const live = Promise.withResolvers<boolean>();
      const get = vi.spyOn(cache, "get");
      const admit = vi.spyOn(cache, "admit");
      const set = vi.spyOn(cache, "set");
      if (where === "get") get.mockReturnValueOnce(read.promise);
      if (where === "fetch") kova.fetch.mockReturnValueOnce(answer.promise);
      if (where === "admit") admit.mockReturnValueOnce(live.promise);

      const timing = new TimingCollector();
      const error = await Effect.runPromise(
        authenticate({ ...bearer, cookie: "stale=1" }).pipe(
          Effect.flip,
          Effect.provide(
            KovaAuth.layerWith(
              { ...kova.options, timeout: "100 millis" },
              { cached: cache },
            ),
          ),
          Effect.provideService(RequestTiming, timing),
        ),
      );
      expect(error).toBeInstanceOf(AuthUnavailable);
      expect(error).toMatchObject({ reason: "timeout" });
      expect(timing.openSteps()).toEqual([]);
      read.resolve(null);
      answer.resolve(Response.json(SIGNED_IN));
      live.resolve(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(get).toHaveBeenCalledOnce();
      expect(kova.fetch).toHaveBeenCalledTimes(where === "get" ? 0 : 1);
      if (where === "fetch")
        expect(kova.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(admit).toHaveBeenCalledTimes(where === "admit" ? 1 : 0);
      expect(set).not.toHaveBeenCalled();
    },
  );

  it("answers a repeat lookup without asking Kova", async () => {
    const world = fakeWorld();
    const kova = fakeKova(Response.json(SIGNED_IN));
    const cache = createSessionCache(world.deps);

    const first = await lookup(kova.options, cache);
    const second = await lookup(kova.options, cache);

    expect(first).toMatchObject({ ok: true, identity: SIGNED_IN });
    expect(second).toMatchObject({ ok: true, identity: SIGNED_IN });
    expect(kova.fetch).toHaveBeenCalledTimes(1);
  });

  it("stays uncached unless asked", async () => {
    const kova = fakeKova(Response.json(SIGNED_IN));
    const run = () =>
      Effect.runPromise(
        authenticate(bearer).pipe(
          Effect.provide(KovaAuth.layerWith(kova.options)),
        ),
      );

    await run();
    await run();

    expect(kova.fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps keys apart by credentials", async () => {
    const world = fakeWorld();
    const kova = fakeKova(Response.json(SIGNED_IN));
    const cache = createSessionCache(world.deps);

    await lookup(kova.options, cache, bearer);
    await lookup(kova.options, cache, {
      authorization: "Bearer other",
      cookie: null,
    });

    expect(kova.fetch).toHaveBeenCalledTimes(2);
  });

  it("serves another isolate's entry from the colo cache", async () => {
    const world = fakeWorld();
    const kova = fakeKova(Response.json(SIGNED_IN));

    await lookup(kova.options, createSessionCache(world.deps));
    // A new isolate: empty memory, the same Cache API and KV.
    const other = await lookup(kova.options, createSessionCache(world.deps));

    expect(other).toMatchObject({ ok: true, identity: SIGNED_IN });
    expect(kova.fetch).toHaveBeenCalledTimes(1);
  });

  describe("a session that has expired", () => {
    // Expires 20 s after the clock starts, well inside the 60 s cache TTL.
    const expiresAt = new Date(1_000_000 + 20_000).toISOString();
    const EXPIRING = {
      user: { id: "user-1" },
      session: { id: "session-1", expiresAt },
    };

    it("is a miss in the isolate layer, so Kova is asked", async () => {
      const world = fakeWorld();
      const kova = fakeKova(
        Response.json(EXPIRING),
        new Response(null, { status: 401 }),
      );
      const cache = createSessionCache(world.deps);

      await lookup(kova.options, cache);
      world.clock.ms += 10_000;
      expect(await lookup(kova.options, cache)).toMatchObject({ ok: true });
      expect(kova.fetch).toHaveBeenCalledTimes(1);

      world.clock.ms += 10_000; // now == expiresAt
      const result = await lookup(kova.options, cache);

      expect(result.ok).toBe(false);
      expect(kova.fetch).toHaveBeenCalledTimes(2);
    });

    it("is a miss in the colo layer, and the entry is dropped", async () => {
      const world = fakeWorld();
      const kova = fakeKova(
        Response.json(EXPIRING),
        new Response(null, { status: 401 }),
      );
      await lookup(kova.options, createSessionCache(world.deps));
      expect(world.store.size).toBe(1);

      world.clock.ms += 25_000;
      // A new isolate: empty memory, so only the colo layer holds the entry.
      const result = await lookup(kova.options, createSessionCache(world.deps));

      expect(result.ok).toBe(false);
      expect(kova.fetch).toHaveBeenCalledTimes(2);
      expect(world.store.size).toBe(0);
    });

    it("reads epoch milliseconds and leaves a session with no expiry alone", async () => {
      const world = fakeWorld();
      const cache = createSessionCache(world.deps);
      await cache.set("numeric", {
        user: { id: "user-1" },
        session: { id: "s1", expiresAt: 1_000_000 + 5_000 },
      });
      await cache.set("open", SIGNED_IN);

      world.clock.ms += 6_000;

      expect(await cache.get("numeric")).toBeNull();
      expect(await cache.get("open")).toMatchObject(SIGNED_IN);
    });
  });

  it("stores the identity under a hash, never under the token", async () => {
    const world = fakeWorld();
    const kova = fakeKova(Response.json(SIGNED_IN));

    await lookup(kova.options, createSessionCache(world.deps));

    const hash = await hashCredentials(bearer);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const [url] = [...world.store.keys()];
    expect(url).toBe(`https://kova-session-cache.internal/v2/${hash}`);
    expect(url).not.toContain("secret-token-1");
    const stored = world.store.get(url);
    expect(stored?.headers.get("cache-control")).toBe(
      `max-age=${KOVA_SESSION_CACHE_TTL_S}`,
    );
  });

  it("keeps only the fields callers read, never the token, address or client string", async () => {
    const world = fakeWorld();
    const kova = fakeKova(
      Response.json({
        user: { id: "user-1", email: "a@example.test", username: "ada" },
        session: {
          id: "session-1",
          token: "session-token-value",
          ipAddress: "203.0.113.9",
          userAgent: "Test/1.0",
          expiresAt: "2030-01-01T00:00:00.000Z",
        },
      }),
    );

    await lookup(kova.options, createSessionCache(world.deps));
    const [url] = [...world.store.keys()];
    const text = await world.store.get(url)!.clone().text();

    expect(text).not.toContain("session-token-value");
    expect(text).not.toContain("203.0.113.9");
    expect(text).not.toContain("Test/1.0");

    // What a later lookup gets from the cache still serves its readers.
    const again = await lookup(kova.options, createSessionCache(world.deps));
    expect(again).toMatchObject({
      ok: true,
      identity: {
        user: { id: "user-1", email: "a@example.test", username: "ada" },
        session: { id: "session-1", expiresAt: "2030-01-01T00:00:00.000Z" },
      },
    });
    expect(kova.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not read an entry stored under the earlier key shape", async () => {
    const world = fakeWorld();
    const kova = fakeKova(Response.json(SIGNED_IN));
    const hash = await hashCredentials(bearer);
    await world.deps.edge!()!.put(
      `https://kova-session-cache.internal/${hash}`,
      Response.json({
        identity: {
          user: { id: "user-1" },
          session: { id: "session-1", token: "old-token" },
        },
        cachedAt: world.clock.ms,
      }),
    );

    await lookup(kova.options, createSessionCache(world.deps));

    expect(kova.fetch).toHaveBeenCalledTimes(1);
  });

  it("hashes authorization + newline + cookie", async () => {
    const expected = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode("Bearer t\nkova.session=abc"),
      ),
    );
    await expect(
      hashCredentials({
        authorization: "Bearer t",
        cookie: "kova.session=abc",
      }),
    ).resolves.toBe(
      Array.from(expected, (b) => b.toString(16).padStart(2, "0")).join(""),
    );
  });

  describe("expiry", () => {
    it("asks Kova again once the entry is older than the TTL", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));
      const cache = createSessionCache(world.deps);

      await lookup(kova.options, cache);
      world.clock.ms += (KOVA_SESSION_CACHE_TTL_S - 1) * 1000;
      await lookup(kova.options, cache);
      expect(kova.fetch).toHaveBeenCalledTimes(1);

      world.clock.ms += 2000;
      await lookup(kova.options, cache);
      expect(kova.fetch).toHaveBeenCalledTimes(2);
    });

    it("ignores an expired colo entry even if the cache still holds it", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));

      await lookup(kova.options, createSessionCache(world.deps));
      world.clock.ms += (KOVA_SESSION_CACHE_TTL_S + 1) * 1000;
      await lookup(kova.options, createSessionCache(world.deps));

      expect(kova.fetch).toHaveBeenCalledTimes(2);
    });
  });

  describe("failures", () => {
    it("never caches Unauthenticated", async () => {
      const world = fakeWorld();
      const kova = fakeKova(
        new Response("no", { status: 401 }),
        Response.json(SIGNED_IN),
      );
      const cache = createSessionCache(world.deps);

      const first = await lookup(kova.options, cache, cookieOnly);
      const second = await lookup(kova.options, cache, cookieOnly);

      expect(!first.ok && first.error).toBeInstanceOf(Unauthenticated);
      expect(second).toMatchObject({ ok: true });
      expect(kova.fetch).toHaveBeenCalledTimes(2);
    });

    it("never caches AuthUnavailable", async () => {
      const world = fakeWorld();
      const kova = fakeKova(
        new Response("down", { status: 503 }),
        new TypeError("fetch failed"),
        Response.json(SIGNED_IN),
      );
      const cache = createSessionCache(world.deps);

      const first = await lookup(kova.options, cache, cookieOnly);
      const second = await lookup(kova.options, cache, cookieOnly);
      const third = await lookup(kova.options, cache, cookieOnly);

      expect(!first.ok && first.error).toBeInstanceOf(AuthUnavailable);
      expect(!second.ok && second.error).toBeInstanceOf(AuthUnavailable);
      expect(third).toMatchObject({ ok: true });
      expect(kova.fetch).toHaveBeenCalledTimes(3);
      expect(world.store.size).toBe(1);
    });

    it("does not ask Kova or the cache without credentials", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));

      const result = await lookup(
        kova.options,
        createSessionCache(world.deps),
        { authorization: null, cookie: null },
      );

      expect(!result.ok && result.error).toBeInstanceOf(Unauthenticated);
      expect(kova.fetch).not.toHaveBeenCalled();
    });
  });

  describe("eviction", () => {
    it("evictSession drops both layers", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));
      const cache = createSessionCache(world.deps);

      await lookup(kova.options, cache);
      await cache.evict(await hashCredentials(bearer));
      expect(world.store.size).toBe(0);

      await lookup(kova.options, cache);
      expect(kova.fetch).toHaveBeenCalledTimes(2);
    });

    it("revokeSession refuses this isolate's cached identity", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));
      const cache = createSessionCache(world.deps);

      await lookup(kova.options, cache);
      world.clock.ms += 10;
      await cache.revokeSession("session-1");
      await lookup(kova.options, cache);

      expect(kova.fetch).toHaveBeenCalledTimes(2);
      expect([...world.kv.keys()]).toEqual(["kova-revoked:session:session-1"]);
    });

    it("revokeSession reaches another isolate through KV", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));

      await lookup(kova.options, createSessionCache(world.deps));
      world.clock.ms += 10;
      await createSessionCache(world.deps).revokeSession("session-1");
      // A third isolate, empty memory: the colo cache entry is refused.
      await lookup(kova.options, createSessionCache(world.deps));

      expect(kova.fetch).toHaveBeenCalledTimes(2);
    });

    it("asks Kova when a revocation marker cannot be read, instead of trusting the colo entry", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));

      await lookup(kova.options, createSessionCache(world.deps));
      // A third isolate: empty memory, so the marker is read from KV.
      const kvGet = vi.fn(async () => {
        throw new Error("KV is down");
      });
      const result = await lookup(
        kova.options,
        createSessionCache({ ...world.deps, kvGet }),
      );

      expect(kvGet).toHaveBeenCalled();
      expect(result).toMatchObject({ ok: true, identity: SIGNED_IN });
      expect(kova.fetch).toHaveBeenCalledTimes(2);
    });

    it("trusts an identity Kova gave after the revocation", async () => {
      const world = fakeWorld();
      const kova = fakeKova(Response.json(SIGNED_IN));
      const cache = createSessionCache(world.deps);

      await cache.revokeSession("session-1");
      world.clock.ms += 10;
      await lookup(kova.options, cache);
      await lookup(kova.options, cache);

      expect(kova.fetch).toHaveBeenCalledTimes(1);
    });

    it("revokeUser refuses every session of the user but the one kept", async () => {
      const world = fakeWorld();
      const cache = createSessionCache(world.deps);
      const mine = await hashCredentials(bearer);
      const theirs = await hashCredentials({
        authorization: "Bearer phone",
        cookie: null,
      });

      await cache.set(mine, SIGNED_IN);
      await cache.set(theirs, {
        user: { id: "user-1" },
        session: { id: "session-2" },
      });
      world.clock.ms += 10;
      await cache.revokeUser("user-1", "session-1");

      expect(await cache.get(mine)).toMatchObject({
        session: { id: "session-1" },
      });
      expect(await cache.get(theirs)).toBeNull();
      // Another isolate reading the colo cache refuses it too.
      const elsewhere = createSessionCache(world.deps);
      expect(await elsewhere.get(theirs)).toBeNull();
      expect(await elsewhere.get(mine)).toMatchObject({
        session: { id: "session-1" },
      });
    });

    it("revokeUser with no exception refuses all of them", async () => {
      const world = fakeWorld();
      const cache = createSessionCache(world.deps);
      const hash = await hashCredentials(bearer);

      await cache.set(hash, { user: { id: "user-1" }, session: {} });
      world.clock.ms += 10;
      await cache.revokeUser("user-1");

      expect(await cache.get(hash)).toBeNull();
      expect(await createSessionCache(world.deps).get(hash)).toBeNull();
    });
  });

  it("keeps at most the cap, dropping the least recently used", async () => {
    const cache = createSessionCache({
      now: () => 1,
      edge: () => null,
      kvGet: async () => null,
      kvSet: async () => undefined,
    });

    await cache.set("first", SIGNED_IN);
    for (let i = 0; i < KOVA_SESSION_CACHE_MAX_ENTRIES - 1; i += 1) {
      await cache.set(`key-${i}`, SIGNED_IN);
    }
    // Reading `first` makes it the most recent: the next one in goes after key-0.
    expect(await cache.get("first")).not.toBeNull();
    await cache.set("one-more", SIGNED_IN);

    expect(await cache.get("key-0")).toBeNull();
    expect(await cache.get("first")).not.toBeNull();
    expect(await cache.get("one-more")).not.toBeNull();
  });

  it("hands each caller its own copy", async () => {
    const world = fakeWorld();
    const cache = createSessionCache(world.deps);
    await cache.set("k", { user: { id: "u" }, session: { id: "s" } });

    const first = await cache.get("k");
    if (first) first.user.id = "mutated";

    expect(await cache.get("k")).toMatchObject({ user: { id: "u" } });
  });
});

// The request-scoped collector: spans that overlap, the Worker entry's
// wrapper, and the D1 and KV wrappers that find the collector on their own.

import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { apiSuccess } from "@/lib/api-helpers";
import {
  Database,
  RateLimiter,
  WorkerEnv,
  type WorkerBindings,
} from "@/server/bindings";
import { runRoute, type RouteServices } from "@/server/edge";
import { timedD1, timedKv } from "@/server/timed-bindings";
import { memoryAuth, memoryGateway } from "@/server/testing";
import {
  currentTiming,
  measureCurrent,
  serveWithTiming,
  TimingCollector,
  timingFor,
} from "@/server/timing";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function api(path = "/api/legacy", init?: RequestInit) {
  return new Request(`https://yap.test${path}`, init);
}

/** A D1 stand-in whose queries take `ms`. */
function slowD1(ms: number) {
  const statement = {
    bind: () => statement,
    first: async () => (await sleep(ms), { ok: 1 }),
    all: async () => (await sleep(ms), { results: [] }),
    run: async () => (await sleep(ms), { success: true }),
    raw: async () => (await sleep(ms), []),
  };
  return {
    prepare: () => statement,
    batch: async () => (await sleep(ms), []),
    exec: async () => (await sleep(ms), { count: 1, duration: ms }),
    dump: async () => new ArrayBuffer(0),
    withSession: () => undefined,
  } as unknown as D1Database;
}

describe("overlapping spans", () => {
  it("count shared time once, not once per span", () => {
    let now = 0;
    const timing = new TimingCollector(() => now);

    const first = timing.begin("d1");
    now = 10;
    const second = timing.begin("d1");
    now = 30;
    first();
    now = 50;
    second(); // busy from 0 to 50: summed it would be 30 + 40
    now = 80;
    const third = timing.begin("d1");
    now = 90;
    third();

    expect(timing.fields()).toMatchObject({ d1Ms: 60, d1Count: 3 });
    expect(timing.header()).toBe('d1;dur=60;desc="3 queries", total;dur=90');
  });

  it("add sequential spans, and each segment keeps its own clock", () => {
    let now = 0;
    const timing = new TimingCollector(() => now);

    const d1 = timing.begin("d1");
    now = 5;
    d1();
    const kv = timing.begin("kv");
    now = 8;
    kv();
    const again = timing.begin("d1");
    now = 20;
    again();

    expect(timing.fields()).toMatchObject({ d1Ms: 17, kvMs: 3, d1Count: 2 });
  });

  it("ending twice, or a span still open, is safe", () => {
    let now = 0;
    const timing = new TimingCollector(() => now);

    const end = timing.begin("do");
    now = 4;
    end();
    end();
    timing.begin("do"); // never ended
    now = 10;

    // 4 finished plus 6 open so far, and the first span was not subtracted
    // twice.
    expect(timing.fields()).toMatchObject({ doMs: 10 });
  });

  it("measure of parallel promises reports wall time", async () => {
    const timing = new TimingCollector();

    await Promise.all([
      timing.measure("d1", () => sleep(40)),
      timing.measure("d1", () => sleep(40)),
      timing.measure("d1", () => sleep(40)),
    ]);

    const { d1Ms, d1Count } = timing.fields() as {
      d1Ms: number;
      d1Count: number;
    };
    expect(d1Count).toBe(3);
    expect(d1Ms).toBeGreaterThanOrEqual(30);
    expect(d1Ms).toBeLessThan(100); // the sum would be about 120
  });

  it("measure still ends its span when the call throws", async () => {
    const timing = new TimingCollector();

    await expect(
      timing.measure("kv", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const { kvMs } = timing.fields() as { kvMs: number };
    await sleep(5);
    expect(timing.fields()).toMatchObject({ kvMs }); // closed, not still running
  });
});

describe("serveWithTiming", () => {
  it("gives legacy code the request's collector and stamps the response", async () => {
    const db = timedD1Probe();

    const response = await serveWithTiming(api(), async () => {
      // A legacy route: no request in sight.
      expect(currentTiming()).toBeDefined();
      await Promise.all([
        db().prepare("a").bind(1).first(),
        db().prepare("b").all(),
        db().prepare("c").run(),
      ]);
      return apiSuccess({ ok: true });
    });

    const header = response.headers.get("server-timing") ?? "";
    expect(header).toMatch(
      /^d1;dur=[\d.]+;desc="3 queries", total;dur=[\d.]+$/,
    );
    // Three parallel 40ms queries: about 40ms of wall time, not the 120 sum.
    const d1 = Number(/d1;dur=([\d.]+)/.exec(header)?.[1]);
    expect(d1).toBeGreaterThanOrEqual(30);
    expect(d1).toBeLessThan(100);
  });

  it("is where the kv and do segments of a legacy route come from", async () => {
    const kv = timedKvProbe();

    const response = await serveWithTiming(api(), async () => {
      await kv().get("k");
      await measureCurrent("do", () => sleep(2));
      return apiSuccess({ ok: true });
    });

    expect(response.headers.get("server-timing")).toMatch(
      /^kv;dur=[\d.]+, do;dur=[\d.]+, total;dur=[\d.]+$/,
    );
  });

  it("leaves an Effect route stamped once", async () => {
    const env = { DB: slowD1(1) } as unknown as WorkerBindings;
    const workerEnv = Layer.succeed(WorkerEnv, env);
    const services = Layer.mergeAll(
      memoryAuth({}),
      workerEnv,
      Database.layer.pipe(Layer.provide(workerEnv)),
      memoryGateway().layer,
      Layer.succeed(
        RateLimiter,
        RateLimiter.of({ check: () => Effect.succeed(null) }),
      ),
    ) as Layer.Layer<RouteServices>;
    const request = api("/api/effect");
    let seen: TimingCollector | undefined;

    const response = await serveWithTiming(request, () => {
      seen = currentTiming();
      return runRoute(
        "test.scoped",
        request,
        Effect.gen(function* () {
          const db = yield* Database;
          yield* Effect.promise(() => db.prepare("x").first());
          return Response.json({ ok: true });
        }),
        services,
      );
    });

    const header = response.headers.get("server-timing") ?? "";
    expect(timingFor(request)).toBe(seen);
    expect(header.match(/total;/g)).toHaveLength(1);
    expect(header).toMatch(/^d1;dur=[\d.]+;desc="1 query", total;dur=/);
  });

  it("keeps an Effect route's own entries through the Worker entry's stamp", async () => {
    const env = { DB: slowD1(1) } as unknown as WorkerBindings;
    const workerEnv = Layer.succeed(WorkerEnv, env);
    const services = Layer.mergeAll(
      memoryAuth({}),
      workerEnv,
      Database.layer.pipe(Layer.provide(workerEnv)),
      memoryGateway().layer,
      Layer.succeed(
        RateLimiter,
        RateLimiter.of({ check: () => Effect.succeed(null) }),
      ),
    ) as Layer.Layer<RouteServices>;
    const request = api("/api/effect");

    const response = await serveWithTiming(request, () =>
      runRoute(
        "test.own_scoped",
        request,
        Effect.gen(function* () {
          const db = yield* Database;
          yield* Effect.promise(() => db.prepare("x").first());
          const own = Response.json({ ok: true });
          own.headers.set(
            "Server-Timing",
            'admission;dur=3.5, isolate;desc="warm"',
          );
          return own;
        }),
        services,
      ),
    );

    const header = response.headers.get("server-timing") ?? "";
    expect(header).toMatch(
      /^admission;dur=3\.5, isolate;desc="warm", d1;dur=[\d.]+;desc="1 query", total;dur=[\d.]+$/,
    );
    expect(header.match(/total;/g)).toHaveLength(1);
  });

  it("keeps the entries a route wrote itself", async () => {
    const response = await serveWithTiming(api(), async () => {
      const own = Response.json({ ok: true });
      own.headers.set("Server-Timing", "admission;dur=3.5, total;dur=9.0");
      return own;
    });

    expect(response.headers.get("server-timing")).toBe(
      "admission;dur=3.5, total;dur=9.0",
    );
  });

  it("copies a response whose headers are immutable", async () => {
    const response = await serveWithTiming(api(), async () =>
      Response.redirect("https://yap.test/elsewhere", 302),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("server-timing")).toMatch(/total;dur=/);
  });

  it("leaves other paths and WebSocket upgrades alone", async () => {
    let scoped: boolean | undefined;
    const page = await serveWithTiming(api("/channels/1"), async () => {
      scoped = currentTiming() !== undefined;
      return new Response("page");
    });
    expect(scoped).toBe(false);
    expect(page.headers.get("server-timing")).toBeNull();

    const upgrade = await serveWithTiming(
      api("/api/gateway", { headers: { Upgrade: "websocket" } }),
      async () => {
        scoped = currentTiming() !== undefined;
        return new Response("handed over");
      },
    );
    expect(scoped).toBe(false);
    expect(upgrade.headers.get("server-timing")).toBeNull();
  });

  it("keeps requests apart", async () => {
    const seen = await Promise.all(
      [1, 2].map((n) =>
        serveWithTiming(api(`/api/n${n}`), async () => {
          await sleep(n);
          return Response.json({ n, timing: currentTiming() !== undefined });
        }),
      ),
    );
    expect(
      seen.every((response) => response.headers.has("server-timing")),
    ).toBe(true);
  });

  it("is nothing outside a request", () => {
    expect(currentTiming()).toBeUndefined();
    expect(apiSuccess({ ok: true }).headers.get("server-timing")).toBeNull();
  });
});

describe("timed D1 and KV", () => {
  it("hand back the binding itself outside a request", () => {
    const db = slowD1(0);
    const kv = { get: async () => null };

    expect(timedD1(db)).toBe(db);
    expect(timedKv(kv)).toBe(kv);
  });

  it("wrap once per request, not once per call", async () => {
    const db = slowD1(0);
    const kv = { get: async () => null };

    await serveWithTiming(api(), async () => {
      expect(timedD1(db)).toBe(timedD1(db));
      expect(timedD1(db)).not.toBe(db);
      expect(timedKv(kv)).toBe(timedKv(kv));
      return new Response("ok");
    });
  });

  it("time a batch as one query and pass statements through", async () => {
    const db = slowD1(1);

    const response = await serveWithTiming(api(), async () => {
      const wrapped = timedD1(db);
      await wrapped.batch([wrapped.prepare("a"), wrapped.prepare("b")]);
      return apiSuccess({});
    });

    expect(response.headers.get("server-timing")).toMatch(
      /d1;dur=[\d.]+;desc="1 query"/,
    );
  });

  it("keep other KV members working", async () => {
    const kv = {
      label: "cache",
      get: async (key: string) => `value:${key}`,
      put: async () => undefined,
    };

    await serveWithTiming(api(), async () => {
      const wrapped = timedKv(kv);
      expect(wrapped.label).toBe("cache");
      expect(await wrapped.get("a")).toBe("value:a");
      return new Response("ok");
    });
  });
});

/** A getter for a timed slow D1, as `getDB()` would give one. */
function timedD1Probe() {
  const raw = slowD1(40);
  return () => timedD1(raw);
}

function timedKvProbe() {
  const raw = { get: async (_key: string) => (await sleep(1), null) };
  return () => timedKv(raw);
}

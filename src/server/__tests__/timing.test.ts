import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import { apiError, apiSuccess } from "@/lib/api-helpers";
import {
  Database,
  RateLimiter,
  WorkerEnv,
  type WorkerBindings,
} from "@/server/bindings";
import { runRoute, type RouteServices } from "@/server/edge";
import { authenticate, KovaAuth, type KovaOptions } from "@/server/kova-auth";
import { createSessionCache } from "@/server/kova-session-cache";
import { memoryAuth, memoryGateway } from "@/server/testing";
import { TimingCollector, timed, timingFor } from "@/server/timing";

/** A D1 stand-in with the surface the timed wrapper forwards. */
function fakeD1() {
  const prepared: string[] = [];
  const batched: unknown[][] = [];
  const statement = (sql: string) => {
    const self = {
      sql,
      bind: () => self,
      first: async () => ({ ok: 1 }),
      all: async () => ({ results: [] }),
      run: async () => ({ success: true }),
      raw: async () => [],
    };
    return self;
  };
  const db = {
    prepare: (sql: string) => {
      prepared.push(sql);
      return statement(sql);
    },
    batch: async (statements: unknown[]) => {
      batched.push(statements);
      return [];
    },
    exec: async () => ({ count: 1, duration: 0 }),
    dump: async () => new ArrayBuffer(0),
    withSession: () => db,
  };
  return { db, prepared, batched };
}

function servicesOver(
  db: ReturnType<typeof fakeD1>["db"],
  auth = memoryAuth({ "Bearer t1": "user-1" }),
) {
  const env = { DB: db } as unknown as WorkerBindings;
  const workerEnv = Layer.succeed(WorkerEnv, env);
  return Layer.mergeAll(
    auth,
    workerEnv,
    Database.layer.pipe(Layer.provide(workerEnv)),
    memoryGateway().layer,
    Layer.succeed(
      RateLimiter,
      RateLimiter.of({ check: () => Effect.succeed(null) }),
    ),
  ) as Layer.Layer<RouteServices>;
}

function request(path = "/api/thing") {
  return new Request(`https://yap.test${path}`, {
    headers: { authorization: "Bearer t1" },
  });
}

describe("TimingCollector", () => {
  it("writes segments in a fixed order, summing repeats", () => {
    let now = 0;
    const timing = new TimingCollector(() => now);

    timing.record("do", 4);
    timing.record("d1", 10);
    timing.record("d1", 5.25);
    timing.record("kova", 300, "miss");
    timing.record("kova", 1, "hit");
    now = 400;

    expect(timing.header()).toBe(
      'kova;dur=301;desc="miss", d1;dur=15.3;desc="2 queries", do;dur=4, total;dur=400',
    );
    expect(timing.fields()).toEqual({
      kovaMs: 301,
      kovaCache: "miss",
      d1Ms: 15.3,
      d1Count: 2,
      doMs: 4,
      totalMs: 400,
    });
  });

  it("counts the statements of batches beside the queries, and times phases apart", async () => {
    let now = 0;
    const timing = new TimingCollector(() => now);

    await timing.phase("boot1", async () => {
      const end = timing.begin("d1");
      now += 12;
      end();
    });
    timing.addStatements(30);
    await timing.phase("boot2", async () => {
      const end = timing.begin("d1");
      now += 4;
      end();
    });
    timing.addStatements(3);
    now += 1;

    expect(timing.header()).toBe(
      'd1;dur=16;desc="2 queries, 33 statements", boot1;dur=12, boot2;dur=4, total;dur=17',
    );
    expect(timing.fields()).toEqual({
      d1Ms: 16,
      d1Count: 2,
      d1Statements: 33,
      boot1Ms: 12,
      boot2Ms: 4,
      totalMs: 17,
    });
  });

  it("adds up a phase run twice, records one that throws, and drops a name that is no token", async () => {
    let now = 0;
    const timing = new TimingCollector(() => now);

    await timing.phase("step", async () => {
      now += 5;
    });
    await expect(
      timing.phase("step", async () => {
        now += 2;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await timing.phase('bad", x', async () => {
      now += 1;
    });

    expect(timing.header()).toBe("step;dur=7, total;dur=8");
  });

  it("writes the message send phases after the bindings, before total", () => {
    let now = 0;
    const timing = new TimingCollector(() => now);

    timing.record("fanout", 3);
    timing.record("readback", 2);
    timing.record("insert", 20);
    timing.record("perm", 18);
    timing.record("d1", 38);
    now = 45;

    expect(timing.header()).toBe(
      'd1;dur=38;desc="1 query", perm;dur=18, insert;dur=20, readback;dur=2, fanout;dur=3, total;dur=45',
    );
    expect(timing.fields()).toMatchObject({
      permMs: 18,
      insertMs: 20,
      readbackMs: 2,
      fanoutMs: 3,
    });
  });

  it("records a call that throws", async () => {
    const timing = new TimingCollector();

    await expect(
      timing.measure("r2", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(timing.header()).toMatch(/^r2;dur=[\d.]+, total;dur=[\d.]+$/);
  });
});

describe("runRoute Server-Timing", () => {
  it("is on a plain answer, with total", async () => {
    const response = await runRoute(
      "test.plain",
      request(),
      Effect.succeed(Response.json({ ok: true })),
      servicesOver(fakeD1().db),
    );

    expect(response.headers.get("server-timing")).toMatch(
      /^total;dur=\d+(\.\d)?$/,
    );
  });

  it("is on a typed failure and a 401", async () => {
    const failed = await runRoute(
      "test.failure",
      request(),
      authenticate({ authorization: null, cookie: null }).pipe(
        Effect.map(() => Response.json({})),
      ),
      servicesOver(fakeD1().db),
    );

    expect(failed.status).toBe(401);
    expect(failed.headers.get("server-timing")).toMatch(/total;dur=/);
  });

  it("keeps the entries a route wrote itself, and its total", async () => {
    const response = await runRoute(
      "test.own",
      request(),
      Effect.sync(() => {
        const own = Response.json({ ok: true });
        own.headers.set("Server-Timing", "admission;dur=3.5, total;dur=9.0");
        return own;
      }),
      servicesOver(fakeD1().db),
    );

    expect(response.headers.get("server-timing")).toBe(
      "admission;dur=3.5, total;dur=9.0",
    );
  });

  it("does not repeat itself when the route used apiSuccess", async () => {
    const req = request();
    const response = await runRoute(
      "test.helpers",
      req,
      Effect.sync(() => apiSuccess({ ok: true }, 200, req)),
      servicesOver(fakeD1().db),
    );

    expect(response.headers.get("server-timing")).toMatch(
      /^total;dur=\d+(\.\d)?$/,
    );
  });

  it("is on a defect's 500", async () => {
    const response = await runRoute(
      "test.defect",
      request(),
      Effect.die(new Error("boom")),
      servicesOver(fakeD1().db),
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("server-timing")).toMatch(/total;dur=/);
  });

  it("is on a response whose headers are frozen", async () => {
    const response = await runRoute(
      "test.redirect",
      request(),
      Effect.succeed(Response.redirect("https://yap.test/elsewhere", 302)),
      servicesOver(fakeD1().db),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("server-timing")).toMatch(/total;dur=/);
  });

  it("counts D1 queries and batches, and times Durable Object calls", async () => {
    const d1 = fakeD1();
    const services = servicesOver(d1.db);

    const response = await runRoute(
      "test.d1",
      request(),
      Effect.gen(function* () {
        const db = yield* Database;
        yield* Effect.promise(() => db.prepare("SELECT 1").bind(1).first());
        yield* Effect.promise(() => db.prepare("SELECT 2").all());
        yield* Effect.promise(() =>
          db.batch([db.prepare("UPDATE a").bind(1), db.prepare("UPDATE b")]),
        );
        yield* timed(
          "do",
          Effect.promise(async () => "stub fetched"),
        );
        return Response.json({ ok: true });
      }),
      services,
    );

    const header = response.headers.get("server-timing") ?? "";
    expect(header).toMatch(/d1;dur=[\d.]+;desc="3 queries"/);
    expect(header).toMatch(/do;dur=[\d.]+/);
    expect(header).toMatch(/total;dur=/);
    expect(header).not.toContain("kova");
    // The batch got the real statements, not the timed wrappers.
    const batch = d1.batched[0] as Array<{ sql?: string }>;
    expect(batch.map((s) => s.sql)).toEqual(["UPDATE a", "UPDATE b"]);
  });

  it("reports the session cache as a miss, then a hit", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ user: { id: "user-1" }, session: { id: "s1" } }),
    );
    const options: KovaOptions = {
      url: "https://kova.test",
      publishableKey: "pk_test",
      timeout: "1 second",
      fetch,
    };
    const cache = createSessionCache({
      edge: () => null,
      kvGet: async () => null,
      kvSet: async () => undefined,
    });
    const auth = KovaAuth.layerWith(options, { cached: cache });
    const route = (path: string) =>
      runRoute(
        "test.kova",
        request(path),
        authenticate({ authorization: "Bearer t1", cookie: null }).pipe(
          Effect.map(() => Response.json({ ok: true })),
        ),
        servicesOver(fakeD1().db, auth),
      );

    const first = await route("/a");
    const second = await route("/b");

    expect(first.headers.get("server-timing")).toMatch(
      /^kova;dur=[\d.]+;desc="miss", total;dur=/,
    );
    expect(second.headers.get("server-timing")).toMatch(
      /^kova;dur=[\d.]+;desc="hit", total;dur=/,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("legacy responses", () => {
  it("carry the timing the request already has", async () => {
    const req = request();
    timingFor(req).record("kova", 12, "hit");

    expect(
      apiSuccess({ ok: true }, 200, req).headers.get("server-timing"),
    ).toMatch(/^kova;dur=12;desc="hit", total;dur=/);
    expect(
      apiError("no", 400, "NOPE", req).headers.get("server-timing"),
    ).toMatch(/^kova;dur=12/);
  });

  it("are left alone for a request nothing timed", () => {
    expect(
      apiSuccess({ ok: true }, 200, request()).headers.get("server-timing"),
    ).toBeNull();
    expect(apiSuccess({ ok: true }).headers.get("server-timing")).toBeNull();
  });
});

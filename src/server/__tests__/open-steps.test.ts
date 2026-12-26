// What a request reports as still open: each wait that has no time limit of
// its own, or that a timing segment only records once it is done.

import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { authenticate, KovaAuth, type KovaOptions } from "@/server/kova-auth";
import type { SessionCache } from "@/server/kova-session-cache";
import { createLiveness } from "@/server/session-liveness";
import { RequestTiming, TimingCollector } from "@/server/timing";

const hangs = <T>() => new Promise<T>(() => {});

const options: KovaOptions = {
  url: "https://kova.test",
  publishableKey: "pk_test",
  timeout: "10 seconds",
  fetch: vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ user: { id: "user-1" }, session: { id: "session-1" } }),
  ),
};

/** Starts the lookup of `authorization` and returns its collector. */
function lookUp(
  kova: KovaOptions,
  authorization: string,
  cached?: SessionCache,
) {
  const timing = new TimingCollector();
  const done = Effect.runPromise(
    authenticate({ authorization, cookie: null }).pipe(
      Effect.provide(KovaAuth.layerWith(kova, { cached })),
      Effect.provideService(RequestTiming, timing),
    ),
  );
  return { timing, done };
}

const open = (timing: TimingCollector) => timing.openSteps().sort();

describe("open steps", () => {
  it("lists held waits and open segments once each, until all have ended", () => {
    const timing = new TimingCollector();
    const first = timing.hold("kova");
    const second = timing.hold("kova");
    const query = timing.begin("d1");
    expect(open(timing)).toEqual(["d1", "kova"]);

    first();
    first();
    query();
    expect(open(timing)).toEqual(["kova"]);
    second();
    expect(open(timing)).toEqual([]);
  });

  it("names an edge-cache read of a session that does not answer", async () => {
    const cache = { get: () => hangs() } as unknown as SessionCache;
    const { timing, done } = lookUp(options, "Bearer session-token", cache);
    void done.catch(() => {});

    await vi.waitFor(() =>
      expect(open(timing)).toEqual(["kova", "session-cache"]),
    );
  });

  it("closes the session steps once the lookup answers", async () => {
    const cache = {
      get: async () => undefined,
      admit: async () => true,
      set: async () => {},
    } as unknown as SessionCache;
    const { timing, done } = lookUp(options, "Bearer session-token", cache);

    await done;

    expect(open(timing)).toEqual([]);
  });

  it("names a token check that does not answer", async () => {
    const part = (value: Record<string, string>) =>
      btoa(JSON.stringify(value)).replace(/=+$/, "");
    const token = `${part({ alg: "RS256" })}.${part({})}.sig`;
    const { timing, done } = lookUp(
      {
        ...options,
        jwt: { verify: () => hangs() } as unknown as NonNullable<
          KovaOptions["jwt"]
        >,
      },
      `Bearer ${token}`,
    );
    void done.catch(() => {});

    await vi.waitFor(() => expect(open(timing)).toEqual(["kova"]));
  });

  it("closes the step of a session check cut off by its limit", async () => {
    const part = (value: Record<string, string>) =>
      btoa(JSON.stringify(value)).replace(/=+$/, "");
    const token = `${part({ alg: "RS256" })}.${part({})}.sig`;
    const limited: KovaOptions = { ...options, timeout: "20 millis" };
    // The token check, and the plain lookup behind the session cache.
    const byToken = lookUp(
      {
        ...limited,
        jwt: { verify: () => hangs() } as unknown as NonNullable<
          KovaOptions["jwt"]
        >,
      },
      `Bearer ${token}`,
    );
    const cache = { get: async () => undefined } as unknown as SessionCache;
    const bySession = lookUp(
      { ...limited, fetch: () => hangs() },
      "Bearer session-token",
      cache,
    );

    // Watched together: one must not reject with nobody listening yet.
    await Promise.all([
      expect(byToken.done).rejects.toThrow(),
      expect(bySession.done).rejects.toThrow(),
    ]);

    expect(open(byToken.timing)).toEqual([]);
    expect(open(bySession.timing)).toEqual([]);
  });

  it("names a liveness read that does not answer, and closes one that does", async () => {
    const liveness = (match: () => Promise<Response | undefined>) =>
      createLiveness({
        now: () => 0,
        origin: "https://live.test",
        edge: () => ({ match }) as unknown as Cache,
      } as unknown as Parameters<typeof createLiveness>[0]);
    const ids = { sid: "session-1", uid: "user-1" };

    const stuck = new TimingCollector();
    void liveness(() => hangs()).isLive(ids, stuck);
    await vi.waitFor(() => expect(open(stuck)).toEqual(["live"]));

    const answered = new TimingCollector();
    await liveness(async () => new Response("{}")).isLive(ids, answered);
    expect(open(answered)).toEqual([]);
  });
});

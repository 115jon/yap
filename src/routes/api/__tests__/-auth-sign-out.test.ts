// POST /api/auth/sign-out: the real route over the real session cache, with a
// fake Kova behind it.

import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ kv: new Map<string, unknown>() }));

vi.mock("@/lib/cache", () => ({
  cacheGetStrict: vi.fn(async (key: string) => hoisted.kv.get(key) ?? null),
  cacheSet: vi.fn(async (key: string, value: unknown) => {
    hoisted.kv.set(key, value);
  }),
}));

import { authenticate, KovaAuth, type KovaOptions } from "@/server/kova-auth";
import { liveSessionCache } from "@/server/kova-session-cache";
import { signOutRoutes } from "@/server/routes/sign-out";
import { testServices } from "@/server/testing";

const BEARER = "Bearer session-token-1";

function fakeKova() {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
    const authorization = new Headers(init?.headers).get("authorization");
    return authorization === BEARER
      ? Response.json({ user: { id: "user-1" }, session: { id: "session-1" } })
      : new Response(null, { status: 401 });
  });
  const options: KovaOptions = {
    url: "https://kova.test",
    publishableKey: "pk_test",
    timeout: "1 second",
    fetch,
  };
  return {
    fetch,
    auth: KovaAuth.layerWith(options, { cached: liveSessionCache() }),
  };
}

function signOut(
  kova: ReturnType<typeof fakeKova>,
  authorization: string | null = BEARER,
) {
  return signOutRoutes(testServices({ auth: kova.auth })).POST({
    request: new Request("https://meet.test/api/auth/sign-out", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }),
  });
}

function whoIs(kova: ReturnType<typeof fakeKova>) {
  return Effect.runPromise(
    authenticate({ authorization: BEARER, cookie: null }).pipe(
      Effect.provide(kova.auth),
    ),
  );
}

beforeEach(() => {
  hoisted.kv.clear();
});

describe("POST /api/auth/sign-out", () => {
  it("drops the cached identity and refuses the session from then on", async () => {
    const kova = fakeKova();
    await whoIs(kova);
    await whoIs(kova);
    expect(kova.fetch).toHaveBeenCalledTimes(1); // the second was cached

    const response = await signOut(kova);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ signedOut: true });
    // The marker other isolates and colos read, and app JWTs of the session.
    expect(hoisted.kv.has("kova-revoked:session:session-1")).toBe(true);
    await expect(
      liveSessionCache().tokenRevoked({
        sub: "user-1",
        sid: "session-1",
        issuedAtMs: Date.now(),
      }),
    ).resolves.toBe(true);

    // Not served from the cache any more: Kova is asked again.
    const before = kova.fetch.mock.calls.length;
    await whoIs(kova);
    expect(kova.fetch.mock.calls.length).toBeGreaterThan(before);
  });

  it("is a 401 for a session Kova does not know, and writes nothing", async () => {
    const kova = fakeKova();

    const response = await signOut(kova, "Bearer unknown");

    expect(response.status).toBe(401);
    expect(hoisted.kv.size).toBe(0);
  });

  it("is a 401 without credentials", async () => {
    const kova = fakeKova();
    expect((await signOut(kova, null)).status).toBe(401);
    expect(kova.fetch).not.toHaveBeenCalled();
  });
});

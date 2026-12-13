// POST /api/auth/sign-out: the real route over the real session cache, with a
// fake Kova behind it.

import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  kv: new Map<string, unknown>(),
  failWrites: false,
}));

vi.mock("@/lib/cache", () => ({
  cacheGetStrict: vi.fn(async (key: string) => hoisted.kv.get(key) ?? null),
  cacheSetStrict: vi.fn(async (key: string, value: unknown) => {
    if (hoisted.failWrites) throw new Error("kv down");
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

/** The global gateway's stub: records what it was asked to close. */
function gatewayNamespace(options: { fail?: boolean } = {}) {
  const posts: Array<{ name: string; url: string; body: unknown }> = [];
  const namespace = {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      fetch: async (url: string, init: RequestInit) => {
        if (options.fail) throw new Error("gateway down");
        posts.push({ name, url, body: JSON.parse(String(init.body)) });
        return Response.json({ closed: 1 });
      },
    }),
  };
  return { namespace, posts };
}

let gateway = gatewayNamespace();

function signOut(
  kova: ReturnType<typeof fakeKova>,
  authorization: string | null = BEARER,
  extra: Record<string, string> = {},
) {
  return signOutRoutes(
    testServices({
      auth: kova.auth,
      env: { MEETING_ROOM: gateway.namespace as never },
    }),
  ).POST({
    request: new Request("https://meet.test/api/auth/sign-out", {
      method: "POST",
      headers: authorization ? { authorization, ...extra } : extra,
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
  hoisted.failWrites = false;
  gateway = gatewayNamespace();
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

  it("closes the session's chat sockets for the caller", async () => {
    const kova = fakeKova();

    const response = await signOut(kova);

    expect(response.status).toBe(200);
    expect(gateway.posts).toEqual([
      {
        name: "global-gateway",
        url: "https://internal/sessions/signed-out",
        body: { user_id: "user-1", auth_session_id: "session-1" },
      },
    ]);
  });

  it("still answers 200 when the gateway cannot be asked", async () => {
    const kova = fakeKova();
    gateway = gatewayNamespace({ fail: true });

    const response = await signOut(kova);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ signedOut: true });
    expect(hoisted.kv.has("kova-revoked:session:session-1")).toBe(true);
  });

  it("is a 401 for a session Kova does not know, and writes nothing", async () => {
    const kova = fakeKova();

    const response = await signOut(kova, "Bearer unknown");

    expect(response.status).toBe(401);
    expect(hoisted.kv.size).toBe(0);
    expect(gateway.posts).toEqual([]);
  });

  it("is a 401 without credentials", async () => {
    const kova = fakeKova();
    expect((await signOut(kova, null)).status).toBe(401);
    expect(kova.fetch).not.toHaveBeenCalled();
    expect(gateway.posts).toEqual([]);
  });

  it("needs a bearer: a cookie alone is a 401 and signs nobody out", async () => {
    const kova = fakeKova();
    const response = await signOut(kova, null, { cookie: "session=abc" });
    expect(response.status).toBe(401);
    expect(kova.fetch).not.toHaveBeenCalled();
    expect(hoisted.kv.size).toBe(0);
  });

  it("is a 503 when the revocation marker cannot be written", async () => {
    const kova = fakeKova();
    hoisted.failWrites = true;

    const response = await signOut(kova);

    expect(response.status).toBe(503);
    expect(hoisted.kv.size).toBe(0);
    expect(gateway.posts).toEqual([]);
  });
});

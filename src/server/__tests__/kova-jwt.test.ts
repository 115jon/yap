import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { AuthUnavailable, Unauthenticated } from "@/server/errors";
import { authenticate, KovaAuth, type KovaOptions } from "@/server/kova-auth";
import {
  bearerJwt,
  createJwtVerifier,
  JWKS_FAILURE_COOLDOWN_MS,
  JWKS_FETCH_TIMEOUT_MS,
  JWKS_REFETCH_COOLDOWN_MS,
  JWKS_STALE_MAX_S,
  JWKS_TTL_S,
  JWT_CLOCK_SKEW_S,
  looksLikeJwt,
} from "@/server/kova-jwt";
import { createSessionCache } from "@/server/kova-session-cache";
import { RequestTiming, TimingCollector } from "@/server/timing";

const KOVA = "https://kova.test";
const PK = "pk_test";
const APP_ID = "app_123";
const NOW_MS = 1_800_000_000_000;
const NOW_S = NOW_MS / 1000;

function b64url(input: string | ArrayBuffer): string {
  const bytes =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

interface TestKey {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly jwk: JsonWebKey & { kid: string };
}

async function makeKey(kid: string): Promise<TestKey> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    kid,
    privateKey: pair.privateKey,
    jwk: { ...jwk, kid, use: "sig", alg: "RS256" },
  };
}

function claims(overrides: Record<string, unknown> = {}) {
  return {
    iss: `${KOVA}/api/auth`,
    aud: PK,
    token_use: "app_access",
    sub: "user-1",
    sid: "session-1",
    client_id: "client-1",
    name: "Ada",
    picture: "https://img.test/ada.png",
    username: "ada",
    email: "ada@example.test",
    email_verified: true,
    iat: NOW_S - 10,
    nbf: NOW_S - 10,
    exp: NOW_S + 290,
    jti: "jti-1",
    ...overrides,
  };
}

async function sign(
  key: TestKey,
  payload: Record<string, unknown>,
  header: Record<string, unknown> = {},
): Promise<string> {
  const head = b64url(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.kid, ...header }),
  );
  const body = b64url(JSON.stringify(payload));
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64url(signature)}`;
}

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

/** Kova's JWKS endpoint, serving whatever `served.keys` holds right now. */
function world(initial: ReadonlyArray<TestKey>) {
  const clock = { ms: NOW_MS };
  const served = { keys: initial.map((key) => key.jwk), failing: false };
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    expect(String(input)).toBe(`${KOVA}/api/auth/jwks`);
    if (served.failing) return new Response("down", { status: 503 });
    return Response.json({ keys: served.keys });
  });
  const kv = new Map<string, unknown>();
  const cache = createSessionCache({
    now: () => clock.ms,
    edge: () => null,
    kvGet: async (key) => (kv.get(key) as never) ?? null,
    kvSet: async (key, value) => {
      kv.set(key, value);
    },
  });
  const { edge, store } = fakeEdge();
  const verifier = createJwtVerifier({
    kovaUrl: KOVA,
    publishableKey: PK,
    appId: APP_ID,
    now: () => clock.ms,
    fetch: fetchMock,
    edge: () => edge,
    revoked: (token) => cache.tokenRevoked(token),
  });
  return { clock, served, fetchMock, kv, cache, verifier, store };
}

describe("looksLikeJwt", () => {
  it("wants three base64url segments and a JSON header", async () => {
    const key = await makeKey("k1");
    expect(looksLikeJwt(await sign(key, claims()))).toBe(true);
    expect(looksLikeJwt("opaque-session-token")).toBe(false);
    expect(looksLikeJwt("abc.def.ghi")).toBe(false);
    expect(looksLikeJwt("a.b")).toBe(false);
    expect(bearerJwt("Bearer opaque")).toBeNull();
    expect(bearerJwt(null)).toBeNull();
    expect(bearerJwt(`Bearer ${await sign(key, claims())}`)).not.toBeNull();
  });
});

describe("createJwtVerifier", () => {
  it("accepts a valid token and maps it to the identity shape", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const outcome = await w.verifier.verify(await sign(key, claims()));

    expect(outcome).toEqual({
      kind: "valid",
      identity: {
        user: {
          id: "user-1",
          name: "Ada",
          email: "ada@example.test",
          image: "https://img.test/ada.png",
          imageUrl: "https://img.test/ada.png",
          username: "ada",
          primaryEmailAddress: { emailAddress: "ada@example.test" },
        },
        session: { id: "session-1" },
      },
    });
  });

  it("accepts the app id, or one of several audiences", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    expect(
      (await w.verifier.verify(await sign(key, claims({ aud: APP_ID })))).kind,
    ).toBe("valid");
    expect(
      (await w.verifier.verify(await sign(key, claims({ aud: ["other", PK] }))))
        .kind,
    ).toBe("valid");
  });

  it("rejects an expired token, but allows a little skew", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const expired = await sign(key, claims({ exp: NOW_S - 120 }));
    expect(await w.verifier.verify(expired)).toEqual({
      kind: "invalid",
      why: "expired",
    });
    const justExpired = await sign(key, claims({ exp: NOW_S - 5 }));
    expect((await w.verifier.verify(justExpired)).kind).toBe("valid");
  });

  it("rejects a token that is not valid yet", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const early = await sign(key, claims({ nbf: NOW_S + 600 }));
    expect(await w.verifier.verify(early)).toEqual({
      kind: "invalid",
      why: "not yet valid",
    });
  });

  it("rejects a token issued in the future, past the skew", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    expect(
      await w.verifier.verify(
        await sign(
          key,
          claims({ iat: NOW_S + JWT_CLOCK_SKEW_S + 5, nbf: NOW_S }),
        ),
      ),
    ).toEqual({ kind: "invalid", why: "issued in the future" });
    expect(
      (
        await w.verifier.verify(
          await sign(
            key,
            claims({ iat: NOW_S + JWT_CLOCK_SKEW_S - 5, nbf: NOW_S }),
          ),
        )
      ).kind,
    ).toBe("valid");
  });

  it("rejects the wrong audience, issuer or token use", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    expect(
      await w.verifier.verify(await sign(key, claims({ aud: "someone-else" }))),
    ).toEqual({ kind: "invalid", why: "aud" });
    expect(
      await w.verifier.verify(
        await sign(key, claims({ iss: "https://evil.test/api/auth" })),
      ),
    ).toEqual({ kind: "invalid", why: "iss" });
    expect(
      await w.verifier.verify(
        await sign(key, claims({ token_use: "platform_session" })),
      ),
    ).toEqual({ kind: "invalid", why: "token_use" });
  });

  it("rejects a token another key signed, and other algorithms", async () => {
    const key = await makeKey("k1");
    const impostor = await makeKey("k1");
    const w = world([key]);
    expect(await w.verifier.verify(await sign(impostor, claims()))).toEqual({
      kind: "invalid",
      why: "signature",
    });
    expect(
      await w.verifier.verify(await sign(key, claims(), { alg: "HS256" })),
    ).toEqual({ kind: "invalid", why: "header" });
    expect(
      await w.verifier.verify(await sign(key, claims(), { alg: "none" })),
    ).toEqual({ kind: "invalid", why: "header" });
  });

  it("refetches once on an unknown kid, then accepts the rotated key", async () => {
    const old = await makeKey("k1");
    const rotated = await makeKey("k2");
    const w = world([old]);

    expect((await w.verifier.verify(await sign(old, claims()))).kind).toBe(
      "valid",
    );
    expect(w.fetchMock).toHaveBeenCalledTimes(1);

    w.served.keys = [old.jwk, rotated.jwk];
    w.clock.ms += JWKS_REFETCH_COOLDOWN_MS + 1;
    const token = await sign(
      rotated,
      claims({ iat: NOW_S + 30, exp: NOW_S + 330, nbf: NOW_S + 30 }),
    );
    expect((await w.verifier.verify(token)).kind).toBe("valid");
    expect(w.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not refetch for every forged kid", async () => {
    const key = await makeKey("k1");
    const ghost = await makeKey("ghost");
    const w = world([key]);

    expect(await w.verifier.verify(await sign(ghost, claims()))).toEqual({
      kind: "invalid",
      why: "unknown kid",
    });
    expect(w.fetchMock).toHaveBeenCalledTimes(2); // first load + the one refetch
    await w.verifier.verify(await sign(ghost, claims()));
    await w.verifier.verify(await sign(ghost, claims()));
    expect(w.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("is unavailable, not invalid, for an unknown kid while the refetch cools down", async () => {
    const old = await makeKey("k1");
    const rotated = await makeKey("k2");
    const w = world([old]);

    // The first unknown kid spends the refetch; Kova has not rotated yet.
    expect((await w.verifier.verify(await sign(rotated, claims()))).kind).toBe(
      "invalid",
    );
    // Kova rotates. Inside the cooldown a token of the new key cannot be told
    // from a forged one: the client is asked to retry, not to sign out.
    w.served.keys = [old.jwk, rotated.jwk];
    expect(await w.verifier.verify(await sign(rotated, claims()))).toEqual({
      kind: "unavailable",
      why: "jwks unreachable",
    });
    expect(w.fetchMock).toHaveBeenCalledTimes(2);

    w.clock.ms += JWKS_REFETCH_COOLDOWN_MS + 1;
    expect(
      (
        await w.verifier.verify(
          await sign(
            rotated,
            claims({ iat: NOW_S + 30, nbf: NOW_S + 30, exp: NOW_S + 330 }),
          ),
        )
      ).kind,
    ).toBe("valid");
  });

  it("gives each JWKS fetch a short timeout, under the caller's own", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      await w.verifier.verify(await sign(key, claims()));
      expect(timeout).toHaveBeenCalledWith(JWKS_FETCH_TIMEOUT_MS);
      expect(JWKS_FETCH_TIMEOUT_MS).toBeLessThan(5000);
    } finally {
      timeout.mockRestore();
    }
  });

  it("serves stale keys at once after a failed fetch, without asking again", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const token = () =>
      sign(
        key,
        claims({ iat: NOW_S + 3700, nbf: NOW_S + 3700, exp: NOW_S + 4000 }),
      );
    await w.verifier.verify(await sign(key, claims()));
    expect(w.fetchMock).toHaveBeenCalledTimes(1);

    // The keys are stale and Kova is down: the old keys still verify.
    w.served.failing = true;
    w.clock.ms += (JWKS_TTL_S + 100) * 1000;
    expect((await w.verifier.verify(await token())).kind).toBe("valid");
    expect(w.fetchMock).toHaveBeenCalledTimes(2);

    // Within the cooldown no further fetch is made.
    await w.verifier.verify(await token());
    await w.verifier.verify(await token());
    expect(w.fetchMock).toHaveBeenCalledTimes(2);

    // After it, Kova is tried again; when it is back the keys are fresh.
    w.served.failing = false;
    w.clock.ms += JWKS_FAILURE_COOLDOWN_MS + 1;
    expect((await w.verifier.verify(await token())).kind).toBe("valid");
    expect(w.fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not use keys older than the stale limit", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    await w.verifier.verify(await sign(key, claims()));

    w.served.failing = true;
    w.clock.ms += (JWKS_STALE_MAX_S + 1) * 1000;
    const late = await sign(
      key,
      claims({
        iat: NOW_S + JWKS_STALE_MAX_S,
        nbf: NOW_S + JWKS_STALE_MAX_S,
        exp: NOW_S + JWKS_STALE_MAX_S + 300,
      }),
    );
    expect(await w.verifier.verify(late)).toEqual({
      kind: "unavailable",
      why: "jwks unreachable",
    });
  });

  it("keeps the JWKS for its TTL, then asks Kova again", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const token = await sign(key, claims({ exp: NOW_S + 7200 }));

    await w.verifier.verify(token);
    await w.verifier.verify(token);
    expect(w.fetchMock).toHaveBeenCalledTimes(1);

    w.clock.ms += (JWKS_TTL_S + 1) * 1000;
    await w.verifier.verify(
      await sign(
        key,
        claims({
          iat: NOW_S + JWKS_TTL_S,
          nbf: NOW_S + JWKS_TTL_S,
          exp: NOW_S + JWKS_TTL_S + 300,
        }),
      ),
    );
    expect(w.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares the JWKS through the edge cache with a new isolate", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    await w.verifier.verify(await sign(key, claims()));
    expect(w.store.size).toBe(1);

    const second = createJwtVerifier({
      kovaUrl: KOVA,
      publishableKey: PK,
      now: () => w.clock.ms,
      fetch: vi.fn<typeof fetch>(async () => {
        throw new Error("must not be called");
      }),
      edge: () =>
        ({
          match: async (url: string) => w.store.get(url)?.clone(),
        }) as unknown as Cache,
      revoked: async () => false,
    });
    expect((await second.verify(await sign(key, claims()))).kind).toBe("valid");
  });

  it("is unavailable, not invalid, when the JWKS cannot be fetched", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    w.served.failing = true;
    expect(await w.verifier.verify(await sign(key, claims()))).toEqual({
      kind: "unavailable",
      why: "jwks unreachable",
    });
  });

  it("rejects a token whose session was revoked", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const token = await sign(key, claims());
    expect((await w.verifier.verify(token)).kind).toBe("valid");

    await w.cache.revokeSession("session-1");
    expect(await w.verifier.verify(token)).toEqual({
      kind: "invalid",
      why: "revoked",
    });
    // Another session of the same user is fine.
    expect(
      (await w.verifier.verify(await sign(key, claims({ sid: "session-2" }))))
        .kind,
    ).toBe("valid");
  });

  it("sees a revocation another isolate wrote to KV", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    w.kv.set("kova-revoked:session:session-1", { at: NOW_MS });
    expect(await w.verifier.verify(await sign(key, claims()))).toEqual({
      kind: "invalid",
      why: "revoked",
    });
  });

  it("rejects the tokens of a deleted user", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    await w.cache.revokeUser("user-1");
    expect(await w.verifier.verify(await sign(key, claims()))).toEqual({
      kind: "invalid",
      why: "revoked",
    });
    expect(
      (await w.verifier.verify(await sign(key, claims({ sub: "user-2" }))))
        .kind,
    ).toBe("valid");
  });

  it("spares the one session a sign-out-others kept", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    await w.cache.revokeUser("user-1", "session-1");
    expect((await w.verifier.verify(await sign(key, claims()))).kind).toBe(
      "valid",
    );
    expect(
      await w.verifier.verify(await sign(key, claims({ sid: "session-9" }))),
    ).toEqual({ kind: "invalid", why: "revoked" });
  });

  it("counts a token issued within the skew after a user marker as issued before it", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    await w.cache.revokeUser("user-1"); // at NOW_MS, this Worker's clock

    // Kova's clock runs a little ahead: issued 20 s "after" the marker, which
    // is inside the skew, so it is refused. 45 s after is a new sign-in.
    w.clock.ms += 60_000;
    expect(
      await w.verifier.verify(
        await sign(
          key,
          claims({ iat: NOW_S + 20, nbf: NOW_S + 20, exp: NOW_S + 320 }),
        ),
      ),
    ).toEqual({ kind: "invalid", why: "revoked" });
    expect(
      (
        await w.verifier.verify(
          await sign(
            key,
            claims({ iat: NOW_S + 45, nbf: NOW_S + 45, exp: NOW_S + 345 }),
          ),
        )
      ).kind,
    ).toBe("valid");
  });

  it("fails closed when the revocation markers cannot be read", async () => {
    const key = await makeKey("k1");
    const { edge } = fakeEdge();
    const verifier = createJwtVerifier({
      kovaUrl: KOVA,
      publishableKey: PK,
      now: () => NOW_MS,
      fetch: async () => Response.json({ keys: [key.jwk] }),
      edge: () => edge,
      revoked: async () => {
        throw new Error("kv down");
      },
    });
    expect(await verifier.verify(await sign(key, claims()))).toEqual({
      kind: "unavailable",
      why: "revocation markers unreadable",
    });
  });
});

describe("KovaAuth with JWT verification on", () => {
  async function layerFor(w: ReturnType<typeof world>) {
    const getSession = vi.fn<typeof fetch>(async () => Response.json({}));
    const options: KovaOptions = {
      url: KOVA,
      publishableKey: PK,
      timeout: "200 millis",
      fetch: getSession,
      jwt: w.verifier,
    };
    return { getSession, layer: KovaAuth.layerWith(options) };
  }

  function run(
    authorization: string,
    layer: ReturnType<typeof KovaAuth.layerWith>,
    timing?: TimingCollector,
  ) {
    const effect = authenticate({ authorization, cookie: null }).pipe(
      Effect.map((identity) => ({ ok: true as const, identity })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      Effect.provide(layer),
    );
    return Effect.runPromise(
      timing ? Effect.provideService(effect, RequestTiming, timing) : effect,
    );
  }

  it("signs a JWT bearer in without calling Kova get-session", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const { getSession, layer } = await layerFor(w);
    const timing = new TimingCollector();

    const result = await run(
      `Bearer ${await sign(key, claims())}`,
      layer,
      timing,
    );

    expect(result.ok).toBe(true);
    expect(result.ok && result.identity.user.id).toBe("user-1");
    expect(result.ok && result.identity.session.id).toBe("session-1");
    expect(getSession).not.toHaveBeenCalled();
    expect(timing.header()).toMatch(/kova;dur=[\d.]+;desc="jwt"/);
  });

  it("answers an invalid JWT with Unauthenticated, never asking Kova", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const { getSession, layer } = await layerFor(w);

    const result = await run(
      `Bearer ${await sign(key, claims({ exp: NOW_S - 600 }))}`,
      layer,
    );

    expect(!result.ok && result.error).toBeInstanceOf(Unauthenticated);
    expect(getSession).not.toHaveBeenCalled();
  });

  it("answers AuthUnavailable when the markers cannot be read", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const { edge } = fakeEdge();
    const verifier = createJwtVerifier({
      kovaUrl: KOVA,
      publishableKey: PK,
      now: () => NOW_MS,
      fetch: async () => Response.json({ keys: [key.jwk] }),
      edge: () => edge,
      revoked: async () => {
        throw new Error("kv down");
      },
    });
    const layer = KovaAuth.layerWith({
      url: KOVA,
      publishableKey: PK,
      timeout: "200 millis",
      fetch: vi.fn<typeof fetch>(),
      jwt: verifier,
    });

    const result = await run(`Bearer ${await sign(key, claims())}`, layer);
    expect(!result.ok && result.error).toBeInstanceOf(AuthUnavailable);
    expect(w.fetchMock).not.toHaveBeenCalled();
  });

  it("keeps sending opaque session tokens to Kova", async () => {
    const key = await makeKey("k1");
    const w = world([key]);
    const { getSession, layer } = await layerFor(w);
    getSession.mockResolvedValueOnce(
      Response.json({ user: { id: "user-9" }, session: { id: "s9" } }),
    );

    const result = await run("Bearer opaque-session-token", layer);

    expect(result.ok && result.identity.user.id).toBe("user-9");
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it("does not treat a JWT as a session token when the flag is off", async () => {
    const key = await makeKey("k1");
    const getSession = vi.fn<typeof fetch>(async () => Response.json({}));
    const layer = KovaAuth.layerWith({
      url: KOVA,
      publishableKey: PK,
      timeout: "200 millis",
      fetch: getSession,
    });

    const result = await run(`Bearer ${await sign(key, claims())}`, layer);

    expect(result.ok).toBe(false);
    expect(getSession).toHaveBeenCalled();
  });
});

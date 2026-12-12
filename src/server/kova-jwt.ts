// ── Kova app JWTs, verified here ────────────────────────────────────────────
// A request whose session is not cached costs a get-session call to Kova. A
// client may instead trade its session token for a short-lived app JWT
// (RS256, 300 s, minted by Kova) and send that as its bearer. This module
// checks such a token without calling Kova:
//
//   header   alg RS256 and a kid, nothing else
//   key      the kid's key in Kova's JWKS, cached in isolate memory and in
//            `caches.default` for `JWKS_TTL_S`; an unknown kid refetches once
//            (at most one forced refetch per `JWKS_REFETCH_COOLDOWN_MS`, so a
//            forged kid cannot turn every request into a JWKS fetch). A fetch
//            that fails is not retried for `JWKS_FAILURE_COOLDOWN_MS`; keys up
//            to `JWKS_STALE_MAX_S` old serve meanwhile, older ones are none.
//            Without a usable key, or for a kid that cannot be looked up
//            right now, the answer is "unavailable", never "invalid": the
//            client retries instead of signing out.
//   claims   iss is `<kova>/api/auth`, aud holds the app id or the publishable
//            key, token_use is `app_access`, exp and nbf hold (small skew), and
//            iat is not in the future (same skew)
//   revoked  a sign-out of the token's session, or of its user, that Yap heard
//            of (server/kova-session-cache markers). A marker that cannot be
//            read rejects the token: a signed-out session must not pass
//            because KV hiccuped.
//
// Gated by the `KOVA_JWT_VERIFY` env var in kova-auth.ts; off, nothing here
// runs and every bearer is an opaque session token as before.

import type {
  KovaAuthSession,
  KovaAuthUser,
  KovaIdentity,
} from "@/server/kova-auth";

export const JWKS_TTL_S = 3600;
export const JWKS_REFETCH_COOLDOWN_MS = 30_000;
/** After a failed JWKS fetch, how long cached keys serve without another try. */
export const JWKS_FAILURE_COOLDOWN_MS = 30_000;
/** Keys older than this (since they were fetched) are not used, even stale. */
export const JWKS_STALE_MAX_S = 24 * 3600;
/** Allowed clock difference between Kova and this Worker. */
export const JWT_CLOCK_SKEW_S = 30;
/** Shorter than the caller's own timeout, so a stale fallback is reachable. */
export const JWKS_FETCH_TIMEOUT_MS = 2000;
const EDGE_CACHE_ORIGIN = "https://kova-jwks.internal/v1";
const THREE_SEGMENTS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** What a verified token says; the fields Kova puts in an app JWT. */
export interface AppJwtClaims {
  readonly sub: string;
  readonly sid: string;
  /** Seconds since the epoch. */
  readonly iat: number;
  readonly exp: number;
  readonly name?: string;
  readonly picture?: string;
  readonly username?: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly clientId?: string;
  readonly jti?: string;
}

export type JwtOutcome =
  | { readonly kind: "valid"; readonly identity: KovaIdentity }
  | { readonly kind: "invalid"; readonly why: string }
  | { readonly kind: "unavailable"; readonly why: string };

export interface KovaJwtVerifier {
  readonly verify: (token: string) => Promise<JwtOutcome>;
}

export interface JwtVerifierConfig {
  /** Kova's origin, without a trailing slash. */
  readonly kovaUrl: string;
  readonly publishableKey: string;
  /** The app id, when configured; `aud` may carry it instead of the key. */
  readonly appId?: string;
  /** Epoch ms. */
  readonly now: () => number;
  readonly fetch: typeof fetch;
  /** Layer 2 of the JWKS cache. Null where the Cache API does not exist. */
  readonly edge: () => Cache | null;
  /**
   * Whether this token's session (or user) was signed out. Throws when that
   * cannot be told; the token is then refused as unavailable.
   */
  readonly revoked: (token: {
    readonly sub: string;
    readonly sid: string;
    readonly issuedAtMs: number;
  }) => Promise<boolean>;
}

/** Three base64url segments with a JSON header naming a kid and alg. */
export function looksLikeJwt(token: string): boolean {
  if (!THREE_SEGMENTS.test(token)) return false;
  const header = decodeJson(token.slice(0, token.indexOf(".")));
  return header !== null && typeof header.alg === "string";
}

/** The bearer's token, if it is a JWT-shaped one. */
export function bearerJwt(authorization: string | null): string | null {
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length);
  return looksLikeJwt(token) ? token : null;
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function decodeJson(segment: string): Record<string, unknown> | null {
  const bytes = base64UrlToBytes(segment);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface Jwk {
  readonly kty: string;
  readonly kid?: string;
  readonly n?: string;
  readonly e?: string;
  readonly use?: string;
}

interface JwksSnapshot {
  readonly keys: ReadonlyArray<Jwk>;
  readonly fetchedAt: number;
}

function isJwk(value: unknown): value is Jwk {
  return (
    typeof value === "object" &&
    value !== null &&
    "kty" in value &&
    typeof value.kty === "string"
  );
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** What `identity` carries for a verified token: the same shape get-session gives. */
function identityOf(claims: AppJwtClaims): KovaIdentity {
  const user: KovaAuthUser = {
    id: claims.sub,
    name: claims.name ?? null,
    email: claims.email ?? null,
    image: claims.picture ?? null,
    imageUrl: claims.picture ?? null,
    username: claims.username ?? null,
    primaryEmailAddress: claims.email ? { emailAddress: claims.email } : null,
  };
  // The token proves who and which session, not when the session ends.
  const session: KovaAuthSession = { id: claims.sid };
  return { user, session };
}

export function createJwtVerifier(config: JwtVerifierConfig): KovaJwtVerifier {
  const issuer = `${config.kovaUrl}/api/auth`;
  const jwksUrl = `${config.kovaUrl}/api/auth/jwks`;
  const edgeUrl = `${EDGE_CACHE_ORIGIN}/${encodeURIComponent(jwksUrl)}`;
  const audiences = [config.publishableKey, config.appId].filter(
    (value): value is string => !!value,
  );

  let memory: JwksSnapshot | null = null;
  let lastForcedFetchAt = Number.NEGATIVE_INFINITY;
  let lastFailedFetchAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<JwksSnapshot | null> | null = null;
  const imported = new Map<string, Promise<CryptoKey | null>>();

  async function readEdge(): Promise<JwksSnapshot | null> {
    try {
      const response = await config.edge()?.match(edgeUrl);
      if (!response) return null;
      const body: unknown = await response.json();
      if (
        typeof body !== "object" ||
        body === null ||
        !("keys" in body) ||
        !Array.isArray(body.keys) ||
        !("fetchedAt" in body) ||
        typeof body.fetchedAt !== "number"
      ) {
        return null;
      }
      return { keys: body.keys.filter(isJwk), fetchedAt: body.fetchedAt };
    } catch {
      return null;
    }
  }

  async function fetchJwks(): Promise<JwksSnapshot | null> {
    try {
      const response = await config.fetch(jwksUrl, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const body: unknown = await response.json();
      if (
        typeof body !== "object" ||
        body === null ||
        !("keys" in body) ||
        !Array.isArray(body.keys)
      ) {
        return null;
      }
      const snapshot: JwksSnapshot = {
        keys: body.keys.filter(isJwk),
        fetchedAt: config.now(),
      };
      try {
        await config.edge()?.put(
          edgeUrl,
          new Response(JSON.stringify(snapshot), {
            headers: {
              "content-type": "application/json",
              "cache-control": `max-age=${JWKS_TTL_S}`,
            },
          }),
        );
      } catch {
        // This isolate still has it in memory.
      }
      return snapshot;
    } catch {
      return null;
    }
  }

  function fresh(snapshot: JwksSnapshot | null): snapshot is JwksSnapshot {
    return (
      snapshot !== null && config.now() - snapshot.fetchedAt < JWKS_TTL_S * 1000
    );
  }

  function newerOf(
    a: JwksSnapshot | null,
    b: JwksSnapshot | null,
  ): JwksSnapshot | null {
    return a && b ? (b.fetchedAt > a.fetchedAt ? b : a) : (a ?? b);
  }

  /** Whether keys fetched at that time may still serve, stale as they are. */
  function usable(snapshot: JwksSnapshot | null): snapshot is JwksSnapshot {
    return (
      snapshot !== null &&
      config.now() - snapshot.fetchedAt < JWKS_STALE_MAX_S * 1000
    );
  }

  function failingRecently(): boolean {
    return config.now() - lastFailedFetchAt < JWKS_FAILURE_COOLDOWN_MS;
  }

  /** One fetch at a time per isolate, however many requests wait on it. */
  function refetch(): Promise<JwksSnapshot | null> {
    inFlight ??= fetchJwks()
      .then((snapshot) => {
        if (snapshot) {
          memory = snapshot;
          imported.clear();
        } else {
          lastFailedFetchAt = config.now();
        }
        return snapshot;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  /** The keys, from memory, then the edge cache, then Kova. */
  async function currentKeys(): Promise<JwksSnapshot | null> {
    if (fresh(memory)) return memory;
    const warm = await readEdge();
    if (fresh(warm)) {
      memory = warm;
      imported.clear();
      return warm;
    }
    // Stale keys beat none when Kova cannot be reached: a rotated key only
    // matters once a token names it, and that triggers its own refetch. Not
    // for ever (`JWKS_STALE_MAX_S`), and after a failed fetch they serve at
    // once instead of every request waiting out another failing one.
    const newest = newerOf(memory, warm);
    const stale = usable(newest) ? newest : null;
    if (failingRecently()) return stale;
    return (await refetch()) ?? stale;
  }

  function importKey(jwk: Jwk): Promise<CryptoKey | null> {
    const id = `${jwk.kid ?? ""}:${jwk.n ?? ""}`;
    let key = imported.get(id);
    if (!key) {
      key = crypto.subtle
        .importKey(
          "jwk",
          { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        )
        .catch(() => null);
      imported.set(id, key);
    }
    return key;
  }

  function findKey(
    snapshot: JwksSnapshot | null,
    kid: string,
  ): Jwk | undefined {
    return snapshot?.keys.find(
      (jwk) =>
        jwk.kid === kid &&
        jwk.kty === "RSA" &&
        jwk.n &&
        jwk.e &&
        (jwk.use === undefined || jwk.use === "sig"),
    );
  }

  /** The key for `kid`; null when it is unknown even after a refetch. */
  async function keyFor(
    kid: string,
  ): Promise<{ key: CryptoKey | null; reachable: boolean }> {
    const snapshot = await currentKeys();
    const known = findKey(snapshot, kid);
    if (known) return { key: await importKey(known), reachable: true };

    // An unknown kid: Kova may have rotated. One refetch, spaced out. While
    // that is cooling down (or Kova is failing) the kid cannot be told apart
    // from a rotated one, so the answer is "unavailable", not "invalid": a
    // client holding a token of a new key retries rather than signs out.
    const now = config.now();
    if (
      now - lastForcedFetchAt < JWKS_REFETCH_COOLDOWN_MS ||
      failingRecently()
    ) {
      return { key: null, reachable: false };
    }
    lastForcedFetchAt = now;
    const refreshed = await refetch();
    const found = findKey(refreshed, kid);
    return {
      key: found ? await importKey(found) : null,
      reachable: refreshed !== null,
    };
  }

  async function verify(token: string): Promise<JwtOutcome> {
    const [headerPart, payloadPart, signaturePart] = token.split(".");
    if (!headerPart || !payloadPart || !signaturePart) {
      return { kind: "invalid", why: "malformed" };
    }
    const header = decodeJson(headerPart);
    const kid = asString(header?.kid);
    if (header?.alg !== "RS256" || !kid) {
      return { kind: "invalid", why: "header" };
    }
    const signature = base64UrlToBytes(signaturePart);
    if (!signature) return { kind: "invalid", why: "malformed" };

    const { key, reachable } = await keyFor(kid);
    if (!key) {
      return reachable
        ? { kind: "invalid", why: "unknown kid" }
        : { kind: "unavailable", why: "jwks unreachable" };
    }

    const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
    const genuine = await crypto.subtle
      .verify("RSASSA-PKCS1-v1_5", key, signature, signed)
      .catch(() => false);
    if (!genuine) return { kind: "invalid", why: "signature" };

    const payload = decodeJson(payloadPart);
    if (!payload) return { kind: "invalid", why: "malformed" };

    if (payload.iss !== issuer) return { kind: "invalid", why: "iss" };
    const aud = payload.aud;
    const audience = Array.isArray(aud) ? aud : [aud];
    if (!audience.some((a) => typeof a === "string" && audiences.includes(a))) {
      return { kind: "invalid", why: "aud" };
    }
    if (payload.token_use !== "app_access") {
      return { kind: "invalid", why: "token_use" };
    }
    const nowS = config.now() / 1000;
    const exp = asNumber(payload.exp);
    const nbf = asNumber(payload.nbf);
    const iat = asNumber(payload.iat);
    if (exp === undefined || nowS > exp + JWT_CLOCK_SKEW_S) {
      return { kind: "invalid", why: "expired" };
    }
    if (nbf !== undefined && nowS < nbf - JWT_CLOCK_SKEW_S) {
      return { kind: "invalid", why: "not yet valid" };
    }
    const sub = asString(payload.sub);
    const sid = asString(payload.sid);
    if (!sub || !sid || iat === undefined) {
      return { kind: "invalid", why: "claims" };
    }
    // Issued in the future: a clock this far off, or a token not Kova's.
    if (iat > nowS + JWT_CLOCK_SKEW_S) {
      return { kind: "invalid", why: "issued in the future" };
    }

    const claims: AppJwtClaims = {
      sub,
      sid,
      iat,
      exp,
      name: asString(payload.name),
      picture: asString(payload.picture),
      username: asString(payload.username),
      email: asString(payload.email),
      emailVerified:
        typeof payload.email_verified === "boolean"
          ? payload.email_verified
          : undefined,
      clientId: asString(payload.client_id),
      jti: asString(payload.jti),
    };

    try {
      if (await config.revoked({ sub, sid, issuedAtMs: iat * 1000 })) {
        return { kind: "invalid", why: "revoked" };
      }
    } catch {
      return { kind: "unavailable", why: "revocation markers unreadable" };
    }

    return { kind: "valid", identity: identityOf(claims) };
  }

  return { verify };
}

// ── embed-sources ───────────────────────────────────────────────────────────
// The one place that names the third-party services behind social embeds:
// which host answers which question, in what order they are asked, how long
// each may take, and which media hosts a redirect may land on.
//
// All of these services are untrusted. They are asked only for a canonical
// post id or URL (no query string, no cookies, no user data); what they send
// back is parsed with a schema, stripped of their own promo text, and media
// links are followed by hand through an allowlist (see embed-fallback-fetch).
//
// Hosts that serve ads, notices or login pages instead of embeds are listed
// in EXCLUDED_EMBED_HOSTS so no code path (or redirect) reaches them.

// ── Order and timing ────────────────────────────────────────────────────────

/** Start the second TikTok source when the first has not answered by then. */
export const HEDGE_DELAY_MS = 700;

/**
 * How long an answer that is usable but incomplete (tnktok's has no cover)
 * waits for a better one before it is taken as it is.
 */
export const HEDGE_GRACE_MS = 1_500;

/**
 * TikTok sources, in the order they are asked. The first two are hedged (the
 * second starts after {@link HEDGE_DELAY_MS}, or at once when the first fails
 * or comes back incomplete; the first complete answer wins and the loser is
 * aborted). The rest run one after another, each only while the post still
 * lacks something a card needs. The official oEmbed is asked by the caller,
 * beside the whole chain.
 */
export const TIKTOK_SOURCE_PLAN = {
  hedged: ["player-api", "tnktok"],
  then: ["tikwm", "page"],
} as const;
export type TikTokSourceId =
  | (typeof TIKTOK_SOURCE_PLAN.hedged)[number]
  | (typeof TIKTOK_SOURCE_PLAN.then)[number];

/**
 * Instagram sources, in order. The session is last and optional: every other
 * source works with the `INSTAGRAM_*` secrets unset.
 */
export const INSTAGRAM_SOURCE_ORDER = [
  "embed-page",
  "kkinstagram",
  "public-page",
  "session",
] as const;

/** Per-request limits, milliseconds. */
export const SOURCE_TIMEOUTS_MS = {
  tnktokMedia: 5_000,
  tnktokPage: 4_000,
  kkinstagram: 5_000,
  blueskyApi: 4_000,
  /** Preview-sized HTML or JSON from a service. */
  default: 5_000,
} as const;

/** Redirects followed after the first request to a service. */
export const MAX_SERVICE_REDIRECTS = 3;

/** Largest service HTML or JSON body read. */
export const SERVICE_BODY_MAX_BYTES = 256 * 1024;

// ── Hosts ───────────────────────────────────────────────────────────────────

export const EMBED_SOURCE_HOSTS = {
  /** `d.` answers with a redirect to the media file; the bare host with OG tags. */
  tnktokMedia: "d.tnktok.com",
  tnktokPage: "tnktok.com",
  kkinstagram: "kkinstagram.com",
  blueskyPublicApi: "public.api.bsky.app",
} as const;

/** Circuit-breaker names (see `@/lib/upstream-guard`), one per service host. */
export const EMBED_SOURCE_CIRCUITS = {
  tnktokMedia: "tnktok:media",
  tnktokPage: "tnktok:page",
  kkinstagram: "kkinstagram",
  blueskyApi: "bluesky:public-api",
} as const;

/**
 * Registrable names (first label before the TLD) of services that answer with
 * ads, notices or login pages. Never called, never followed.
 */
export const EXCLUDED_EMBED_HOST_NAMES = [
  "vxtiktok",
  "tfxktok",
  "rxddit",
  "instagramez",
  "vxinstagram",
  "goyimx",
  "eeinstagram",
  "kirkstagram",
  "bskx",
] as const;

export function isExcludedEmbedHost(hostname: string): boolean {
  const labels = hostname.toLowerCase().split(".");
  return EXCLUDED_EMBED_HOST_NAMES.some((name) => labels.includes(name));
}

/**
 * Hosts a redirect may land on. `suffixes` match the name itself or any
 * subdomain on a label boundary (`fbcdn.net` and `a.fbcdn.net`, never
 * `evil-fbcdn.net`); `exact` match one name only.
 */
export interface MediaHostPolicy {
  readonly suffixes: readonly string[];
  readonly exact: readonly string[];
}

export const INSTAGRAM_MEDIA_HOSTS: MediaHostPolicy = {
  suffixes: ["cdninstagram.com", "fbcdn.net"],
  exact: [],
};

/**
 * TikTok's own CDN domains (the region picks the name, so a Worker can be
 * handed another than a viewer is), and the players' names on tiktok.com.
 */
export const TIKTOK_MEDIA_HOSTS: MediaHostPolicy = {
  suffixes: ["tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com"],
  exact: ["v16-webapp-prime.us.tiktok.com", "v16-webapp-prime.tiktok.com"],
};

export function hostMatchesPolicy(
  hostname: string,
  policy: MediaHostPolicy,
): boolean {
  const host = hostname.toLowerCase();
  if (!host || host.endsWith(".") || isExcludedEmbedHost(host)) return false;
  if (policy.exact.includes(host)) return true;
  return policy.suffixes.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

// ── Signed-URL expiry ───────────────────────────────────────────────────────

/** kkinstagram's CDN links stay valid about 105 hours. */
export const INSTAGRAM_SIGNED_LIFETIME_MS = 105 * 60 * 60_000;
/** TikTok's CDN links stay valid 48 hours. */
export const TIKTOK_SIGNED_LIFETIME_MS = 48 * 60 * 60_000;
/** Cached data is dropped this long before a signed URL in it expires. */
export const SIGNED_URL_MARGIN_MS = 5 * 60_000;

/**
 * Signed-URL expiries named in `text` (a URL, or JSON holding URLs), epoch ms:
 *   - `x-expires=<epoch s>` (TikTok image links);
 *   - `oe=<hex epoch s>` (Instagram and Facebook CDN);
 *   - `/<32 hex>/<8 hex epoch s>/` in the path (TikTok video links).
 */
export function signedExpiriesMs(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(/[?&]x-expires=(\d{9,11})(?![\d])/g)) {
    found.push(Number(match[1]) * 1000);
  }
  for (const match of text.matchAll(
    /[?&]oe=([0-9a-fA-F]{8})(?![0-9a-fA-F])/g,
  )) {
    found.push(Number.parseInt(match[1], 16) * 1000);
  }
  for (const match of text.matchAll(
    /\/[0-9a-fA-F]{32}\/([0-9a-fA-F]{8})\/(?:video|audio)\//g,
  )) {
    found.push(Number.parseInt(match[1], 16) * 1000);
  }
  return found.filter((ms) => Number.isFinite(ms) && ms > 0);
}

export function earliestSignedExpiryMs(text: string): number | null {
  const all = signedExpiriesMs(text);
  return all.length ? Math.min(...all) : null;
}

/**
 * Seconds a value holding the URLs in `text` may be kept: `baseSeconds`, or
 * less when a signed URL in it expires sooner (minus the margin). 0 means do
 * not keep it at all.
 */
export function ttlSecondsBeforeExpiry(
  baseSeconds: number,
  text: string,
  now = Date.now(),
): number {
  const expiry = earliestSignedExpiryMs(text);
  if (expiry === null) return baseSeconds;
  const untilExpiry = Math.floor((expiry - SIGNED_URL_MARGIN_MS - now) / 1000);
  return Math.max(0, Math.min(baseSeconds, untilExpiry));
}

// ── Service text ────────────────────────────────────────────────────────────

const SERVICE_NAME_PATTERN =
  /\b(?:fx\s?tiktok|tnktok|kkinstagram|kkinsta|bskx|vxtiktok|tfxktok|vxinstagram|kirkstagram|eeinstagram|instagramez|rxddit|goyimx|fixupx|vxtwitter)\b/i;
const PROMO_LINE_PATTERN =
  /(?:powered by|made (?:with|by)|support (?:us|the (?:project|service))|donat(?:e|ion)|ko-?fi|patreon|buy me a coffee|join (?:our|the) discord|discord\.gg|invite (?:the )?bot|add (?:the )?bot|advert|sponsor|click here|visit (?:our|the) (?:site|website))/i;

/**
 * A service's own promo and branding removed from text it sent: any line that
 * names the service or reads like a pitch, and a trailing `via <service>`.
 */
export function stripServicePromo(
  text: string | undefined,
): string | undefined {
  if (!text) return undefined;
  const kept = text
    .replace(/\s+[-–—|·•]\s*(?:via|from|by)\s+\S+\s*$/i, (match) =>
      SERVICE_NAME_PATTERN.test(match) ? "" : match,
    )
    .split(/\r?\n/)
    .filter(
      (line) =>
        !SERVICE_NAME_PATTERN.test(line) && !PROMO_LINE_PATTERN.test(line),
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return kept || undefined;
}

/**
 * Titles and descriptions an ad, error, notice or login page carries instead
 * of a post. A page like that is never an embed.
 */
const NOT_A_POST_PATTERN =
  /^(?:notice|video unavailable|❌.*|error|not found|page not found|access denied|just a moment\.{0,3}|log ?in(?:\s*[•·|-]\s*instagram)?|instagram|sign ?up|tiktok - make your day|this (?:post|video|content) (?:is|may be) (?:no longer available|unavailable)|.*no longer available.*|.*legal request.*|.*create an account or log in.*)$/i;

export function isNotAPostText(text: string | undefined): boolean {
  const value = text?.trim();
  return !value || NOT_A_POST_PATTERN.test(value);
}

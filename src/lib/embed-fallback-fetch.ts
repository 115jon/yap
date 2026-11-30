// ── embed-fallback-fetch ────────────────────────────────────────────────────
// How untrusted third-party embed services are called.
//
//   - `fetchFollowingAllowlist` follows redirects by hand. Every hop must be
//     https, on the default port, without credentials, on a public address
//     (the same checks as `previewUrlBlockReason`), not an excluded service,
//     and on the allowlist for that request. A loop or too many hops throws.
//   - `resolveMediaRedirect` ends on an image or a video served from a media
//     CDN, checked with a one-kilobyte ranged GET; the body is never kept.
//   - `hedged` runs sources so the second starts if the first is slow, the
//     first complete answer wins, and the loser is aborted.
//
// The service is sent a canonical URL only: no query string, no cookies, no
// user data. Callers build their headers from scratch.

import { safeFetch, withTimeoutSignal } from "@/lib/safe-fetch";
import { upstreamGuard } from "@/lib/upstream-guard";
import {
  BlockedUrlError,
  TooManyRedirectsError,
  previewUrlBlockReason,
} from "@/lib/url-guard";
import {
  MAX_SERVICE_REDIRECTS,
  hostMatchesPolicy,
  isExcludedEmbedHost,
  signedExpiriesMs,
  type MediaHostPolicy,
} from "@/lib/embed-sources";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Bytes asked of a media file: enough to see it is one. */
const MEDIA_PROBE_RANGE = "bytes=0-1023";

/** Why {@link fetchFollowingAllowlist} refused a URL. */
export type HopRefusal =
  | "scheme"
  | "credentials"
  | "port"
  | "excluded-host"
  | "not-allowlisted"
  | "private-address"
  | "invalid-url"
  | "loop";

export class RedirectRefusedError extends Error {
  constructor(
    readonly reason: HopRefusal,
    readonly url: string,
  ) {
    super(`Embed service redirect refused: ${reason}`);
    this.name = "RedirectRefusedError";
  }
}

/** The reason a hop may not be fetched, or null. Hops after the first also need the allowlist. */
export function hopRefusal(
  rawUrl: string,
  options: { allow: (hostname: string) => boolean },
): HopRefusal | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "invalid-url";
  }
  if (url.protocol !== "https:") return "scheme";
  if (url.username || url.password) return "credentials";
  // Default port only: `new URL` leaves "" for :443.
  if (url.port !== "") return "port";
  if (isExcludedEmbedHost(url.hostname)) return "excluded-host";
  if (previewUrlBlockReason(url)) return "private-address";
  if (!options.allow(url.hostname)) return "not-allowlisted";
  return null;
}

export interface FollowOptions {
  /** Circuit name for the first request (the service itself). */
  provider: string;
  /** Hosts the first request may go to (the service). */
  serviceHosts: readonly string[];
  /** Hosts a redirect may land on, besides the service's own. */
  redirectPolicy: MediaHostPolicy;
  headers: Record<string, string>;
  /**
   * One deadline for the whole chain (every hop, and reading the body of the
   * response returned), not for each hop.
   */
  timeoutMs: number;
  signal?: AbortSignal;
  maxRedirects?: number;
  /** Statuses that open the service's circuit at once (429 always does). */
  tripOn?: ReadonlyArray<number>;
}

export interface FollowResult {
  response: Response;
  /** The URL that produced `response`. */
  finalUrl: string;
  /** Every URL requested, first to last. */
  hops: string[];
}

function guardedServiceFetch(
  provider: string,
  url: string,
  init: RequestInit,
  options: {
    /** The chain's deadline, combined with the caller's signal. */
    signal: AbortSignal;
    callerSignal?: AbortSignal;
    tripOn?: ReadonlyArray<number>;
  },
): Promise<Response> {
  return upstreamGuard.run(
    provider,
    () =>
      safeFetch(url, { ...init, redirect: "manual", signal: options.signal }),
    {
      tripOn: options.tripOn,
      // A hedge loser aborted on purpose says nothing about the service; the
      // deadline passing does.
      classifyError: () =>
        options.callerSignal?.aborted ? "ignore" : "failure",
    },
  );
}

/**
 * GET `startUrl` and follow redirects by hand, checking every hop. The first
 * request goes through the service's circuit; later hops (a CDN's signed URL)
 * do not. Throws {@link RedirectRefusedError}, `UpstreamBlockedError` (circuit
 * open) or `TooManyRedirectsError`; network errors propagate.
 */
export async function fetchFollowingAllowlist(
  startUrl: string,
  options: FollowOptions,
  init: { range?: boolean } = {},
): Promise<FollowResult> {
  const maxRedirects = options.maxRedirects ?? MAX_SERVICE_REDIRECTS;
  const visited = new Set<string>();
  const hops: string[] = [];
  let current = startUrl;
  // Still armed while the caller reads the body it is handed back.
  const signal = withTimeoutSignal(options.signal, options.timeoutMs);

  for (let hop = 0; ; hop += 1) {
    const refusal = hopRefusal(current, {
      allow: (hostname) =>
        options.serviceHosts.includes(hostname.toLowerCase()) ||
        (hop > 0 && hostMatchesPolicy(hostname, options.redirectPolicy)),
    });
    if (refusal) {
      throw new RedirectRefusedError(refusal, current);
    }
    if (visited.has(current)) throw new RedirectRefusedError("loop", current);
    visited.add(current);
    hops.push(current);

    const headers = new Headers(options.headers);
    if (init.range && hop > 0) headers.set("Range", MEDIA_PROBE_RANGE);
    const requestInit: RequestInit = { method: "GET", headers };
    const response =
      hop === 0
        ? await guardedServiceFetch(options.provider, current, requestInit, {
            signal,
            callerSignal: options.signal,
            tripOn: options.tripOn,
          })
        : await safeFetch(current, {
            ...requestInit,
            redirect: "manual",
            signal,
          });

    const location = response.headers.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      return { response, finalUrl: current, hops };
    }
    await response.body?.cancel().catch(() => {});
    if (hop >= maxRedirects) throw new TooManyRedirectsError(current);
    try {
      current = new URL(location, current).toString();
    } catch {
      throw new BlockedUrlError("invalid-redirect", location);
    }
  }
}

export interface ResolvedMedia {
  /** The CDN URL a viewer's media proxy fetches. */
  url: string;
  kind: "image" | "video";
  contentType: string;
  /** Earliest signed expiry in `url`, epoch ms, when it has one. */
  expiresAtMs?: number;
}

/**
 * The media a service redirects to: an image or a video on a CDN of
 * `mediaPolicy`. Null when the service answered with anything else (an HTML
 * page, an error, an ad redirect, a login wall, a file of another type).
 */
export async function resolveMediaRedirect(
  startUrl: string,
  options: FollowOptions & { mediaPolicy: MediaHostPolicy },
): Promise<ResolvedMedia | null> {
  const { response, finalUrl } = await fetchFollowingAllowlist(
    startUrl,
    { ...options, redirectPolicy: options.mediaPolicy },
    { range: true },
  );
  await response.body?.cancel().catch(() => {});
  // Ending on the service itself is not media: nothing was redirected.
  if (!hostMatchesPolicy(new URL(finalUrl).hostname, options.mediaPolicy)) {
    return null;
  }
  if (response.status !== 200 && response.status !== 206) return null;
  const contentType =
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ??
    "";
  if (contentType === "image/svg+xml") return null;
  const kind = contentType.startsWith("video/")
    ? "video"
    : contentType.startsWith("image/")
      ? "image"
      : null;
  if (!kind) return null;
  const expiries = signedExpiriesMs(finalUrl);
  return {
    url: finalUrl,
    kind,
    contentType,
    expiresAtMs: expiries.length ? Math.min(...expiries) : undefined,
  };
}

/** A response's media type without parameters, lowercased; "" when absent. */
export function contentTypeOf(response: Response): string {
  return (
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ??
    ""
  );
}

// ── Hedging ─────────────────────────────────────────────────────────────────

export interface HedgeSource<T> {
  name: string;
  run: (signal: AbortSignal) => Promise<T>;
}

export interface HedgeSettled<T> {
  name: string;
  value?: T;
  error?: unknown;
}

export interface HedgeResult<T> {
  /** The first source whose answer was complete; the others were aborted. */
  winner?: HedgeSettled<T>;
  /** Every source that settled before the race ended, in source order. */
  settled: HedgeSettled<T>[];
}

/**
 * Run `sources` in order: the next one starts when the one before has not
 * answered after `delayMs`, or as soon as it fails or answers incompletely.
 * The first complete answer ends the race and aborts every other source.
 * With no complete answer, resolves once all have settled.
 */
export function hedged<T>(
  sources: ReadonlyArray<HedgeSource<T>>,
  options: {
    delayMs: number;
    isComplete: (value: T) => boolean;
    /** An incomplete answer worth taking once `graceMs` passed without a better one. */
    isUsable?: (value: T) => boolean;
    graceMs?: number;
    signal?: AbortSignal;
  },
): Promise<HedgeResult<T>> {
  return new Promise((resolve) => {
    const controllers = sources.map(() => new AbortController());
    const outcomes: Array<HedgeSettled<T> | undefined> = sources.map(
      () => undefined,
    );
    let started = 0;
    let settledCount = 0;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;

    const finish = (winner?: HedgeSettled<T>) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (grace) clearTimeout(grace);
      for (const controller of controllers) {
        if (!controller.signal.aborted && winner) controller.abort();
      }
      resolve({
        winner,
        settled: outcomes.filter((entry): entry is HedgeSettled<T> =>
          Boolean(entry),
        ),
      });
    };

    const startNext = () => {
      if (finished || started >= sources.length) return;
      const index = started;
      started += 1;
      const source = sources[index];
      const parent = options.signal;
      if (parent) {
        if (parent.aborted) controllers[index].abort();
        else
          parent.addEventListener("abort", () => controllers[index].abort(), {
            once: true,
          });
      }
      if (started < sources.length) {
        timer = setTimeout(startNext, options.delayMs);
      }
      const settle = (entry: HedgeSettled<T>) => {
        if (finished) return;
        outcomes[index] = entry;
        settledCount += 1;
        if (entry.error === undefined && options.isComplete(entry.value as T)) {
          finish(entry);
          return;
        }
        if (
          grace === undefined &&
          options.graceMs !== undefined &&
          entry.error === undefined &&
          options.isUsable?.(entry.value as T)
        ) {
          grace = setTimeout(() => finish(entry), options.graceMs);
        }
        if (started < sources.length) {
          // The answer was not enough: do not wait out the delay.
          if (timer) clearTimeout(timer);
          startNext();
        } else if (settledCount >= started) {
          finish();
        }
      };
      let pending: Promise<T>;
      try {
        pending = source.run(controllers[index].signal);
      } catch (error) {
        pending = Promise.reject(error);
      }
      pending.then(
        (value) => settle({ name: source.name, value }),
        (error: unknown) =>
          settle({ name: source.name, error: error ?? new Error("failed") }),
      );
    };

    if (sources.length === 0) finish();
    else startNext();
  });
}

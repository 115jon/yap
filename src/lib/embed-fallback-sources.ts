// ── embed-fallback-sources ──────────────────────────────────────────────────
// The third-party services asked for embeds when the platform itself will not
// say (see embed-sources for hosts, order and timeouts):
//
//   - tnktok: d.tnktok.com redirects to the TikTok video file; tnktok.com's
//     Open Graph tags carry the caption and author.
//   - kkinstagram: redirects an Instagram post to its media file.
//   - Bluesky's public AppView: text, author, avatar, counts, images.
//
// Each returns data or null, never a verdict about the post. A service that
// fails, refuses, or answers with an ad, notice or login page tells us
// nothing about whether the post exists: only a platform's own answer may
// call a post gone, and Bluesky's `getPosts` is the platform.

import { getBotUserAgent } from "@/lib/platform";
import { parseHtmlMeta } from "@/lib/html-meta";
import {
  readJsonCapped,
  readTextCapped,
  readTextUntil,
  safeFetch,
} from "@/lib/safe-fetch";
import { safeParse } from "@/lib/schema";
import { upstreamGuard } from "@/lib/upstream-guard";
import {
  EMBED_SOURCE_CIRCUITS,
  EMBED_SOURCE_HOSTS,
  INSTAGRAM_MEDIA_HOSTS,
  SERVICE_BODY_MAX_BYTES,
  SOURCE_TIMEOUTS_MS,
  TIKTOK_MEDIA_HOSTS,
  isNotAPostText,
  stripServicePromo,
} from "@/lib/embed-sources";
import {
  contentTypeOf,
  fetchFollowingAllowlist,
  resolveMediaRedirect,
  type ResolvedMedia,
} from "@/lib/embed-fallback-fetch";
import {
  BlueskyGetPostsResponse,
  BlueskyResolveHandleResponse,
  blueskyHidesFromLoggedOut,
  type BlueskyPostView,
} from "@/lib/vendor-payloads/bluesky";
import { TnktokOgFields } from "@/lib/vendor-payloads/tiktok";

function serviceHeaders(accept: string) {
  return {
    "User-Agent": getBotUserAgent(),
    Accept: accept,
    "Accept-Language": "en-US,en;q=0.9",
  };
}

// ── tnktok ──────────────────────────────────────────────────────────────────

export interface TnktokOg {
  authorName?: string;
  authorHandle?: string;
  caption?: string;
  width?: number;
  height?: number;
}

export interface TnktokAnswer {
  /** The video file, when d.tnktok.com redirected to one. */
  video: ResolvedMedia | null;
  /** Caption and author, when the page described a post. */
  og: TnktokOg | null;
}

/** `NASA (@nasa)` -> name and handle. */
function readTnktokAuthor(title: string): {
  name: string;
  handle?: string;
} {
  const match = title.match(/^(.*?)\s*\(@([A-Za-z0-9._]+)\)\s*$/);
  return match
    ? { name: match[1].trim() || match[2], handle: match[2] }
    : { name: title.trim() };
}

/** Read tnktok's tags. Null for a notice, error or unavailable page. Exported for tests. */
export function readTnktokOg(html: string): TnktokOg | null {
  const meta = parseHtmlMeta(html);
  const decoded = safeParse(TnktokOgFields, {
    title: meta.get("og:title"),
    description: meta.get("og:description"),
    videoWidth: meta.get("og:video:width"),
    videoHeight: meta.get("og:video:height"),
  });
  if (!decoded.success) return null;
  const { title, description, videoWidth, videoHeight } = decoded.data;
  if (isNotAPostText(title)) return null;
  const author = readTnktokAuthor(title ?? "");
  const caption = isNotAPostText(description)
    ? undefined
    : stripServicePromo(description);
  return {
    authorName: stripServicePromo(author.name),
    authorHandle: author.handle,
    caption,
    width: videoWidth,
    height: videoHeight,
  };
}

function tnktokPostPath(post: { id: string; handle?: string }): string {
  return post.handle
    ? `/@${encodeURIComponent(post.handle)}/video/${post.id}`
    : `/video/${post.id}`;
}

async function fetchTnktokVideo(
  post: { id: string; handle?: string },
  signal?: AbortSignal,
): Promise<ResolvedMedia | null> {
  const media = await resolveMediaRedirect(
    // The generate route needs no handle; with one the path is the post's own.
    post.handle
      ? `https://${EMBED_SOURCE_HOSTS.tnktokMedia}${tnktokPostPath(post)}`
      : `https://${EMBED_SOURCE_HOSTS.tnktokMedia}/generate/video/${post.id}`,
    {
      provider: EMBED_SOURCE_CIRCUITS.tnktokMedia,
      serviceHosts: [EMBED_SOURCE_HOSTS.tnktokMedia],
      redirectPolicy: TIKTOK_MEDIA_HOSTS,
      mediaPolicy: TIKTOK_MEDIA_HOSTS,
      headers: serviceHeaders("video/*,*/*;q=0.5"),
      timeoutMs: SOURCE_TIMEOUTS_MS.tnktokMedia,
      signal,
      tripOn: [403],
    },
  );
  return media?.kind === "video" ? media : null;
}

async function fetchTnktokOg(
  post: { id: string; handle?: string },
  signal?: AbortSignal,
): Promise<TnktokOg | null> {
  const { response } = await fetchFollowingAllowlist(
    `https://${EMBED_SOURCE_HOSTS.tnktokPage}${tnktokPostPath(post)}`,
    {
      provider: EMBED_SOURCE_CIRCUITS.tnktokPage,
      serviceHosts: [EMBED_SOURCE_HOSTS.tnktokPage],
      redirectPolicy: { suffixes: [], exact: [] },
      headers: serviceHeaders("text/html,*/*;q=0.5"),
      timeoutMs: SOURCE_TIMEOUTS_MS.tnktokPage,
      signal,
      tripOn: [403],
    },
  );
  if (response.status !== 200 || contentTypeOf(response) !== "text/html") {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const html = await readTextUntil(
    response,
    (text) => /<\/head\s*>/i.test(text),
    SERVICE_BODY_MAX_BYTES,
  );
  return readTnktokOg(html);
}

/**
 * Ask tnktok for a TikTok video's file and its caption and author, both at
 * once. Throws only when neither request could be made (network, circuit
 * open, refused redirect); an answer that is not a post is `{ null, null }`.
 */
export async function fetchTnktokSource(
  post: { id: string; handle?: string },
  signal?: AbortSignal,
): Promise<TnktokAnswer> {
  const [video, og] = await Promise.allSettled([
    fetchTnktokVideo(post, signal),
    fetchTnktokOg(post, signal),
  ]);
  if (video.status === "rejected" && og.status === "rejected") {
    throw video.reason;
  }
  return {
    video: video.status === "fulfilled" ? video.value : null,
    og: og.status === "fulfilled" ? og.value : null,
  };
}

// ── kkinstagram ─────────────────────────────────────────────────────────────

const INSTAGRAM_SHORTCODE = /^[A-Za-z0-9_-]{5,40}$/;

/**
 * The media kkinstagram redirects a post to. Only the canonical path
 * (`/p/<code>/` or `/reel/<code>/`) is sent. Null when the service answered
 * with anything but an image or video on Instagram's CDN.
 */
export async function fetchKkInstagramMedia(
  post: { shortcode: string; kind?: "p" | "reel" },
  signal?: AbortSignal,
): Promise<ResolvedMedia | null> {
  if (!INSTAGRAM_SHORTCODE.test(post.shortcode)) return null;
  return resolveMediaRedirect(
    `https://${EMBED_SOURCE_HOSTS.kkinstagram}/${post.kind ?? "p"}/${post.shortcode}/`,
    {
      provider: EMBED_SOURCE_CIRCUITS.kkinstagram,
      serviceHosts: [EMBED_SOURCE_HOSTS.kkinstagram],
      redirectPolicy: INSTAGRAM_MEDIA_HOSTS,
      mediaPolicy: INSTAGRAM_MEDIA_HOSTS,
      headers: serviceHeaders("image/*,video/*;q=0.9,*/*;q=0.1"),
      timeoutMs: SOURCE_TIMEOUTS_MS.kkinstagram,
      signal,
      tripOn: [403],
    },
  );
}

// ── Bluesky ─────────────────────────────────────────────────────────────────

export type BlueskyLookup =
  /** Bluesky answered with the post. */
  | { status: "ok"; post: BlueskyPostView }
  /** Bluesky answered and the post is not there: deleted, or never existed. */
  | { status: "gone" }
  /** No answer worth a verdict (network, rate limit, 5xx, unreadable). */
  | { status: "unavailable"; transient: boolean };

const BLUESKY_RKEY = /^[A-Za-z0-9._~-]{1,64}$/;
const BLUESKY_ACTOR =
  /^(?:did:[a-z]+:[A-Za-z0-9._:%-]+|[A-Za-z0-9.-]+\.[A-Za-z]{2,})$/;

/** `https://bsky.app/profile/<actor>/post/<rkey>` -> its two parts. */
export function parseBlueskyPostUrl(
  rawUrl: string,
): { actor: string; rkey: string } | null {
  try {
    const parsed = new URL(rawUrl);
    const match = parsed.pathname.match(
      /^\/profile\/([^/]+)\/post\/([^/]+)\/?$/,
    );
    if (!match) return null;
    const actor = decodeURIComponent(match[1]);
    const rkey = decodeURIComponent(match[2]);
    if (!BLUESKY_ACTOR.test(actor) || !BLUESKY_RKEY.test(rkey)) return null;
    return { actor: actor.toLowerCase(), rkey };
  } catch {
    return null;
  }
}

function blueskyApiUrl(method: string, query: Record<string, string>): string {
  const params = new URLSearchParams(query);
  return `https://${EMBED_SOURCE_HOSTS.blueskyPublicApi}/xrpc/${method}?${params}`;
}

async function blueskyGet(
  url: string,
  signal?: AbortSignal,
): Promise<Response> {
  return upstreamGuard.run(
    EMBED_SOURCE_CIRCUITS.blueskyApi,
    () =>
      safeFetch(
        url,
        {
          headers: serviceHeaders("application/json"),
          redirect: "manual",
          signal,
        },
        { timeoutMs: SOURCE_TIMEOUTS_MS.blueskyApi },
      ),
    {
      classifyError: () => (signal?.aborted ? "ignore" : "failure"),
    },
  );
}

/**
 * A handle's DID. A handle that does not resolve (400, 404) is an error like
 * any other here: it may be a typo, a handle that moved, or a lookup that
 * failed, and says nothing about whether the post exists.
 */
async function resolveBlueskyHandle(
  handle: string,
  signal?: AbortSignal,
): Promise<{ did: string } | { error: true }> {
  const response = await blueskyGet(
    blueskyApiUrl("com.atproto.identity.resolveHandle", { handle }),
    signal,
  );
  if (!response.ok || contentTypeOf(response) !== "application/json") {
    await response.body?.cancel().catch(() => {});
    return { error: true };
  }
  const payload = await readJsonCapped(
    response,
    BlueskyResolveHandleResponse,
    SERVICE_BODY_MAX_BYTES,
  );
  return payload?.did?.startsWith("did:")
    ? { did: payload.did }
    : { error: true };
}

/**
 * One Bluesky post from the public AppView. A post the API does not list is
 * gone (that answer is the platform's own); a handle that does not resolve is
 * unavailable, and so is a post whose author hid it from logged-out viewers.
 */
export async function fetchBlueskyPost(
  actor: string,
  rkey: string,
  signal?: AbortSignal,
): Promise<BlueskyLookup> {
  try {
    let did = actor;
    if (!actor.startsWith("did:")) {
      const resolved = await resolveBlueskyHandle(actor, signal);
      if ("error" in resolved) {
        return { status: "unavailable", transient: true };
      }
      did = resolved.did;
    }
    const response = await blueskyGet(
      blueskyApiUrl("app.bsky.feed.getPosts", {
        uris: `at://${did}/app.bsky.feed.post/${rkey}`,
      }),
      signal,
    );
    if (!response.ok || contentTypeOf(response) !== "application/json") {
      await response.body?.cancel().catch(() => {});
      return {
        status: "unavailable",
        transient: response.status === 429 || response.status >= 500,
      };
    }
    // Checked on the raw payload: the schema reads a `posts` that is not an
    // array as absent, which would look like a post that is gone.
    const raw: unknown = JSON.parse(
      await readTextCapped(response, SERVICE_BODY_MAX_BYTES),
    );
    const rawPosts =
      typeof raw === "object" && raw !== null && "posts" in raw
        ? raw.posts
        : undefined;
    if (!Array.isArray(rawPosts)) {
      return { status: "unavailable", transient: true };
    }
    if (rawPosts.length === 0) return { status: "gone" };
    const decoded = safeParse(BlueskyGetPostsResponse, raw);
    const post = decoded.success ? decoded.data.posts?.[0] : undefined;
    if (!post) return { status: "unavailable", transient: true };
    // The author opted out of logged-out viewing: the caller falls back to
    // the page's OpenGraph tags, which respect that. Not a verdict on the post.
    if (blueskyHidesFromLoggedOut(post)) {
      return { status: "unavailable", transient: false };
    }
    return { status: "ok", post };
  } catch {
    return { status: "unavailable", transient: true };
  }
}

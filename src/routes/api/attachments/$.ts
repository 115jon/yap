import { waitUntil } from "cloudflare:workers";
import { apiError, getBucket, getDB, getEnv } from "@/lib/api-helpers";
import {
  attachmentCacheKeyUrl,
  isAnimatedPng,
  isThumbnailableType,
  MAX_EDGE_CACHED_BYTES,
  MAX_THUMBNAIL_SOURCE_BYTES,
  snapThumbnailWidth,
  THUMBNAIL_PARAM,
  thumbnailFormat,
} from "@/lib/attachment-thumbnail";
import { clog } from "@/lib/console-logger";
import { requireMediaAuth } from "@/lib/media-auth";
import { requireMediaChannelAccess } from "@/lib/media-channel-access";
import {
  parseR2ByteRangeHeader,
  resolveR2ByteRangeHeader,
  resolveServedR2Range,
  toR2GetOptions,
} from "@/lib/r2-range";
import { createFileRoute } from "@tanstack/react-router";

const log = clog("attachments");

// Content types that should NEVER be served as their declared type.
// These are re-typed to application/octet-stream to force download
// and prevent the browser from interpreting them as executable content.
const DANGEROUS_CONTENT_TYPES = new Set([
  "text/html",
  "text/xml",
  "application/xhtml+xml",
  "image/svg+xml", // SVGs can contain embedded scripts
  "application/javascript",
  "text/javascript",
  "application/x-httpd-php",
]);

const MEDIA_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; script-src 'none';";

const IMMUTABLE_PRIVATE = "private, max-age=31536000, immutable";
const IMMUTABLE_PUBLIC = "public, max-age=31536000, immutable";

function applySecurityHeaders(headers: Headers): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", MEDIA_CSP);
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
}

function unsatisfiableRange(size: number): Response {
  const headers = new Headers();
  headers.set("Content-Range", `bytes */${size}`);
  applySecurityHeaders(headers);
  return new Response(null, { status: 416, headers });
}

/** 416 for a range that fits no byte of the object, which needs its size. */
async function rangeNotSatisfiable(
  bucket: CloudflareEnv["BUCKET"],
  key: string,
  rangeHeader: string | null,
  cause?: unknown,
): Promise<Response> {
  const metadata = await readWithSecondTry(() => bucket.head(key));
  if (!metadata) return apiError("File not found", 404);
  if (cause !== undefined) {
    // R2 refused a range that looked fine: only a 416 if it truly misses.
    if (!resolveR2ByteRangeHeader(rangeHeader, metadata.size).invalid) {
      throw cause;
    }
  }
  return unsatisfiableRange(metadata.size);
}

/**
 * One R2 read, tried a second time when the storage itself failed for a
 * moment: R2 ends the message with 10001 (internal error) or 10043
 * (unavailable). Nothing has been sent yet, so the reader sees one answer.
 * Nothing else is tried again: a bad range or a missing permission fails the
 * same way, and a rate limit should not get a second hit at once.
 */
async function readWithSecondTry<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/\((10001|10043)\)$/.test(message)) throw error;
    log.warn("Storage read failed, reading again", { message });
    return read();
  }
}

function getEdgeCache(): Cache | null {
  const store = (globalThis as { caches?: { default?: Cache } }).caches;
  return store?.default ?? null;
}

// GET /api/attachments/{channelId}/{attachmentId}/{filename}[?w=640]
// R2 key = attachments/{channelId}/{attachmentId}/{filename}
export const GET = async ({ request, params }: any) => {
  const authResult = await requireMediaAuth(request);
  if (authResult instanceof Response) return authResult;

  const { _splat } = params as { _splat?: string };
  const splatPath = _splat || "";
  const pathParts = splatPath.split("/");
  if (pathParts.length !== 3 || pathParts.some((part: string) => !part)) {
    return apiError("File not found", 404);
  }

  const [channelId, attachmentId, requestedFilename] = pathParts;
  const requestedKey = `attachments/${channelId}/${attachmentId}/${requestedFilename}`;

  // ── What is asked for ──────────────────────────────────────────────
  const rangeHeader = request.headers.get("Range");
  const parsedRange = parseR2ByteRangeHeader(rangeHeader);
  // `?w=` asks for a scaled copy. A ranged request wants the original's
  // bytes, so it ignores `w`.
  const width = parsedRange.requested
    ? null
    : snapThumbnailWidth(
        new URL(request.url).searchParams.get(THUMBNAIL_PARAM),
      );
  const format = thumbnailFormat(request.headers.get("Accept"));

  // ── Authorization, all at once ─────────────────────────────────────
  // The capability (`?cap=`) is checked by requireMediaAuth above. It binds
  // the user, an expiry and this exact URL (path and query), but it is
  // signed by the client with a grant key that covers every URL for that
  // user: a user can sign any attachment path they have heard of. So a valid
  // cap says who is asking and that the grant is live, never that they may
  // read this channel, and it cannot replace the channel check or the row
  // check below (membership can change inside the cap's few hours, and an
  // attachment can be deleted). Scoping the cap to one object would need the
  // server to mint it per object after checking access, which the clients'
  // synchronous URL signing does not allow. What is saved instead: the
  // channel check is remembered for seconds (lib/media-channel-access),
  // and it runs together with the row lookup and the edge-cache read
  // instead of one after the other. Nothing is served before both pass.
  const edgeCache = parsedRange.requested ? null : getEdgeCache();
  const cacheRequest = new Request(
    attachmentCacheKeyUrl(requestedKey, width ? { width, format } : undefined),
  );
  const [accessResult, attachment, cached] = await Promise.all([
    requireMediaChannelAccess(authResult.userId, channelId),
    getDB()
      .prepare(
        `SELECT a.file_key, a.filename, m.channel_id
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
         WHERE a.id = ? AND m.channel_id = ?
         LIMIT 1`,
      )
      .bind(attachmentId, channelId)
      .first<{
        file_key: string;
        filename: string;
        channel_id: string;
      }>(),
    edgeCache
      ? edgeCache.match(cacheRequest).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  if (accessResult instanceof Response) return accessResult;

  if (
    !attachment ||
    attachment.channel_id !== channelId ||
    attachment.file_key !== requestedKey
  ) {
    return apiError("File not found", 404);
  }

  // Served from the edge cache only now, after both checks.
  if (cached) {
    const headers = new Headers(cached.headers);
    headers.set("Cache-Control", IMMUTABLE_PRIVATE);
    headers.set("Vary", "Origin");
    return new Response(cached.body, { status: 200, headers });
  }

  const key = attachment.file_key;
  const bucket = getBucket();

  // ── One R2 read: range and preconditions from the request ──────────
  if (parsedRange.requested && parsedRange.invalid) {
    return rangeNotSatisfiable(bucket, key, rangeHeader);
  }

  const previewRequested = width !== null;
  let object: R2ObjectBody | R2Object | null;
  try {
    object = await readWithSecondTry<R2ObjectBody | R2Object | null>(() =>
      previewRequested
        ? bucket.get(key)
        : bucket.get(key, {
            ...toR2GetOptions(parsedRange.range),
            onlyIf: request.headers,
          }),
    );
  } catch (error) {
    // A range past the end of the object throws; answer it as a 416.
    if (parsedRange.requested) {
      return rangeNotSatisfiable(bucket, key, rangeHeader, error);
    }
    throw error;
  }
  if (!object) {
    return apiError("File not found", 404);
  }

  const originalType =
    object.httpMetadata?.contentType || "application/octet-stream";
  const filename =
    attachment.filename
      .split("")
      .map((character: string) => {
        const code = character.charCodeAt(0);
        return code < 32 ||
          code === 127 ||
          character === '"' ||
          character === "\\"
          ? "_"
          : character;
      })
      .join("") || "download";

  const headers = new Headers();
  if (object.httpEtag) headers.set("ETag", object.httpEtag);
  // Vary: Origin ensures the browser keeps separate cache entries for CORS and no-CORS requests
  // to the same URL. Without this, an <img> load (no-CORS, no ACAO header stored) can prevent
  // a subsequent fetch() (CORS mode) from seeing the Access-Control-Allow-Origin header.
  headers.set("Vary", "Origin");
  applySecurityHeaders(headers);

  // A precondition (If-None-Match, ...) that R2 evaluated against the
  // request: the object comes back without a body.
  if (!("body" in object) || !object.body) {
    const failed =
      request.headers.has("If-Match") ||
      request.headers.has("If-Unmodified-Since");
    headers.set("Cache-Control", IMMUTABLE_PRIVATE);
    return new Response(null, { status: failed ? 412 : 304, headers });
  }
  let body = object.body as ReadableStream;

  // ── Security: neutralize dangerous content types ──────────────────
  let contentType = DANGEROUS_CONTENT_TYPES.has(originalType)
    ? "application/octet-stream"
    : originalType;
  object.writeHttpMetadata(headers);
  const size = object.size;
  let contentLength: number | null = object.size;
  let isPreview = false;

  // ── Scaled copy for an inline preview ──────────────────────────────
  // A `?w=` request that does not end as a scaled copy is answered with the
  // original. Whether that answer may be kept under the preview's cache key
  // depends on why:
  //   - "stable": the same every time for this object (a type that is not
  //     scaled, an object too large to scale, an animated PNG). Kept.
  //   - "transient": the transformer is missing or failed, which a later
  //     request may not repeat. Never kept, and the client is told not to
  //     keep it either.
  let originalFallback: "stable" | "transient" | null = null;
  if (width !== null) {
    const images = getEnv().IMAGES;
    if (
      !isThumbnailableType(contentType) ||
      object.size > MAX_THUMBNAIL_SOURCE_BYTES
    ) {
      originalFallback = "stable";
    } else if (!images) {
      originalFallback = "transient";
    } else {
      // An APNG is stored as `image/png`; scaling it would leave a still.
      let animated = false;
      if (contentType.split(";", 1)[0].trim().toLowerCase() === "image/png") {
        const [probe, rest] = body.tee();
        body = rest;
        animated = await isAnimatedPng(probe);
      }
      if (animated) {
        originalFallback = "stable";
      } else {
        try {
          const scaled = await images
            .input(body as ReadableStream<Uint8Array>)
            .transform({ width, fit: "scale-down" })
            .output({
              format:
                format === "webp"
                  ? "image/webp"
                  : contentType.toLowerCase().startsWith("image/png")
                    ? "image/png"
                    : "image/jpeg",
              quality: 85,
            });
          body = scaled.image();
          contentType = scaled.contentType();
          contentLength = null;
          isPreview = true;
          // The stored encoding described the original's bytes, not these.
          headers.delete("Content-Encoding");
        } catch (error) {
          // An image the transformer cannot read: the original, read again
          // because the first body is spent.
          log.warn("Preview failed, serving the original", {
            message: error instanceof Error ? error.message : String(error),
          });
          originalFallback = "transient";
          const again = await readWithSecondTry(() => bucket.get(key));
          if (!again?.body) return apiError("File not found", 404);
          body = again.body;
          object = again;
        }
      }
    }
  }

  headers.set("Content-Type", contentType);
  // Always use "attachment" — embedded <video>/<img> tags ignore Content-Disposition
  // entirely (they just consume the bytes), so inline playback still works. This only
  // affects top-level navigation (download clicks), matching Discord's CDN behavior.
  headers.set("Content-Disposition", `attachment; filename="${filename}"`);

  let status = 200;

  if (parsedRange.requested) {
    status = 206;
    // Partial responses MUST NOT be cached aggressively. CEF/Chromium will try
    // to satisfy future Range requests from its HTTP cache — but the cached 206
    // only covers the original byte range, so a subsequent request for a
    // different range triggers ERR_REQUEST_RANGE_NOT_SATISFIABLE internally
    // without ever hitting the network.
    headers.set("Cache-Control", "no-store");
    headers.set("Accept-Ranges", "bytes");

    // R2 reports the bytes it served; failing that, the request resolved
    // against the object's size.
    const served = resolveServedR2Range(object.range, parsedRange.range, size);
    if (!served) {
      void body.cancel().catch(() => {});
      return unsatisfiableRange(size);
    }
    headers.set(
      "Content-Range",
      `bytes ${served.offset}-${served.offset + served.length - 1}/${size}`,
    );
    contentLength = served.length;
  } else {
    // Media types (video/audio) need range-request support for seeking.
    // A cached 200 with `immutable` can keep the browser from
    // issuing fresh Range requests, so scrubbing/seeking breaks (always goes
    // back to the beginning). Use `no-store` for media to ensure every seek
    // hits the server with a proper Range header. Images and other static
    // assets keep the long cache since they don't need seeking.
    const isMedia =
      contentType.startsWith("video/") || contentType.startsWith("audio/");
    headers.set(
      "Cache-Control",
      isMedia || originalFallback === "transient"
        ? "no-store"
        : IMMUTABLE_PRIVATE,
    );
    if (!isPreview) headers.set("Accept-Ranges", "bytes");
  }
  if (contentLength !== null) {
    headers.set("Content-Length", contentLength.toString());
  } else {
    headers.delete("Content-Length");
  }

  const response = new Response(body, { status, headers });

  // ── Edge cache: whole immutable images, keyed by attachment, not cap ─
  // An attachment's bytes never change under its key, so a 200 image is
  // kept (a scaled copy under its width and format). Reads check
  // authorization first (above), so the copy is never served around it.
  if (
    edgeCache &&
    status === 200 &&
    originalFallback !== "transient" &&
    contentType.startsWith("image/") &&
    (isPreview || size <= MAX_EDGE_CACHED_BYTES)
  ) {
    const stored = new Headers(headers);
    stored.set("Cache-Control", IMMUTABLE_PUBLIC);
    stored.delete("Vary");
    waitUntil(
      edgeCache
        .put(
          cacheRequest,
          new Response(response.clone().body, { status: 200, headers: stored }),
        )
        .catch((error: unknown) => {
          log.warn("Edge cache write failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        }),
    );
  }

  return response;
};

export const Route = createFileRoute("/api/attachments/$")({
  server: {
    handlers: {
      GET,
    },
  },
});

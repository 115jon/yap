/**
 * Image previews of attachments: `GET /api/attachments/{channel}/{id}/{name}?w=640`
 * answers a scaled copy (`scale-down`: never enlarged)
 * for inline previews. A request without `w` is the original, which the
 * full-size viewer and downloads keep using.
 *
 * Shared by the attachment route (which snaps `w` to a width it will
 * produce, so a client cannot ask for thousands of different transforms) and
 * the web client (which builds the preview URL).
 */

/** The widths a preview can have, ascending. */
export const THUMBNAIL_WIDTHS = [160, 320, 640, 1280] as const;
export type ThumbnailWidth = (typeof THUMBNAIL_WIDTHS)[number];

export const THUMBNAIL_PARAM = "w";

/**
 * Types that are scaled. Not GIF, `image/apng` or WebP: a scaled copy would
 * be a still of an animation. Not SVG: it is never served as an image.
 *
 * An APNG is usually stored as `image/png`, which the type alone cannot tell
 * from a still PNG, so a PNG is also checked for animation by its bytes
 * (`isAnimatedPng`) before it is scaled.
 */
const THUMBNAIL_SOURCE_TYPES = new Set(["image/jpeg", "image/png"]);

/** Whether a preview is made for this content type (parameters ignored). */
export function isThumbnailableType(
  contentType: string | null | undefined,
): boolean {
  if (!contentType) return false;
  return THUMBNAIL_SOURCE_TYPES.has(
    contentType.split(";", 1)[0].trim().toLowerCase(),
  );
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** How much of a PNG is read looking for its first image data. */
const PNG_SNIFF_LIMIT_BYTES = 1024 * 1024;

const CHUNK_ACTL = 0x6163544c; // "acTL": animation control, APNG only
const CHUNK_IDAT = 0x49444154;
const CHUNK_IEND = 0x49454e44;

/**
 * Whether a PNG is animated (APNG): it has an `acTL` chunk, which must come
 * before the first `IDAT`. Reads only the chunk headers up to there and
 * stops, so a large still PNG costs a few bytes. Anything that is not a PNG
 * is not animated. A PNG whose image data is not reached within the first
 * megabyte is reported as animated, so it is served as stored, not flattened.
 *
 * The stream is consumed (cancelled once the answer is known): pass a
 * branch from `tee()`.
 */
export async function isAnimatedPng(
  stream: ReadableStream<Uint8Array>,
): Promise<boolean> {
  const reader = stream.getReader();
  let buffered = new Uint8Array(0);
  let read = 0;
  let ended = false;

  /** Buffers at least `count` bytes; false if the stream ends short. */
  async function fill(count: number): Promise<boolean> {
    while (buffered.length < count) {
      if (ended || read >= PNG_SNIFF_LIMIT_BYTES) return false;
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        return false;
      }
      read += value.length;
      const next = new Uint8Array(buffered.length + value.length);
      next.set(buffered);
      next.set(value, buffered.length);
      buffered = next;
    }
    return true;
  }

  /** Drops `count` bytes, reading past what is buffered without keeping it. */
  async function skip(count: number): Promise<boolean> {
    let left = count;
    while (left > 0) {
      if (buffered.length === 0 && !(await fill(1))) return false;
      const take = Math.min(left, buffered.length);
      buffered = buffered.subarray(take);
      left -= take;
    }
    return true;
  }

  try {
    if (!(await fill(PNG_SIGNATURE.length))) return false;
    if (PNG_SIGNATURE.some((byte, index) => buffered[index] !== byte)) {
      return false;
    }
    buffered = buffered.subarray(PNG_SIGNATURE.length);

    for (;;) {
      if (!(await fill(8))) return read >= PNG_SNIFF_LIMIT_BYTES;
      const header = new DataView(buffered.buffer, buffered.byteOffset, 8);
      const length = header.getUint32(0);
      const type = header.getUint32(4);
      if (type === CHUNK_ACTL) return true;
      if (type === CHUNK_IDAT || type === CHUNK_IEND) return false;
      // The chunk's data and its 4-byte checksum.
      if (!(await skip(8 + length + 4))) {
        return read >= PNG_SNIFF_LIMIT_BYTES;
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/**
 * The preview width for a requested `w`: the smallest allowed width at
 * least that wide, capped at the largest. Null for a missing or unusable
 * value (the original is served).
 */
export function snapThumbnailWidth(
  requested: string | number | null | undefined,
): ThumbnailWidth | null {
  if (requested === null || requested === undefined || requested === "") {
    return null;
  }
  const width = typeof requested === "number" ? requested : Number(requested);
  if (!Number.isFinite(width) || width <= 0) return null;
  return (
    THUMBNAIL_WIDTHS.find((allowed) => allowed >= width) ??
    THUMBNAIL_WIDTHS[THUMBNAIL_WIDTHS.length - 1]
  );
}

/** How a preview is encoded: WebP, or the source's own type (JPEG or PNG). */
export type ThumbnailFormat = "webp" | "source";

/**
 * WebP for a client that accepts it (it keeps a PNG's transparency), else the
 * source's own type. A different `Accept` is a different cached copy, so
 * this is part of the cache key.
 */
export function thumbnailFormat(
  accept: string | null | undefined,
): ThumbnailFormat {
  return accept && /(^|[\s,;])image\/webp(?=$|[\s,;])/i.test(accept)
    ? "webp"
    : "source";
}

const CACHE_ORIGIN = "https://attachments.cache.invalid";

/**
 * The edge-cache key of an attachment response: the R2 key and the variant
 * (width and format of a preview), never the capability or the session, so
 * every reader shares one copy. Callers check authorization before reading it.
 */
export function attachmentCacheKeyUrl(
  fileKey: string,
  variant?: { width: number; format: ThumbnailFormat },
): string {
  const path = fileKey.split("/").map(encodeURIComponent).join("/");
  const query = variant ? `?w=${variant.width}&f=${variant.format}` : "";
  return `${CACHE_ORIGIN}/${path}${query}`;
}

/** Largest original the Worker will hand to the transformer. */
export const MAX_THUMBNAIL_SOURCE_BYTES = 40 * 1024 * 1024;

/** Largest 200 response kept in the edge cache. */
export const MAX_EDGE_CACHED_BYTES = 25 * 1024 * 1024;

/**
 * An attachment URL of ours with `?w=` set, for an inline preview. Anything
 * else comes back as it was: other hosts, URLs with a query, types that are
 * not scaled.
 */
export function attachmentPreviewUrl(
  url: string,
  contentType: string | null | undefined,
  width: number,
): string {
  if (!isThumbnailableType(contentType)) return url;
  if (!/^\/api\/attachments\/[^?#]+$/.test(url)) return url;
  const snapped = snapThumbnailWidth(width);
  return snapped ? `${url}?${THUMBNAIL_PARAM}=${snapped}` : url;
}

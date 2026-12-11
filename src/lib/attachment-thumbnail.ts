/**
 * Image previews of attachments: `GET /api/attachments/{channel}/{id}/{name}?w=640`
 * answers a scaled copy (Cloudflare Images, `scale-down`: never enlarged)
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
 * Types that are scaled. Not GIF, APNG or WebP: a scaled copy would be a
 * still of an animation. Not SVG: it is never served as an image.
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

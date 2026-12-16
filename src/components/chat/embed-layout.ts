import type { CSSProperties } from "react";
import type { EmbedInfo, EmbedMedia } from "@/lib/types";

export function getLinkEmbedVariant(embed: EmbedInfo) {
  if (embed.unavailable) return "unavailable";
  if (embed.direct) return "direct";
  const provider = embed.provider?.name?.toLowerCase();
  if (provider === "youtube" && embed.video?.url) return "youtube";
  if (
    provider === "tiktok" ||
    provider === "spotify" ||
    provider === "instagram"
  ) {
    return provider;
  }
  if (
    provider === "x" ||
    provider === "twitter" ||
    embed.footer?.text?.toLowerCase() === "x" ||
    /https?:\/\/(?:www\.)?(?:x|twitter|fxtwitter|fixupx)\.com\//i.test(
      embed.url,
    )
  ) {
    return "x";
  }
  if (embed.type === "video" || embed.type === "rich") return embed.type;
  return "link";
}

/** Shared sizing and URL helpers for LinkEmbed (kept out of the component
 * module so it only exports components). */

/**
 * The three embed widths (talk-tree-spec §8, Messages). Every provider card
 * and every inline media box resolves to one of these; nothing else sets a
 * width.
 *
 *   compact  400  text links, link thumbnails, Spotify, unavailable posts,
 *                 direct-media fallbacks, portrait social (TikTok,
 *                 Instagram, YouTube Shorts)
 *   standard 520  links with a large image, rich and generic video cards,
 *                 X posts, multi-image grids
 *   media    640  YouTube landscape, direct images/GIFs/videos, single
 *                 image and video attachments (as a maximum: media never
 *                 upscales)
 */
export const EMBED_WIDTH = {
  compact: 400,
  standard: 520,
  media: 640,
} as const;

export type EmbedWidth = keyof typeof EMBED_WIDTH;

/**
 * Portrait media inside a compact card stops growing at this height and
 * pillarboxes, so a 9:16 post does not push the message list a full screen.
 */
export const EMBED_PORTRAIT_MAX_HEIGHT = 560;

/**
 * `open.spotify.com/intl-de/album/x?si=1` -> `open.spotify.com/embed/album/x`.
 * The locale segment used to end up inside the embed path and 404.
 */
export function getSpotifyEmbedUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.replace(/^\/intl-[a-z-]+(?=\/)/i, "");
    return `${parsed.origin}/embed${path}`;
  } catch {
    return rawUrl
      .replace("open.spotify.com/", "open.spotify.com/embed/")
      .replace(/\?.*$/, "");
  }
}

/** Collections get Spotify's taller player with the track list peek. */
export function getSpotifyPlayerHeight(rawUrl: string): number {
  return /\/(album|playlist|artist|show)\//.test(rawUrl) ? 152 : 80;
}

/** Width + aspect ratio for a single X image capped at 520x420. */
export function getXSingleImageBoxStyle(
  width?: number,
  height?: number,
): CSSProperties {
  if (!width || !height || width <= 0 || height <= 0) {
    return { aspectRatio: "16 / 9", width: "100%" };
  }
  const aspectRatio = width / height;
  const boxWidth = Math.round(
    Math.min(width, EMBED_WIDTH.standard, 420 * aspectRatio),
  );
  return {
    aspectRatio: `${width} / ${height}`,
    width: `min(100%, ${boxWidth}px)`,
  };
}

export function getXPostMedia(embed: EmbedInfo): EmbedMedia[] {
  if (embed.media?.length) return embed.media;
  const { video, thumbnail } = embed;
  if (video?.url && video.kind !== "player") {
    return [
      {
        type: "video",
        url: video.url,
        width: video.width,
        height: video.height,
        thumbnailUrl: thumbnail?.url,
        contentType: video.contentType,
        durationSeconds: video.durationSeconds,
      },
    ];
  }
  if (thumbnail?.url) {
    return [
      {
        type: "image",
        url: thumbnail.url,
        width: thumbnail.width,
        height: thumbnail.height,
      },
    ];
  }
  return [];
}

export function getXMediaGridHeightClass(compact: boolean): string {
  return compact ? "h-[140px] md:h-[180px]" : "h-[220px] md:h-[300px]";
}

export const X_COMPACT_SINGLE_MEDIA = "h-[180px] max-w-[240px]";
export const X_QUOTE_FRAME = "overflow-hidden rounded-md border border-line";
export const X_QUOTE_BODY = "flex flex-col gap-2 p-3";

/** Inline media (direct links, single attachments) fits this box. */
export const DIRECT_MEDIA_MAX_WIDTH = EMBED_WIDTH.media;
export const DIRECT_MEDIA_MAX_HEIGHT = 400;

/** Box for a direct image/video: fits 640x400, never upscales. */
export function getDirectMediaBox(
  width?: number,
  height?: number,
): { width: number; aspectRatio: number } | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const aspectRatio = width / height;
  const boxWidth = Math.min(
    width,
    DIRECT_MEDIA_MAX_WIDTH,
    DIRECT_MEDIA_MAX_HEIGHT * aspectRatio,
  );
  return { width: Math.round(boxWidth), aspectRatio };
}

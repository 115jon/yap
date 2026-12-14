import { lazy, Suspense, type ComponentProps, type CSSProperties } from "react";
import type { EmbedInfo } from "@/lib/types";
import { EmbedFrame } from "./EmbedFrame";
import {
  DIRECT_MEDIA_MAX_WIDTH,
  EMBED_PORTRAIT_MAX_HEIGHT,
  getDirectMediaBox,
  getLinkEmbedVariant,
  getSpotifyPlayerHeight,
  getXSingleImageBoxStyle,
  type EmbedWidth,
} from "./embed-layout";

const LinkEmbed = lazy(() =>
  import("./LinkEmbed").then((module) => ({ default: module.LinkEmbed })),
);

function getPlaceholderLayout(embed: EmbedInfo) {
  const variant = getLinkEmbedVariant(embed);
  const thumbnail = embed.thumbnail;
  const thumbnailRatio =
    thumbnail?.width && thumbnail.height
      ? `${thumbnail.width} / ${thumbnail.height}`
      : undefined;
  let width: EmbedWidth = thumbnail?.url ? "standard" : "compact";
  let media: CSSProperties | undefined;
  let sideThumbnail = false;
  let bareHeight: number | undefined;
  let direct: CSSProperties | undefined;

  switch (variant) {
    case "unavailable":
      width = "compact";
      media = { minHeight: 64 };
      break;
    case "direct": {
      const item =
        (embed.video?.kind === "direct" && embed.video.url && embed.video) ||
        embed.media?.find((entry) => entry.type === "image");
      const box = item && getDirectMediaBox(item.width, item.height);
      direct = box
        ? { width: `min(100%, ${box.width}px)`, aspectRatio: box.aspectRatio }
        : item
          ? { width: `min(100%, ${DIRECT_MEDIA_MAX_WIDTH}px)`, aspectRatio: 2 }
          : { width: "min(100%, 400px)", height: 64 };
      break;
    }
    case "youtube": {
      const w = embed.video?.width ?? 1280;
      const h = embed.video?.height ?? 720;
      width = h > w ? "compact" : "media";
      media = {
        aspectRatio: `${w} / ${h}`,
        maxHeight: h > w ? EMBED_PORTRAIT_MAX_HEIGHT : undefined,
      };
      break;
    }
    case "spotify":
      width = "compact";
      bareHeight = Math.max(104, getSpotifyPlayerHeight(embed.url));
      break;
    case "tiktok":
    case "instagram": {
      width = "compact";
      const first = embed.media?.[0] ?? embed.video;
      if (
        !embed.restricted &&
        (first || thumbnail?.url || variant === "tiktok")
      ) {
        media = {
          aspectRatio:
            first?.width && first.height
              ? `${first.width} / ${first.height}`
              : (thumbnailRatio ?? (variant === "tiktok" ? "9 / 16" : "1")),
          maxHeight: EMBED_PORTRAIT_MAX_HEIGHT,
        };
      }
      break;
    }
    case "x": {
      width = "standard";
      const first = embed.media?.[0] ?? thumbnail;
      if (first || embed.video) {
        media =
          (embed.media?.length ?? 0) <= 1 && first?.width && first.height
            ? getXSingleImageBoxStyle(first.width, first.height)
            : { aspectRatio: "16 / 9" };
      }
      break;
    }
    case "video":
    case "rich":
      width = "standard";
      if (thumbnail?.url) {
        media = {
          aspectRatio: thumbnailRatio,
          minHeight: thumbnailRatio
            ? undefined
            : variant === "video"
              ? 180
              : 160,
          maxHeight: variant === "video" ? 400 : 300,
        };
      }
      break;
    default:
      if (thumbnail?.url && embed.imageLayout === "thumbnail") {
        width = "compact";
        sideThumbnail = true;
      } else if (thumbnail?.url) {
        media = { aspectRatio: thumbnailRatio ?? "1.91 / 1", maxHeight: 300 };
      }
  }

  return { variant, width, media, sideThumbnail, bareHeight, direct };
}

function EmbedPlaceholder({ embed }: { embed: EmbedInfo }) {
  const { variant, width, media, sideThumbnail, bareHeight, direct } =
    getPlaceholderLayout(embed);
  const social =
    variant === "tiktok" || variant === "instagram" || variant === "x";
  const header =
    embed.provider || embed.timestamp || social || variant === "youtube";

  return (
    <div aria-hidden="true" className="relative mt-2 inline-block max-w-full">
      {direct ? (
        <div
          className="rounded-xl border border-line bg-tint-1"
          style={direct}
        />
      ) : (
        <EmbedFrame width={width} bare={bareHeight !== undefined}>
          {bareHeight !== undefined ? (
            <div className="bg-tint-1" style={{ height: bareHeight }} />
          ) : (
            <div
              className={
                sideThumbnail
                  ? "flex items-start gap-3 p-3"
                  : "flex flex-col gap-2 p-3"
              }
            >
              <div
                className={
                  sideThumbnail
                    ? "flex min-w-0 flex-1 flex-col gap-2"
                    : "contents"
                }
              >
                {header && <div className="h-5 w-20 rounded-md bg-tint-1" />}
                {social && embed.author && (
                  <div className="h-8 w-28 rounded-md bg-tint-1" />
                )}
                {embed.rawTitle && (
                  <span className="invisible text-ui-row font-semibold text-balance break-words">
                    {embed.rawTitle}
                  </span>
                )}
                {embed.rawDescription && (
                  <div className="invisible line-clamp-3 text-ui-sm leading-5 text-pretty whitespace-pre-wrap break-words">
                    {embed.rawDescription}
                  </div>
                )}
                {media && (
                  <div className="w-full rounded-md bg-tint-1" style={media} />
                )}
                {!sideThumbnail && embed.footer && (
                  <div className={embed.footer.iconURL ? "h-4" : "text-ui-xs"}>
                    <span className="invisible">{embed.footer.text}</span>
                  </div>
                )}
              </div>
              {sideThumbnail && (
                <div className="size-20 shrink-0 rounded-md bg-tint-1" />
              )}
            </div>
          )}
        </EmbedFrame>
      )}
    </div>
  );
}

export function LazyLinkEmbed(props: ComponentProps<typeof LinkEmbed>) {
  return (
    <Suspense fallback={<EmbedPlaceholder embed={props.embed} />}>
      <LinkEmbed {...props} />
    </Suspense>
  );
}

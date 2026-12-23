import {
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type Ref,
} from "react";
import { lazy } from "@/lib/recoverable-lazy";
import type { EmbedInfo, EmbedMedia } from "@/lib/types";
import { EmbedFrame } from "./EmbedFrame";
import {
  DIRECT_MEDIA_MAX_WIDTH,
  EMBED_PORTRAIT_MAX_HEIGHT,
  EMBED_WIDTH,
  getDirectMediaBox,
  getLinkEmbedVariant,
  getSpotifyPlayerHeight,
  getXMediaGridHeightClass,
  getXPostMedia,
  getXSingleImageBoxStyle,
  X_COMPACT_SINGLE_MEDIA,
  X_QUOTE_BODY,
  X_QUOTE_FRAME,
} from "./embed-layout";
import { isLinkEmbedLoaded, markLinkEmbedLoaded } from "./link-embed-loaded";
import {
  MESSAGE_SCROLLER_ATTRIBUTE,
  VIRTUALIZER_BUFFER_PX,
} from "./message-list-buffer";

function mediaRatio(item?: { width?: number | null; height?: number | null }) {
  if (item?.width && item.height) return item.width / item.height;
}

const LinkEmbed = lazy(() =>
  import("./LinkEmbed").then((module) => ({ default: module.LinkEmbed })),
);

/** Commits only once the chunk has resolved, so it can note that it did. */
function LoadedLinkEmbed(props: ComponentProps<typeof LinkEmbed>) {
  useEffect(() => {
    markLinkEmbedLoaded();
  }, []);
  return <LinkEmbed {...props} />;
}

function getPlaceholderLayout(
  embed: EmbedInfo,
  variant: ReturnType<typeof getLinkEmbedVariant>,
) {
  const thumbnail = embed.thumbnail;
  const portrait = variant === "tiktok" || variant === "instagram";
  const player = variant === "youtube";
  const video = variant === "video";
  const wide = video || variant === "rich";
  const sideThumbnail =
    !!thumbnail?.url &&
    !player &&
    !portrait &&
    !wide &&
    embed.imageLayout === "thumbnail";
  const bareHeight =
    variant === "spotify"
      ? Math.max(104, getSpotifyPlayerHeight(embed.url))
      : undefined;

  const artwork = player
    ? embed.video
    : ((portrait ? (embed.media?.[0] ?? embed.video) : null) ?? thumbnail);
  const ratio = mediaRatio(artwork) ?? mediaRatio(thumbnail);
  const width =
    player && (ratio ?? 16 / 9) >= 1
      ? EMBED_WIDTH.media
      : player ||
          portrait ||
          bareHeight ||
          embed.unavailable ||
          sideThumbnail ||
          (!wide && !thumbnail?.url)
        ? EMBED_WIDTH.compact
        : EMBED_WIDTH.standard;

  let direct: CSSProperties | undefined;
  if (embed.direct && !embed.unavailable) {
    const item =
      embed.video?.kind === "direct"
        ? embed.video
        : embed.media?.find((item) => item.type === "image");
    const box = getDirectMediaBox(item?.width, item?.height);
    direct = item
      ? {
          width: box?.width ?? DIRECT_MEDIA_MAX_WIDTH,
          aspectRatio: box?.aspectRatio ?? 2,
        }
      : { width: EMBED_WIDTH.compact, height: 64 };
  }

  let media: CSSProperties | undefined;
  if (embed.unavailable) {
    media = { minHeight: 64 };
  } else if (
    !embed.restricted &&
    !sideThumbnail &&
    (player || artwork || variant === "tiktok")
  ) {
    media = {
      aspectRatio:
        ratio ??
        (variant === "tiktok"
          ? 9 / 16
          : portrait
            ? 1
            : player
              ? 16 / 9
              : wide
                ? undefined
                : 1.91),
      minHeight:
        !ratio && wide && !portrait && !player
          ? video
            ? 180
            : 160
          : undefined,
      maxHeight:
        portrait || player ? EMBED_PORTRAIT_MAX_HEIGHT : video ? 400 : 300,
    };
  }

  return {
    width,
    media,
    sideThumbnail,
    bareHeight,
    direct,
    social: portrait,
  };
}

function XMediaPlaceholder({
  media,
  compact = false,
}: {
  media: EmbedMedia[];
  compact?: boolean;
}) {
  const item = media[0];
  if (!item) return null;
  if (media.length > 1) {
    return (
      <div
        className={`rounded-md bg-tint-1 ${getXMediaGridHeightClass(compact)}`}
      />
    );
  }
  return (
    <div
      className={`mx-auto rounded-md bg-tint-1 ${compact ? `w-full ${X_COMPACT_SINGLE_MEDIA}` : ""}`}
      style={
        compact ? undefined : getXSingleImageBoxStyle(item.width, item.height)
      }
    />
  );
}

function XPostPlaceholder({ embed }: { embed: EmbedInfo }) {
  const media = getXPostMedia(embed);
  const quote = embed.referencedTweet;
  const { replies, retweets, likes, impressions } = embed.metrics ?? {};
  const hasMetrics = [replies, retweets, likes, impressions].some(
    (value) => value !== undefined,
  );
  const textClass =
    "invisible text-ui-sm leading-5 text-pretty whitespace-pre-wrap break-words";
  return (
    <EmbedFrame>
      <div className="flex flex-col gap-2 p-3">
        <div className="h-5 w-20 rounded-md bg-tint-1" />
        {embed.author && (
          <div className={embed.author.iconURL ? "h-8" : "h-5"} />
        )}
        {embed.rawDescription && (
          <div className={`line-clamp-5 ${textClass}`}>
            {embed.rawDescription}
          </div>
        )}
        <XMediaPlaceholder media={media} />
        {media.length > 0 && embed.externalCard?.url && <div className="h-4" />}
        {quote && (
          <div className={X_QUOTE_FRAME}>
            <div className={X_QUOTE_BODY}>
              {quote.author && (
                <div className="h-5 w-24 rounded-md bg-tint-1" />
              )}
              {quote.rawDescription && (
                <div className={`line-clamp-4 ${textClass}`}>
                  {quote.rawDescription}
                </div>
              )}
              <XMediaPlaceholder
                media={quote.media ?? []}
                compact={media.length > 0}
              />
            </div>
          </div>
        )}
        {hasMetrics && <div className="h-[25px] border-t border-line" />}
      </div>
    </EmbedFrame>
  );
}

function EmbedPlaceholder({
  embed,
  placeholderRef,
}: {
  embed: EmbedInfo;
  placeholderRef: Ref<HTMLDivElement>;
}) {
  const variant = getLinkEmbedVariant(embed);
  if (variant === "x") {
    return (
      <div
        ref={placeholderRef}
        aria-hidden="true"
        className="mt-2 inline-block max-w-full"
      >
        <XPostPlaceholder embed={embed} />
      </div>
    );
  }
  const { width, media, sideThumbnail, bareHeight, direct, social } =
    getPlaceholderLayout(embed, variant);
  const header = embed.provider || embed.timestamp || social;

  const surface = direct
    ? "rounded-xl border border-line bg-tint-1"
    : bareHeight
      ? "rounded-lg bg-tint-1"
      : "rounded-lg border border-line bg-ply-2";

  return (
    <div
      ref={placeholderRef}
      aria-hidden="true"
      className={`mt-2 inline-block max-w-full overflow-hidden ${surface}`}
      style={direct ?? { width, height: bareHeight }}
    >
      {!direct && !bareHeight && (
        <div className="flex items-start gap-3 p-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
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
            {(variant === "rich" || variant === "link") && embed.author && (
              <div className="invisible text-ui-sm font-semibold break-words">
                {embed.author.name}
              </div>
            )}
            {media && (
              <div
                className="w-full max-w-full rounded-md bg-tint-1"
                style={media}
              />
            )}
            {!sideThumbnail && embed.footer && <div className="h-4" />}
          </div>
          {sideThumbnail && (
            <div className="size-20 shrink-0 rounded-md bg-tint-1" />
          )}
        </div>
      )}
    </div>
  );
}

export function LazyLinkEmbed(props: ComponentProps<typeof LinkEmbed>) {
  const placeholderRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(isLinkEmbedLoaded);
  useEffect(() => {
    const target = placeholderRef.current;
    if (visible || !target) return;
    if (typeof IntersectionObserver === "undefined") {
      queueMicrotask(() => setVisible(true));
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        setVisible(true);
      },
      {
        // A scroll container clips its rows, so the margin only reaches the
        // buffer when the list itself is the root.
        root: target.closest(`[${MESSAGE_SCROLLER_ATTRIBUTE}]`),
        rootMargin: `${VIRTUALIZER_BUFFER_PX}px 0px`,
      },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [visible]);

  const placeholder = (
    <EmbedPlaceholder embed={props.embed} placeholderRef={placeholderRef} />
  );
  if (!visible) return placeholder;
  return (
    <Suspense fallback={placeholder}>
      <LoadedLinkEmbed {...props} />
    </Suspense>
  );
}

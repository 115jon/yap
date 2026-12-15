import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type Ref,
} from "react";
import type { EmbedInfo } from "@/lib/types";
import {
  DIRECT_MEDIA_MAX_WIDTH,
  EMBED_PORTRAIT_MAX_HEIGHT,
  EMBED_WIDTH,
  getDirectMediaBox,
  getSpotifyPlayerHeight,
} from "./embed-layout";

function mediaRatio(item?: { width?: number | null; height?: number | null }) {
  if (item?.width && item.height) return item.width / item.height;
}

const LinkEmbed = lazy(() =>
  import("./LinkEmbed").then((module) => ({ default: module.LinkEmbed })),
);

function getPlaceholderLayout(embed: EmbedInfo) {
  const provider = embed.provider?.name?.toLowerCase();
  const thumbnail = embed.thumbnail;
  const portrait = provider === "tiktok" || provider === "instagram";
  const x =
    provider === "x" ||
    provider === "twitter" ||
    embed.footer?.text?.toLowerCase() === "x";
  const player = provider === "youtube" && !!embed.video?.url;
  const video = embed.type === "video";
  const wide = video || embed.type === "rich";
  const sideThumbnail =
    !!thumbnail?.url &&
    !player &&
    !portrait &&
    !x &&
    !wide &&
    embed.imageLayout === "thumbnail";
  const bareHeight =
    provider === "spotify" && !embed.unavailable && !embed.direct
      ? Math.max(104, getSpotifyPlayerHeight(embed.url))
      : undefined;

  const artwork = player
    ? embed.video
    : ((portrait || x ? (embed.media?.[0] ?? embed.video) : null) ?? thumbnail);
  const ratio = mediaRatio(artwork) ?? mediaRatio(thumbnail);
  const width =
    player && (ratio ?? 16 / 9) >= 1
      ? EMBED_WIDTH.media
      : player ||
          portrait ||
          bareHeight ||
          embed.unavailable ||
          sideThumbnail ||
          (!wide && !x && !thumbnail?.url)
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
    (player || artwork || provider === "tiktok")
  ) {
    media = {
      aspectRatio:
        ratio ??
        (provider === "tiktok"
          ? 9 / 16
          : portrait
            ? 1
            : player || x
              ? 16 / 9
              : wide
                ? undefined
                : 1.91),
      minHeight:
        !ratio && wide && !x && !portrait && !player
          ? video
            ? 180
            : 160
          : undefined,
      maxHeight:
        portrait || player
          ? EMBED_PORTRAIT_MAX_HEIGHT
          : x
            ? 420
            : video
              ? 400
              : 300,
    };
    if (x && artwork?.width && (embed.media?.length ?? 0) <= 1) {
      media.width = artwork.width;
    }
  }

  return {
    width,
    media,
    sideThumbnail,
    bareHeight,
    direct,
    social: portrait || x,
  };
}

function EmbedPlaceholder({
  embed,
  placeholderRef,
}: {
  embed: EmbedInfo;
  placeholderRef: Ref<HTMLDivElement>;
}) {
  const { width, media, sideThumbnail, bareHeight, direct, social } =
    getPlaceholderLayout(embed);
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
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const target = placeholderRef.current;
    if (!target) return;
    if (typeof IntersectionObserver === "undefined") {
      queueMicrotask(() => setVisible(true));
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      setVisible(true);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const placeholder = (
    <EmbedPlaceholder embed={props.embed} placeholderRef={placeholderRef} />
  );
  if (!visible) return placeholder;
  return (
    <Suspense fallback={placeholder}>
      <LinkEmbed {...props} />
    </Suspense>
  );
}

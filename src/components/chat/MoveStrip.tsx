import { cn } from "@/lib/utils";
import type { ThemeFamily } from "@/lib/theme-preferences";
import { useLayoutEffect } from "react";
import { HOME_MOVES } from "./home-moves";

/**
 * Yappy's pictures for his moves, laid over his still. A picture is 40 cells
 * and the still 24, so the strip reaches 8 cells past the still on each side.
 */
export function MoveStrip({
  src,
  family,
  picture,
  moving,
  onLoaded,
  className,
}: {
  src: string;
  family: ThemeFamily;
  picture: number;
  moving: boolean;
  /** The strip that is there to move with, null once its element goes. */
  onLoaded: (src: string | null) => void;
  className?: string;
}) {
  const { size } = HOME_MOVES[family];
  // Before the next element can load.
  useLayoutEffect(() => () => onLoaded(null), [src, onLoaded]);
  return (
    <span
      aria-hidden
      data-slot="home-moves"
      className={cn(
        "pointer-events-none absolute overflow-hidden forced-colors:hidden",
        !moving && "invisible",
        className,
      )}
    >
      <img
        key={src}
        src={src}
        alt=""
        decoding="sync"
        draggable={false}
        onLoad={() => onLoaded(src)}
        className="h-full max-w-none [image-rendering:pixelated]"
        style={{
          width: `${size * 100}%`,
          translate: `${(-100 * Math.max(0, picture - 1)) / size}%`,
        }}
      />
    </span>
  );
}

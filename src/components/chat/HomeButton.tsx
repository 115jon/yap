import { useThemeFamily, useThemeLook } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createHomePlayer, HOME_MOVES } from "./home-moves";
import { HomeIcon } from "./HomeIcon";

/**
 * Home in the server rail. A press opens Home, then Yappy answers it with a
 * move (DESIGN.md, "Yappy on the home button"). His pictures load the first
 * time somebody reaches for the button, and until then nothing is added.
 */
export function HomeButton({
  active,
  onOpen,
  className,
  children,
}: {
  active: boolean;
  onOpen: () => void;
  className?: string;
  /** The count badge. */
  children?: ReactNode;
}) {
  const family = useThemeFamily();
  const { scheme } = useThemeLook();
  const { size } = HOME_MOVES[family];
  const src = `/icons/home-moves-${family}-${scheme}.png`;

  const [reached, setReached] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [picture, setPicture] = useState(0);
  const [player] = useState(() => createHomePlayer(setPicture));
  const keyRepeats = useRef(false);
  const ready = loaded === src;
  const moving = ready && picture > 0;

  // Leaving Home, another theme and unmounting all end in the still.
  useEffect(() => {
    if (!active) player.stop();
  }, [player, active]);
  useEffect(() => player.stop, [player, family]);

  const reach = () => setReached(true);

  return (
    <button
      type="button"
      className={className}
      onPointerEnter={reach}
      onPointerDown={() => {
        reach();
        keyRepeats.current = false;
      }}
      onFocus={reach}
      onKeyDown={(event) => {
        keyRepeats.current = event.repeat;
      }}
      onKeyUp={() => {
        keyRepeats.current = false;
      }}
      onClick={() => {
        onOpen();
        // A held Enter key is one press.
        if (!keyRepeats.current) player.press(family, ready);
      }}
      aria-label="Direct messages"
      aria-current={active ? "page" : undefined}
    >
      <HomeIcon
        className={cn("size-6", moving && "not-forced-colors:invisible")}
      />
      {reached && (
        <span
          aria-hidden
          data-slot="home-moves"
          className={cn(
            "pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] forced-colors:hidden",
            !moving && "invisible",
          )}
        >
          <img
            key={src}
            src={src}
            alt=""
            decoding="sync"
            draggable={false}
            onLoad={() => setLoaded(src)}
            className="h-full max-w-none [image-rendering:pixelated]"
            style={{
              width: `${size * 100}%`,
              translate: `${(-100 * Math.max(0, picture - 1)) / size}%`,
            }}
          />
        </span>
      )}
      {children}
    </button>
  );
}

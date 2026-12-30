import { useThemeFamily, useThemeLook } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createHomePlayer, moveStripSrc } from "./home-moves";
import { HomeIcon } from "./HomeIcon";
import { MoveStrip } from "./MoveStrip";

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
  const src = moveStripSrc(family, scheme);

  const [reached, setReached] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [picture, setPicture] = useState(0);
  const [player] = useState(() => createHomePlayer(setPicture));
  const keyRepeats = useRef(false);
  const cameIn = useRef(false);
  const ready = loaded === src;
  const moving = ready && picture > 0;

  // Leaving Home, another theme and unmounting all end in the still.
  useEffect(() => {
    if (!active) player.stop();
  }, [player, active]);
  useEffect(() => player.stop, [player, family]);
  useEffect(() => player.wears(src), [player, src]);

  const reach = () => setReached(true);

  return (
    <button
      type="button"
      className={className}
      onPointerEnter={() => {
        reach();
        cameIn.current = true;
      }}
      // Not on enter: that also fires when the page moves under a resting
      // mouse. One chance per visit.
      onPointerMove={(event) => {
        if (cameIn.current && event.pointerType === "mouse")
          player.hover(family, ready);
        cameIn.current = false;
      }}
      onPointerLeave={player.leave}
      onPointerDown={() => {
        reach();
        keyRepeats.current = false;
        cameIn.current = false;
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
        <MoveStrip
          src={src}
          family={family}
          picture={picture}
          moving={moving}
          onLoad={() => setLoaded(src)}
          className="inset-0 rounded-[inherit]"
        />
      )}
      {children}
    </button>
  );
}

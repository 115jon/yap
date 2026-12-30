import { Icon } from "@/components/ui/icon";
import { LOOK_GAP_MS, useShownLook } from "@/components/theme-provider";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ThemePicture } from "@/components/ui/theme-slots";
import {
  THEME_FAMILIES,
  THEMES,
  type ThemeFamily,
} from "@/lib/theme-preferences";
import { cn } from "@/lib/utils";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createHomePlayer, moveStripSrc } from "../home-moves";
import { usePrefersReducedMotion } from "../collectibles/hooks";
import { MoveStrip } from "../MoveStrip";
import { useAppearanceTheme } from "../useAppearanceTheme";
import { rovingKeyDown } from "./primitives";

const SCHEMES = ["light", "dark"] as const;
type Scheme = (typeof SCHEMES)[number];

const MODES = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
] as const;

function markSrc(family: ThemeFamily, scheme: Scheme) {
  const name = family === "default" ? scheme : `${family}-${scheme}`;
  return `/icons/home-${name}.svg`;
}

/**
 * The theme in use with its Light / Dark / System choice, and a card per
 * theme. Settings and the preview sheet share it. Picking a theme keeps the
 * mode, and the other way round. The picked card's Yappy answers with a yap;
 * one player serves all cards, so two of them never move at once.
 *
 * A press counts at once: what is checked, focused and saved. All that is
 * drawn (ring, check, names, status line, the lit mode) changes together with
 * the page, up to LOOK_GAP_MS later.
 */
export function ThemePicker() {
  const { look, scheme, setAppearanceTheme } = useAppearanceTheme();
  const { family, mode } = look;
  const shown = useShownLook();
  const lineId = useId();
  const still = usePrefersReducedMotion();
  const [picture, setPicture] = useState(0);
  const [yapping, setYapping] = useState<ThemeFamily | null>(null);
  const [player] = useState(() => createHomePlayer(setPicture, true));
  // Arrow keys pick by clicking the next card, which is silent. Any other
  // click, also a screen reader's, gets its yap.
  const silent = useRef(false);
  const lastArrow = useRef(-Infinity);

  // Light or dark, reduced motion and closing the picker end in the still.
  useEffect(() => player.stop, [player, scheme, still]);
  useEffect(() => player.wears(scheme), [player, scheme]);

  // Arrow keys move the focus without scrolling: that comes with the page.
  const owesScroll = useRef(false);
  const scroll = () =>
    document.activeElement?.scrollIntoView({ block: "nearest" });
  useLayoutEffect(() => {
    if (owesScroll.current) scroll();
    owesScroll.current = false;
  }, [shown.family]);

  return (
    <div
      className="flex flex-col gap-4"
      onKeyDownCapture={(event) => {
        if (!event.key.startsWith("Arrow")) return;
        const now = performance.now();
        // A held arrow goes no faster than the page can follow.
        if (event.repeat && now - lastArrow.current < LOOK_GAP_MS) {
          event.preventDefault();
          event.stopPropagation();
        } else lastArrow.current = now;
      }}
    >
      <div className="flex flex-col gap-3 @min-[480px]:flex-row @min-[480px]:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <ThemePicture
            src={markSrc(shown.family, scheme)}
            standIn={markSrc("default", scheme)}
            className="size-12 shrink-0"
          />
          <div className="min-w-0">
            <p className="text-control text-ink-1">
              {THEMES[shown.family].name}
            </p>
            <p id={lineId} className="text-ui-sm text-ink-2">
              {shown.mode === "system"
                ? `Follows this device. It’s ${scheme} now.`
                : `Always ${shown.mode}.`}
            </p>
          </div>
        </div>
        <SegmentedControl
          label="Light or dark"
          aria-describedby={lineId}
          items={MODES}
          value={mode}
          shownValue={shown.mode}
          onValueChange={(next) =>
            void setAppearanceTheme({ family, mode: next })
          }
          // Hover and press dim it like a card: more would flash.
          className="w-full @min-[480px]:w-[276px] [&>button:active]:after:opacity-[0.045]! pointer-fine:[&>button:hover]:after:opacity-[0.045]!"
        />
      </div>
      <div
        role="radiogroup"
        aria-label="Theme"
        onKeyDown={(event) => {
          // A held Enter is one press.
          if (event.repeat && event.key === "Enter") event.preventDefault();
          silent.current = true;
          rovingKeyDown(event, {
            grid: true,
            select: true,
            preventScroll: true,
          });
          silent.current = false;
        }}
        className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-x-2 gap-y-4 border-t border-line pt-4 @min-[480px]:grid-cols-[repeat(auto-fill,minmax(120px,1fr))] @min-[480px]:gap-x-3"
      >
        {THEME_FAMILIES.map((id) => (
          <ThemeCard
            key={id}
            family={id}
            scheme={scheme}
            on={id === family}
            shown={id === shown.family}
            picture={id === yapping ? picture : 0}
            moves={!still}
            onPick={(ready) => {
              void setAppearanceTheme({ family: id, mode });
              owesScroll.current = silent.current && id !== shown.family;
              if (silent.current && id === shown.family) scroll();
              if (silent.current) return;
              // A yap on its way stays with its card.
              if (picture === 0) setYapping(id);
              player.press(id, ready);
            }}
          />
        ))}
      </div>
    </div>
  );
}

function ThemeCard({
  family,
  scheme,
  on,
  shown,
  picture,
  moves,
  onPick,
}: {
  family: ThemeFamily;
  scheme: Scheme;
  on: boolean;
  /** Drawn as the chosen one. */
  shown: boolean;
  /** The picture of his move, 0 for the still. */
  picture: number;
  /** Loads the pictures. */
  moves: boolean;
  onPick: (ready: boolean) => void;
}) {
  const { name, description } = THEMES[family];
  const src = moveStripSrc(family, scheme);
  const [loaded, setLoaded] = useState<string | null>(null);
  const ready = moves && loaded === src;
  const moving = ready && picture > 0;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      aria-label={`${name}, ${description} theme`}
      data-roving
      data-shown={shown}
      tabIndex={on ? 0 : -1}
      onClick={() => onPick(ready)}
      className="group flex min-w-0 scroll-m-1 flex-col gap-1.5 rounded-[2px] text-left"
    >
      <span
        className={cn(
          "relative block h-[100px] w-full rounded-[2px] ring-1 ring-line-strong",
          // An outline: its gap shows whatever surface the picker is on.
          shown &&
            "outline-2 outline-offset-2 outline-ink-1 group-focus-visible:outline-accent-ink [:has(>[aria-checked=true][data-shown=false]:focus-visible)>[data-shown=true]>&]:outline-accent-ink",
        )}
      >
        {/* The class and attribute <html> has for this theme, so everything
            inside takes that theme's tokens whatever the page wears. */}
        <span
          aria-hidden
          data-slot="theme-card"
          data-theme-family={family === "default" ? undefined : family}
          className={cn(
            scheme,
            "absolute inset-0 flex items-center justify-center overflow-hidden rounded-[2px] bg-[var(--ply-2)] pl-3 pb-1",
            // Pressed: dimmed like Home, not shrunk. Moving edges flicker.
            "after:absolute after:inset-0 after:bg-[var(--ink-1)] after:opacity-0 after:transition-opacity after:duration-(--dur-1) after:ease-out group-active:after:opacity-[0.045]",
          )}
        >
          <span className="absolute inset-y-0 left-0 flex w-3 justify-center pt-2 bg-[var(--ply-0)]">
            <span className="size-1.5 bg-[var(--primary-fill)]" />
          </span>
          <span className="relative size-[72px]">
            {/* Both, so that no change of mode waits for a file. */}
            {SCHEMES.map((each) => (
              <ThemePicture
                key={each}
                src={markSrc(family, each)}
                standIn={markSrc("default", each)}
                className={cn(
                  "size-full",
                  each !== scheme && "hidden",
                  moving && "not-forced-colors:invisible",
                )}
              />
            ))}
            {moves && (
              <MoveStrip
                src={src}
                family={family}
                picture={picture}
                moving={moving}
                onLoaded={setLoaded}
                className="-inset-6"
              />
            )}
          </span>
          <span className="absolute inset-x-0 bottom-0 flex h-1">
            <span className="w-[70%] bg-[var(--brand)]" />
            <span className="flex-1 bg-[var(--brand-2)]" />
          </span>
        </span>
        {shown ? (
          <span className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-[2px] bg-primary-fill text-on-primary">
            <Icon name="check" size="xs" />
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "px-0.5 text-ui-sm",
          shown ? "font-semibold text-ink-1" : "text-ink-2",
        )}
      >
        {name}
      </span>
    </button>
  );
}

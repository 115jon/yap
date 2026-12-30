import { Icon } from "@/components/ui/icon";
import { useThemeFamily } from "@/components/theme-provider";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  THEME_FAMILIES,
  THEMES,
  type ThemeFamily,
} from "@/lib/theme-preferences";
import { cn } from "@/lib/utils";
import { useEffect, useId, useRef, useState } from "react";
import { createHomePlayer, moveStripSrc } from "../home-moves";
import { usePrefersReducedMotion } from "../collectibles/hooks";
import { MoveStrip } from "../MoveStrip";
import { useAppearanceTheme } from "../useAppearanceTheme";
import { rovingKeyDown } from "./primitives";

type Scheme = "light" | "dark";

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
 */
export function ThemePicker() {
  const { look, scheme, deviceScheme, setAppearanceTheme } =
    useAppearanceTheme();
  const { family, mode } = look;
  const shownFamily = useThemeFamily();
  const lineId = useId();
  const still = usePrefersReducedMotion();
  const [picture, setPicture] = useState(0);
  const [yapping, setYapping] = useState<ThemeFamily | null>(null);
  const [player] = useState(() => createHomePlayer(setPicture, true));
  // Arrow keys pick by clicking the next card, which is silent. Any other
  // click, also a screen reader's, gets its yap.
  const silent = useRef(false);

  // Light or dark, reduced motion and closing the picker end in the still.
  useEffect(() => player.stop, [player, scheme, still]);
  useEffect(() => player.wears(scheme), [player, scheme]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 @min-[480px]:flex-row @min-[480px]:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <img
            alt=""
            src={markSrc(shownFamily, scheme)}
            className="size-12 shrink-0"
          />
          <div className="min-w-0">
            <p className="text-control text-ink-1">{THEMES[family].name}</p>
            <p id={lineId} className="text-ui-sm text-ink-2">
              {mode === "system"
                ? `Follows this device. It’s ${deviceScheme} now.`
                : `Always ${mode}.`}
            </p>
          </div>
        </div>
        <SegmentedControl
          label="Light or dark"
          aria-describedby={lineId}
          items={MODES}
          value={mode}
          onValueChange={(next) =>
            void setAppearanceTheme({ family, mode: next })
          }
          // No wider: its fill follows every press at once, and may flash.
          className="w-full max-w-[276px]"
        />
      </div>
      <div
        role="radiogroup"
        aria-label="Theme"
        onKeyDown={(event) => {
          // A held Enter is one press.
          if (event.repeat && event.key === "Enter") event.preventDefault();
          silent.current = true;
          rovingKeyDown(event, { grid: true, select: true });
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
            picture={id === yapping ? picture : 0}
            moves={!still}
            onPick={(ready) => {
              void setAppearanceTheme({ family: id, mode });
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
  picture,
  moves,
  onPick,
}: {
  family: ThemeFamily;
  scheme: Scheme;
  on: boolean;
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
      tabIndex={on ? 0 : -1}
      onClick={() => onPick(ready)}
      className="group flex min-w-0 flex-col gap-1.5 rounded-[2px] text-left"
    >
      <span
        className={cn(
          "relative block h-[100px] w-full rounded-[2px] ring-1 ring-line-strong",
          // An outline: its gap shows whatever surface the picker is on.
          on &&
            "outline-2 outline-offset-2 outline-ink-1 group-focus-visible:outline-accent-ink",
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
            <img
              alt=""
              src={markSrc(family, scheme)}
              className={cn(
                "size-full",
                moving && "not-forced-colors:invisible",
              )}
            />
            {moves && (
              <MoveStrip
                src={src}
                family={family}
                picture={picture}
                moving={moving}
                onLoad={() => setLoaded(src)}
                className="-inset-6"
              />
            )}
          </span>
          <span className="absolute inset-x-0 bottom-0 flex h-1">
            <span className="w-[70%] bg-[var(--brand)]" />
            <span className="flex-1 bg-[var(--brand-2)]" />
          </span>
        </span>
        {on ? (
          <span className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-[2px] bg-primary-fill text-on-primary">
            <Icon name="check" size="xs" />
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "px-0.5 text-ui-sm",
          on ? "font-semibold text-ink-1" : "text-ink-2",
        )}
      >
        {name}
      </span>
    </button>
  );
}

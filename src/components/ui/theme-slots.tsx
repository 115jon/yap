"use client";

import * as React from "react";
import { useTheme } from "next-themes";

import { useThemeFamily } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { useMounted } from "@/hooks/useMounted";

/**
 * Theme personality lives in explicit slots, never in CSS that sniffs class
 * names (talk-tree-spec §1g). Each theme registers its assets here; a slot
 * renders nothing where its theme has none. Structure is identical across
 * themes: only the header glyph takes a place of its own.
 *
 *   ThemeMark    the theme's own Yappy (Miku's twin-tails, Spider-Man's
 *                web mask), drawn on the same 24-cell grid and laid over
 *                the home mark, which steps aside (THEME_MARK_BASE)
 *   ThemeBanner  decorates the standard 48px server header: a 2px brand rule
 *                (brand, then brand-2 as a hard stop, not a gradient) plus an
 *                optional 16px glyph in the header's own row
 */

export type ThemeId =
  | "dark"
  | "light"
  | "sunhat-dark"
  | "sunhat-light"
  | "charge-dark"
  | "charge-light"
  | "ribbon-dark"
  | "ribbon-light"
  | "wizard-dark"
  | "wizard-light"
  | "miku-dark"
  | "miku-light"
  | "spiderman-dark"
  | "spiderman-light";

type ThemeSlotAssets = {
  /** A themed home mark, laid exactly over the 24-cell rail mark. */
  mark?: { src: string };
  /** Header banner: the brand rule, plus an optional glyph. */
  banner?: { glyph?: string };
};

const MIKU_BANNER = { glyph: "/themes/miku/miku-wig.svg" };
const SPIDERMAN_BANNER = { glyph: "/themes/spiderman/spiderman-mask.svg" };

export const THEME_SLOTS: Record<ThemeId, ThemeSlotAssets> = {
  dark: {},
  light: {},
  "sunhat-dark": {
    mark: { src: "/icons/home-sunhat-dark.svg" },
    banner: { glyph: "/themes/sunhat/hat-dark.svg" },
  },
  "sunhat-light": {
    mark: { src: "/icons/home-sunhat-light.svg" },
    banner: { glyph: "/themes/sunhat/hat-light.svg" },
  },
  "charge-dark": {
    mark: { src: "/icons/home-charge-dark.svg" },
    banner: { glyph: "/themes/charge/hair-dark.svg" },
  },
  "charge-light": {
    mark: { src: "/icons/home-charge-light.svg" },
    banner: { glyph: "/themes/charge/hair-light.svg" },
  },
  "ribbon-dark": {
    mark: { src: "/icons/home-ribbon-dark.svg" },
    banner: { glyph: "/themes/ribbon/bow-dark.svg" },
  },
  "ribbon-light": {
    mark: { src: "/icons/home-ribbon-light.svg" },
    banner: { glyph: "/themes/ribbon/bow-light.svg" },
  },
  "wizard-dark": {
    mark: { src: "/icons/home-wizard-dark.svg" },
    banner: { glyph: "/themes/wizard/hat-dark.svg" },
  },
  "wizard-light": {
    mark: { src: "/icons/home-wizard-light.svg" },
    banner: { glyph: "/themes/wizard/hat-light.svg" },
  },
  "miku-dark": {
    mark: { src: "/icons/home-miku-dark.svg" },
    banner: MIKU_BANNER,
  },
  "miku-light": {
    mark: { src: "/icons/home-miku-light.svg" },
    banner: MIKU_BANNER,
  },
  "spiderman-dark": {
    mark: { src: "/icons/home-spiderman-dark.svg" },
    banner: SPIDERMAN_BANNER,
  },
  "spiderman-light": {
    mark: { src: "/icons/home-spiderman-light.svg" },
    banner: SPIDERMAN_BANNER,
  },
};

/**
 * Put on the plain home mark that a ThemeMark sits after: it steps aside
 * while a themed mark is present. Under forced colours the themed mark is
 * hidden and the plain one stays.
 */
export const THEME_MARK_BASE =
  "not-forced-colors:[&:has(~[data-slot=theme-mark])]:invisible";

/** The active theme's slot assets (empty before mount, so SSR matches). */
function useThemeSlots(): ThemeSlotAssets {
  // What is on the page: this app forces it, the choice can be newer.
  const { forcedTheme, resolvedTheme } = useTheme();
  const scheme = forcedTheme ?? resolvedTheme;
  const family = useThemeFamily();
  const mounted = useMounted();
  if (!mounted || !scheme) return {};
  // The admin console has no family: its next-themes holds the whole id.
  const id = family === "default" ? scheme : `${family}-${scheme}`;
  return THEME_SLOTS[id as ThemeId] ?? {};
}

/**
 * A picture that belongs to a theme. If its file does not come, the stand-in
 * takes its place, or nothing: never the browser's broken sign. Another `src`
 * starts over in the same element, so the old picture stays until it is there.
 */
export function ThemePicture({
  src,
  standIn,
  ...props
}: Omit<React.ComponentProps<"img">, "onError"> & {
  src: string;
  standIn?: string;
}) {
  const [now, setNow] = React.useState<{ src: string; shown?: string }>({
    src,
    shown: src,
  });
  if (now.src !== src) setNow({ src, shown: src });
  if (!now.shown) return null;
  const next = now.shown === standIn ? undefined : standIn;
  return (
    <img
      alt=""
      {...props}
      src={now.shown}
      onError={() => setNow({ src, shown: next })}
    />
  );
}

/**
 * The theme's home mark, covering the plain one. Place it after the plain
 * mark (which takes THEME_MARK_BASE) inside a relative box of the same size.
 */
export function ThemeMark({ className }: { className?: string }) {
  const { mark } = useThemeSlots();
  if (!mark) return null;
  return (
    <ThemePicture
      src={mark.src}
      aria-hidden="true"
      data-slot="theme-mark"
      draggable={false}
      className={cn(
        "pointer-events-none absolute inset-0 z-10 size-full max-w-none object-contain select-none forced-colors:hidden",
        className,
      )}
    />
  );
}

/**
 * Decorates a 48px header: a 2px brand rule along the bottom edge, and the
 * theme glyph as an item of the header's row, pushed to its end. Place inside
 * a `relative` flex header, before whatever sits at its far edge.
 */
export function ThemeBanner({ className }: { className?: string }) {
  const { banner } = useThemeSlots();
  if (!banner) return null;
  return (
    <span
      aria-hidden="true"
      data-slot="theme-banner"
      className={cn("pointer-events-none contents", className)}
    >
      <span className="absolute inset-x-0 bottom-0 h-0.5 bg-[linear-gradient(90deg,var(--brand)_70%,var(--brand-2)_70%)]" />
      {banner.glyph ? (
        <ThemePicture
          src={banner.glyph}
          draggable={false}
          className="ml-auto size-4 shrink-0 object-contain opacity-80 select-none"
        />
      ) : null}
    </span>
  );
}

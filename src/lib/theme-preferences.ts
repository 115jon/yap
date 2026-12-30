export const APP_THEMES = [
  "light",
  "dark",
  "miku-light",
  "miku-dark",
  "spiderman-light",
  "spiderman-dark",
  "system",
] as const;

export type AppTheme = (typeof APP_THEMES)[number];

export const NEXT_THEME_NAMES = APP_THEMES.filter(
  (theme): theme is Exclude<AppTheme, "system"> => theme !== "system",
);

export type ThemePreferences = {
  themePreference: AppTheme | null;
  themeSyncEnabled: boolean;
};

type RawThemePreferences = {
  theme_preference?: string | null;
  theme_sync_enabled?: boolean | number | null;
  theme_family?: string | null;
  theme_mode?: string | null;
};

export function isAppTheme(
  value: string | null | undefined,
): value is AppTheme {
  return typeof value === "string" && APP_THEMES.includes(value as AppTheme);
}

export const THEME_FAMILIES = [
  "default",
  "sunhat",
  "charge",
  "ribbon",
  "wizard",
  "miku",
  "spiderman",
] as const;
export const THEME_MODES = ["light", "dark", "system"] as const;

export type ThemeFamily = (typeof THEME_FAMILIES)[number];
export type ThemeMode = (typeof THEME_MODES)[number];
/** What a user chooses: a family of colours, and light, dark or system. */
export type ThemeLook = { family: ThemeFamily; mode: ThemeMode };

/** Shown name, what it is in plain words, and words only a search knows. */
export const THEMES: Record<
  ThemeFamily,
  { name: string; description: string; words: string[] }
> = {
  default: { name: "Yappy", description: "plain dog", words: ["midnight"] },
  sunhat: { name: "Straw Hat Yap", description: "sun hat", words: ["sunhat"] },
  charge: { name: "Over 9000", description: "spiky hair", words: ["charge"] },
  ribbon: { name: "Bow Wow", description: "bow tie", words: ["ribbon"] },
  wizard: { name: "Yapracadabra", description: "wizard", words: ["wizard"] },
  miku: { name: "Yappy 39", description: "singer", words: ["miku"] },
  spiderman: {
    name: "Web Yapper",
    description: "web mask",
    words: ["spider-man", "spiderman"],
  },
};
/** Where a device keeps the two parts (the mode's key belongs to next-themes). */
export const MODE_STORAGE_KEY = "yap-mode";
export const FAMILY_STORAGE_KEY = "yap-family";

/** The family and mode an old theme id stands for. */
export function lookOf(theme: AppTheme): ThemeLook {
  return {
    family: THEME_FAMILIES.find((id) => theme.startsWith(id)) ?? "default",
    mode: THEME_MODES.find((mode) => theme.endsWith(mode)) ?? "system",
  };
}

/** The two families with old ids of their own. Any other is stored as its mode. */
const hasOldIds = (family: ThemeFamily) =>
  family === "miku" || family === "spiderman";

/**
 * The old theme id for a look. Miku and Spider-Man have none for "system", so
 * there it names the scheme it is given: the device's own.
 */
export function themeIdOf(
  { family, mode }: ThemeLook,
  scheme: "light" | "dark",
): AppTheme {
  if (!hasOldIds(family)) return mode;
  return `${family}-${mode === "system" ? scheme : mode}`;
}

/**
 * Whether `theme_preference` names the same look as a family and a mode. The
 * old ids have no "system" for Miku and Spider-Man, so there either of the
 * family's two looks agrees.
 */
export function themeFamilyAgrees(
  preference: AppTheme,
  family: ThemeFamily,
  mode: ThemeMode,
): boolean {
  if (!hasOldIds(family)) return preference === mode;
  return mode === "system"
    ? preference === `${family}-light` || preference === `${family}-dark`
    : preference === `${family}-${mode}`;
}

export function isDarkAppTheme(theme: string | null | undefined): boolean {
  return (
    typeof theme === "string" && (theme === "dark" || theme.endsWith("-dark"))
  );
}

export function normalizeThemePreferences(
  raw: RawThemePreferences | null | undefined,
): ThemePreferences {
  const themePreference = raw?.theme_preference ?? null;
  return {
    themePreference: isAppTheme(themePreference) ? themePreference : null,
    themeSyncEnabled:
      raw?.theme_sync_enabled === true || raw?.theme_sync_enabled === 1,
  };
}

export function getThemePreferenceSeed(
  prefs: ThemePreferences,
  currentTheme: string | undefined,
): AppTheme | null {
  if (!prefs.themeSyncEnabled || prefs.themePreference) return null;
  return isAppTheme(currentTheme) ? currentTheme : null;
}

/**
 * The look the account asks for, or null when it asks for none. Family and
 * mode count while they agree with `theme_preference`; an older client writes
 * only that one, and a family this build does not know shows its base.
 */
export function accountLook(
  raw: RawThemePreferences | null | undefined,
): ThemeLook | null {
  const { themePreference, themeSyncEnabled } = normalizeThemePreferences(raw);
  if (!themeSyncEnabled || !themePreference) return null;
  const family = THEME_FAMILIES.find((id) => id === raw?.theme_family);
  const mode = THEME_MODES.find((id) => id === raw?.theme_mode);
  return family && mode && themeFamilyAgrees(themePreference, family, mode)
    ? { family, mode }
    : lookOf(themePreference);
}

/** What changes on <html> with the look, for whatever watches it. */
export const THEME_ATTRIBUTES = ["class", "style", "data-theme-family"];

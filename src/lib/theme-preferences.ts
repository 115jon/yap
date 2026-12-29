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
};

export function isAppTheme(
  value: string | null | undefined,
): value is AppTheme {
  return typeof value === "string" && APP_THEMES.includes(value as AppTheme);
}

export const THEME_FAMILIES = ["default", "miku", "spiderman"] as const;
export const THEME_MODES = ["light", "dark", "system"] as const;

export type ThemeFamily = (typeof THEME_FAMILIES)[number];
export type ThemeMode = (typeof THEME_MODES)[number];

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
  if (family === "default") return preference === mode;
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

export function shouldApplySyncedTheme(
  currentTheme: string | undefined,
  prefs: ThemePreferences,
): prefs is ThemePreferences & { themePreference: AppTheme } {
  return (
    !!prefs.themeSyncEnabled &&
    !!prefs.themePreference &&
    prefs.themePreference !== currentTheme
  );
}

import {
  accountLook,
  APP_THEMES,
  getThemePreferenceSeed,
  isDarkAppTheme,
  lookOf,
  normalizeThemePreferences,
  THEME_MODES,
  themeFamilyAgrees,
  themeIdOf,
} from "@/lib/theme-preferences";
import { describe, expect, it } from "vitest";

describe("theme preference helpers", () => {
  it("normalizes stored sync settings and rejects unsupported themes", () => {
    expect(
      normalizeThemePreferences({
        theme_preference: "miku-dark",
        theme_sync_enabled: 1,
      }),
    ).toEqual({
      themePreference: "miku-dark",
      themeSyncEnabled: true,
    });

    expect(
      normalizeThemePreferences({
        theme_preference: "not-a-real-theme",
        theme_sync_enabled: 0,
      }),
    ).toEqual({
      themePreference: null,
      themeSyncEnabled: false,
    });
  });

  it("seeds the synced theme from the current local theme when sync is enabled without a saved preference", () => {
    expect(
      getThemePreferenceSeed(
        {
          themePreference: null,
          themeSyncEnabled: true,
        },
        "spiderman-dark",
      ),
    ).toBe("spiderman-dark");

    expect(
      getThemePreferenceSeed(
        {
          themePreference: null,
          themeSyncEnabled: true,
        },
        "unknown-theme",
      ),
    ).toBeNull();

    expect(
      getThemePreferenceSeed(
        {
          themePreference: "dark",
          themeSyncEnabled: true,
        },
        "light",
      ),
    ).toBeNull();
  });

  it("turns every old id into family and mode, and back", () => {
    for (const id of APP_THEMES) expect(themeIdOf(lookOf(id), "dark")).toBe(id);
    expect(lookOf("miku-dark")).toEqual({ family: "miku", mode: "dark" });
    expect(lookOf("system")).toEqual({ family: "default", mode: "system" });
    const system = { family: "miku", mode: "system" } as const;
    expect(themeIdOf(system, "light")).toBe("miku-light");
    expect(themeIdOf(system, "dark")).toBe("miku-dark");
  });

  it.each(
    (["sunhat", "charge", "ribbon", "wizard"] as const).flatMap((family) =>
      THEME_MODES.map((mode) => [family, mode] as const),
    ),
  )(
    "stores %s, which has no old ids, as its plain mode, %s",
    (family, mode) => {
      for (const scheme of ["light", "dark"] as const)
        expect(themeIdOf({ family, mode }, scheme)).toBe(mode);
      expect(themeFamilyAgrees(mode, family, mode)).toBe(true);
      for (const id of APP_THEMES.filter((other) => other !== mode))
        expect(themeFamilyAgrees(id, family, mode)).toBe(false);
    },
  );

  it.each([
    // preference, family, mode, look
    ["system", "sunhat", "system", { family: "sunhat", mode: "system" }],
    ["system", "charge", "system", { family: "charge", mode: "system" }],
    ["system", "ribbon", "system", { family: "ribbon", mode: "system" }],
    ["system", "wizard", "system", { family: "wizard", mode: "system" }],
    ["dark", "sunhat", "light", { family: "default", mode: "dark" }],
    ["dark", null, null, { family: "default", mode: "dark" }],
    ["miku-dark", "miku", "system", { family: "miku", mode: "system" }],
    ["system", "default", "system", { family: "default", mode: "system" }],
    ["miku-dark", null, null, { family: "miku", mode: "dark" }],
    ["light", undefined, undefined, { family: "default", mode: "light" }],
    // An older client changed the preference alone, or half a pair arrived.
    ["dark", "miku", "system", { family: "default", mode: "dark" }],
    ["miku-light", "miku", null, { family: "miku", mode: "light" }],
    // A family from a newer version shows its base.
    ["system", "someday", "system", { family: "default", mode: "system" }],
    ["someday-dark", "someday", "dark", null],
    [null, null, null, null],
  ])("reads the account's %s, %s, %s", (preference, family, mode, look) => {
    const raw = {
      theme_preference: preference,
      theme_family: family,
      theme_mode: mode,
    };
    expect(accountLook({ ...raw, theme_sync_enabled: 1 })).toEqual(look);
    expect(accountLook({ ...raw, theme_sync_enabled: 0 })).toBeNull();
  });

  it("treats built-in and custom dark themes as dark", () => {
    expect(isDarkAppTheme("dark")).toBe(true);
    expect(isDarkAppTheme("miku-dark")).toBe(true);
    expect(isDarkAppTheme("spiderman-dark")).toBe(true);
    expect(isDarkAppTheme("light")).toBe(false);
    expect(isDarkAppTheme("miku-light")).toBe(false);
    expect(isDarkAppTheme(undefined)).toBe(false);
  });
});

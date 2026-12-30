import { useThemeLook } from "@/components/theme-provider";
import { apiPatch } from "@/lib/api-client";
import {
  accountLook,
  getThemePreferenceSeed,
  lookOf,
  normalizeThemePreferences,
  themeIdOf,
  type AppTheme,
  type ThemeLook,
  type ThemePreferences,
} from "@/lib/theme-preferences";
import { useChatStore } from "@/stores/chat-store";
import {
  dropThemeWrite,
  hasHeldThemeWrite,
  holdThemeWrite,
  sendThemeWrite,
  showThemeAnswer,
  showThemeWrite,
  themeWriteBody,
  type ThemeAnswer,
} from "@/stores/theme-write-queue";
import { useCallback, useEffect, useMemo, useRef } from "react";

type UpdateOptions = {
  syncEnabled?: boolean;
  persist?: boolean;
};

type AppearanceThemeHookOptions = {
  enableBootstrap?: boolean;
};

function verifiedSession(userId: string) {
  return useChatStore.getState().actions.getVerifiedBootstrapSession(userId);
}

export function useAppearanceTheme(options?: AppearanceThemeHookOptions) {
  const user = useChatStore((s) => s.user);
  const userId = user?.id;
  const { look, scheme, setLook } = useThemeLook();
  const theme = look ? themeIdOf(look, scheme) : undefined;
  const seededSyncRef = useRef<AbortSignal | null>(null);
  const appliedRef = useRef<string | null>(null);
  const enableBootstrap = options?.enableBootstrap ?? false;

  const preferences = useMemo<ThemePreferences>(
    () => normalizeThemePreferences(user),
    [user],
  );

  useEffect(() => {
    if (!enableBootstrap || !look || !theme || !userId) return;
    const wanted = accountLook(user);
    const wantedKey = wanted && `${userId} ${wanted.family} ${wanted.mode}`;
    const shown = wanted?.family === look.family && wanted.mode === look.mode;
    // A choice waiting on, or being sent after, verification is newer than
    // the profile that verification loads.
    if (hasHeldThemeWrite()) {
      // Another device's choice may land meanwhile: it still has to be shown.
      if (!wanted || shown) appliedRef.current = wantedKey;
      return;
    }
    const verified = verifiedSession(userId);
    if (!verified) return;

    // Once per account look: a change this device's other tab made is newer
    // until the account says otherwise. Setting it back would start a loop.
    const applied = appliedRef.current === wantedKey;
    appliedRef.current = wantedKey;
    if (wanted) {
      if (!applied && !shown) setLook(wanted);
      return;
    }

    // An id this build does not know is still a choice: leave it alone.
    if (user?.theme_preference) return;
    const seedTheme = getThemePreferenceSeed(preferences, theme);
    if (seededSyncRef.current !== verified.signal && seedTheme) {
      seededSyncRef.current = verified.signal;
      const seed = {
        userId,
        themePreference: seedTheme,
        themeSyncEnabled: true,
        look,
      };
      void apiPatch<ThemeAnswer>("/api/update-profile", themeWriteBody(seed), {
        signal: verified.signal,
        boundSession: verified,
      })
        .then((answer) => {
          if (verifiedSession(userId) !== verified) return;
          showThemeAnswer(userId, answer);
        })
        .catch(() => {
          if (seededSyncRef.current === verified.signal)
            seededSyncRef.current = null;
        });
    }
  }, [enableBootstrap, look, preferences, setLook, theme, user, userId]);

  const persistAppearance = useCallback(
    async (nextTheme: AppTheme | null, nextLook: ThemeLook | null) => {
      if (!userId) return;
      const verified = verifiedSession(userId);
      const write = {
        userId,
        themePreference: nextTheme,
        themeSyncEnabled: nextLook !== null,
        look: nextLook,
      };

      // The choice shows at once, verified or not.
      showThemeWrite(write);

      if (!verified) {
        // Waits for this account's session to verify; the latest choice wins.
        holdThemeWrite(write);
        return;
      }
      dropThemeWrite();
      if (verifiedSession(userId) !== verified) return;
      await sendThemeWrite(write, verified);
    },
    [userId],
  );

  const setAppearanceTheme = useCallback(
    async (nextTheme: AppTheme, options?: UpdateOptions) => {
      const nextLook = lookOf(nextTheme);
      setLook(nextLook);
      const syncEnabled = options?.syncEnabled ?? preferences.themeSyncEnabled;

      if (options?.persist === false) return;

      if (!syncEnabled) return;

      await persistAppearance(nextTheme, nextLook);
    },
    [persistAppearance, preferences.themeSyncEnabled, setLook],
  );

  const setThemeSyncEnabled = useCallback(
    async (enabled: boolean) => {
      if (enabled && (!theme || !look)) return;
      await persistAppearance(
        enabled ? (theme ?? null) : null,
        enabled ? look : null,
      );
    },
    [look, persistAppearance, theme],
  );

  return {
    theme,
    preferences,
    setAppearanceTheme,
    setThemeSyncEnabled,
  };
}

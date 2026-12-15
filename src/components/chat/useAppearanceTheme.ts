import { apiPatch } from "@/lib/api-client";
import {
  getThemePreferenceSeed,
  isAppTheme,
  normalizeThemePreferences,
  shouldApplySyncedTheme,
  type AppTheme,
  type ThemePreferences,
} from "@/lib/theme-preferences";
import { useChatStore } from "@/stores/chat-store";
import { useTheme } from "next-themes";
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
  const dispatch = useChatStore((s) => s.dispatch);
  const { theme, setTheme } = useTheme();
  const seededSyncRef = useRef<AbortSignal | null>(null);
  const enableBootstrap = options?.enableBootstrap ?? false;

  const preferences = useMemo<ThemePreferences>(
    () => normalizeThemePreferences(user),
    [user],
  );

  useEffect(() => {
    if (!enableBootstrap || !theme || !userId) return;
    const verified = verifiedSession(userId);
    if (!verified) return;

    if (shouldApplySyncedTheme(theme, preferences)) {
      setTheme(preferences.themePreference);
      return;
    }

    const seedTheme = getThemePreferenceSeed(preferences, theme);
    if (seededSyncRef.current !== verified.signal && seedTheme) {
      seededSyncRef.current = verified.signal;
      void apiPatch(
        "/api/update-profile",
        { themePreference: seedTheme, themeSyncEnabled: true },
        { signal: verified.signal, boundSessionToken: verified.token },
      )
        .then(() => {
          if (verifiedSession(userId) !== verified) return;
          dispatch({
            type: "UPDATE_MEMBER_PROFILE",
            userId,
            theme_preference: seedTheme,
            theme_sync_enabled: true,
          });
        })
        .catch(() => {
          if (seededSyncRef.current === verified.signal)
            seededSyncRef.current = null;
        });
    }
  }, [dispatch, enableBootstrap, preferences, setTheme, theme, userId]);

  const persistAppearance = useCallback(
    async (nextTheme: AppTheme | null, syncEnabled: boolean) => {
      if (!userId) return;
      const verified = verifiedSession(userId);
      if (!verified) return;

      dispatch({
        type: "UPDATE_MEMBER_PROFILE",
        userId,
        theme_preference: nextTheme,
        theme_sync_enabled: syncEnabled,
      });

      if (verifiedSession(userId) !== verified) return;
      try {
        await apiPatch(
          "/api/update-profile",
          { themePreference: nextTheme, themeSyncEnabled: syncEnabled },
          { signal: verified.signal, boundSessionToken: verified.token },
        );
      } catch {
        if (verifiedSession(userId) === verified)
          void useChatStore.getState().actions.loadCurrentUser();
      }
    },
    [dispatch, userId],
  );

  const setAppearanceTheme = useCallback(
    async (nextTheme: AppTheme, options?: UpdateOptions) => {
      setTheme(nextTheme);
      const syncEnabled = options?.syncEnabled ?? preferences.themeSyncEnabled;

      if (options?.persist === false) return;

      if (!syncEnabled) return;

      await persistAppearance(nextTheme, true);
    },
    [persistAppearance, preferences.themeSyncEnabled, setTheme],
  );

  const setThemeSyncEnabled = useCallback(
    async (enabled: boolean) => {
      if (enabled) {
        const nextTheme = isAppTheme(theme)
          ? theme
          : preferences.themePreference;
        await persistAppearance(nextTheme ?? null, true);
        return;
      }

      await persistAppearance(null, false);
    },
    [persistAppearance, preferences.themePreference, theme],
  );

  return {
    theme,
    preferences,
    setAppearanceTheme,
    setThemeSyncEnabled,
  };
}

import { useAppearanceTheme } from "@/components/chat/useAppearanceTheme";

/** Applies or seeds the synced theme once the chat layout has a user. */
export default function ThemePreferenceBootstrap() {
  useAppearanceTheme({ enableBootstrap: true });
  return null;
}

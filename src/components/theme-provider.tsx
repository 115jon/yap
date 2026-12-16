import { NEXT_THEME_NAMES } from "@/lib/theme-preferences";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ComponentProps } from "react";

const DEFAULT_THEME_PROVIDER_PROPS = {
  attribute: "class",
  // Signed-out visitors follow the OS scheme; a stored or synced choice wins.
  defaultTheme: "system",
  enableSystem: true,
  disableTransitionOnChange: true,
  themes: NEXT_THEME_NAMES,
} satisfies ComponentProps<typeof NextThemesProvider>;

export function ThemeProvider({
  children,
  ...props
}: ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider {...DEFAULT_THEME_PROVIDER_PROPS} {...props}>
      {children}
    </NextThemesProvider>
  );
}

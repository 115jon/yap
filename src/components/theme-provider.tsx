import {
  FAMILY_STORAGE_KEY,
  MODE_STORAGE_KEY,
  THEME_FAMILIES,
  THEME_MODES,
  type ThemeFamily,
  type ThemeLook,
} from "@/lib/theme-preferences";
import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

const DEFAULT_THEME_PROVIDER_PROPS = {
  attribute: "class",
  // Signed-out visitors follow the OS scheme; a stored or synced choice wins.
  defaultTheme: "system",
  enableSystem: true,
  disableTransitionOnChange: true,
  storageKey: MODE_STORAGE_KEY,
  themes: ["light", "dark"],
} satisfies ComponentProps<typeof NextThemesProvider>;

const FamilyContext = createContext<{
  family: ThemeFamily;
  setFamily: (family: ThemeFamily) => void;
}>({ family: "default", setFamily: () => undefined });

function knownFamily(value: string | null | undefined): ThemeFamily {
  return THEME_FAMILIES.find((family) => family === value) ?? "default";
}

/** The family on <html>, where the head script (lib/theme-boot) put it. */
function shownFamily(): ThemeFamily {
  return typeof document === "undefined"
    ? "default"
    : knownFamily(document.documentElement.dataset.themeFamily);
}

/**
 * The theme family, beside the mode next-themes keeps. State and effect, like
 * next-themes itself, so a change of both reaches <html> in one paint.
 */
function ThemeFamilyProvider({ children }: { children: ReactNode }) {
  const [family, setShown] = useState(shownFamily);

  const setFamily = useCallback((next: ThemeFamily) => {
    setShown(next);
    try {
      localStorage.setItem(FAMILY_STORAGE_KEY, next);
    } catch {
      // Blocked storage: the choice lasts as long as the page.
    }
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === FAMILY_STORAGE_KEY)
        setShown(knownFamily(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (shownFamily() === family) return;
    const root = document.documentElement;
    // No colour transitions, as next-themes does for a change of mode.
    const still = document.createElement("style");
    still.textContent = "*,*::before,*::after{transition:none!important}";
    document.head.appendChild(still);
    if (family === "default") delete root.dataset.themeFamily;
    else root.dataset.themeFamily = family;
    setTimeout(() => {
      // Reading a value applies the new colours before transitions return.
      void getComputedStyle(document.body).color;
      still.remove();
    }, 1);
  }, [family]);

  const value = useMemo(() => ({ family, setFamily }), [family, setFamily]);
  return <FamilyContext value={value}>{children}</FamilyContext>;
}

export function ThemeProvider({
  children,
  ...props
}: ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider {...DEFAULT_THEME_PROVIDER_PROPS} {...props}>
      <ThemeFamilyProvider>{children}</ThemeFamilyProvider>
    </NextThemesProvider>
  );
}

/** "default" outside this app's provider (the admin console has its own). */
export function useThemeFamily(): ThemeFamily {
  return useContext(FamilyContext).family;
}

/**
 * The chosen family and mode, the scheme that mode shows right now, and the
 * device's own scheme, whatever is shown.
 */
export function useThemeLook() {
  const { family, setFamily } = useContext(FamilyContext);
  const { theme, resolvedTheme, systemTheme, setTheme } = useTheme();
  const mode = THEME_MODES.find((known) => known === theme);
  const look = useMemo<ThemeLook | null>(
    () => (mode ? { family, mode } : null),
    [family, mode],
  );
  const setLook = useCallback(
    (next: ThemeLook) => {
      setFamily(next.family);
      setTheme(next.mode);
    },
    [setFamily, setTheme],
  );
  const scheme: "light" | "dark" = resolvedTheme === "light" ? "light" : "dark";
  return { look, scheme, deviceScheme: systemTheme ?? scheme, setLook };
}

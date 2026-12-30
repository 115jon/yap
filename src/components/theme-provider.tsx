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
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

const DEFAULT_THEME_PROVIDER_PROPS = {
  attribute: "class",
  // Signed-out visitors follow the OS scheme; a stored or synced choice wins.
  defaultTheme: "system",
  enableSystem: true,
  disableTransitionOnChange: true,
  storageKey: MODE_STORAGE_KEY,
  themes: ["light", "dark"],
} satisfies ComponentProps<typeof NextThemesProvider>;

/**
 * The least time between two changes of the page's colours. A flash is two
 * opposite changes, so four changes in a second are two flashes: the most any
 * point may have, however fast somebody picks. One of the changes may come
 * late; 200ms would leave no room for that.
 */
export const LOOK_GAP_MS = 250;

/** Another tab's family and mode come as two events: time for the second. */
const OTHER_TAB_MS = 50;

/** What <html> wears. The choice (family, and next-themes' mode) can be newer. */
type ShownLook = ThemeLook & { scheme: "light" | "dark" };

const FamilyContext = createContext<{
  family: ThemeFamily;
  shown: ThemeLook;
  setFamily: (family: ThemeFamily) => void;
}>({
  family: "default",
  shown: { family: "default", mode: "system" },
  setFamily: () => undefined,
});

function knownFamily(value: string | null | undefined): ThemeFamily {
  return THEME_FAMILIES.find((family) => family === value) ?? "default";
}

/** The family on <html>, where the head script (lib/theme-boot) put it. */
function pageFamily(): ThemeFamily {
  return typeof document === "undefined"
    ? "default"
    : knownFamily(document.documentElement.dataset.themeFamily);
}

/**
 * The theme family, beside the mode next-themes keeps, and the one place that
 * decides when a choice reaches the page: at once, or LOOK_GAP_MS after the
 * last change, and then the latest choice. Effects write it, here and in
 * next-themes, so a change of both reaches <html> in one paint.
 */
function ThemeFamilyProvider({
  shown,
  setShown,
  children,
}: {
  shown: ShownLook | null;
  setShown: (look: ShownLook) => void;
  children: ReactNode;
}) {
  const [family, setChosen] = useState(pageFamily);
  const { resolvedTheme, theme } = useTheme();
  const scheme = resolvedTheme === "light" ? "light" : "dark";
  const mode = THEME_MODES.find((known) => known === theme) ?? "system";
  const last = useRef({ shown, at: -Infinity });

  // A layout effect: the render it asks for is part of the same paint.
  useLayoutEffect(() => {
    if (last.current.shown !== shown) {
      // The first look is the one the head script put there: no change.
      const at = last.current.shown ? performance.now() : -Infinity;
      last.current = { shown, at };
    }
    if (
      shown?.family === family &&
      shown.scheme === scheme &&
      shown.mode === mode
    )
      return;
    const show = () => setShown({ family, mode, scheme });
    const wait = last.current.at + LOOK_GAP_MS - performance.now();
    if (!shown || wait <= 0) return show();
    const timer = setTimeout(() => flushSync(show), wait);
    return () => clearTimeout(timer);
  }, [family, mode, scheme, shown, setShown]);

  const setFamily = useCallback((next: ThemeFamily) => {
    setChosen(next);
    try {
      localStorage.setItem(FAMILY_STORAGE_KEY, next);
    } catch {
      // Blocked storage: the choice lasts as long as the page.
    }
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== FAMILY_STORAGE_KEY) return;
      last.current.at = Math.max(
        last.current.at,
        performance.now() + OTHER_TAB_MS - LOOK_GAP_MS,
      );
      setChosen(knownFamily(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const shownFamily = shown?.family ?? family;
  useEffect(() => {
    const root = document.documentElement;
    if (!shown) return;
    if (pageFamily() === shownFamily && root.classList.contains(shown.scheme))
      return;
    // No colour transitions. For a change of mode next-themes means to do the
    // same, but reads no value, so after a held change they would still run.
    const still = document.createElement("style");
    still.textContent = "*,*::before,*::after{transition:none!important}";
    document.head.appendChild(still);
    if (shownFamily === "default") delete root.dataset.themeFamily;
    else root.dataset.themeFamily = shownFamily;
    setTimeout(() => {
      // Reading a value applies the new colours before transitions return.
      void getComputedStyle(document.body).color;
      still.remove();
    }, 1);
  }, [shown, shownFamily]);

  const value = useMemo(
    () => ({ family, shown: shown ?? { family, mode }, setFamily }),
    [family, mode, shown, setFamily],
  );
  return <FamilyContext value={value}>{children}</FamilyContext>;
}

export function ThemeProvider({
  children,
  ...props
}: Omit<ComponentProps<typeof NextThemesProvider>, "forcedTheme">) {
  // Empty on the server and in the first render: next-themes' head script
  // must read the stored mode. From then on next-themes only keeps the mode
  // and puts on the page what this says.
  const [shown, setShown] = useState<ShownLook | null>(null);
  return (
    <NextThemesProvider
      {...DEFAULT_THEME_PROVIDER_PROPS}
      {...props}
      forcedTheme={shown?.scheme}
    >
      <ThemeFamilyProvider shown={shown} setShown={setShown}>
        {children}
      </ThemeFamilyProvider>
    </NextThemesProvider>
  );
}

/**
 * The family on the page. "default" outside this app's provider (the admin
 * console has its own).
 */
export function useThemeFamily(): ThemeFamily {
  return useContext(FamilyContext).shown.family;
}

/** The choice the page shows by now, for what is drawn about the choice. */
export function useShownLook(): ThemeLook {
  return useContext(FamilyContext).shown;
}

/**
 * The chosen family and mode, the scheme on the page (it can follow the choice
 * by up to LOOK_GAP_MS), and the device's own scheme, whatever is shown.
 */
export function useThemeLook() {
  const { family, setFamily } = useContext(FamilyContext);
  const { theme, forcedTheme, resolvedTheme, systemTheme, setTheme } =
    useTheme();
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
  const scheme: "light" | "dark" =
    (forcedTheme ?? resolvedTheme) === "light" ? "light" : "dark";
  return { look, scheme, deviceScheme: systemTheme ?? scheme, setLook };
}

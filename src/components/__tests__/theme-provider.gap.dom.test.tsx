// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { useTheme } from "next-themes";
import { useEffect, useLayoutEffect } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  LOOK_GAP_MS,
  ThemeProvider,
  useThemeFamily,
  useThemeLook,
} from "@/components/theme-provider";
import { ThemeMark } from "@/components/ui/theme-slots";
import { themeBootScript } from "@/lib/theme-boot";
import { lookOf, type AppTheme } from "@/lib/theme-preferences";

const root = document.documentElement;
const page = () => `${root.dataset.themeFamily ?? "default"} ${root.className}`;
const mark = () => document.querySelector("img")?.getAttribute("src") ?? null;
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

let device: "light" | "dark";
let listeners: Set<(query: { matches: boolean }) => void>;
function setDevice(next: typeof device) {
  device = next;
  act(() => listeners.forEach((tell) => tell({ matches: next === "dark" })));
}

/** Every pair of family and scheme a component was drawn with. */
let drawn: string[];
function useBoth() {
  const look = useThemeLook();
  const family = useThemeFamily();
  useEffect(() => {
    drawn.push(`${family} ${look.scheme}`);
  }, [family, look.scheme]);
  return { ...look, family, forced: useTheme().forcedTheme };
}

function open(stored: Record<string, string>) {
  for (const [key, value] of Object.entries(stored))
    localStorage.setItem(key, value);
  new Function(themeBootScript())();
  const { result, unmount } = renderHook(useBoth, {
    wrapper: ({ children }) => (
      <ThemeProvider>
        <ThemeMark />
        {children}
      </ThemeProvider>
    ),
  });
  const set = (id: AppTheme) => result.current.setLook(lookOf(id));
  return { result, unmount, set, pick: (id: AppTheme) => act(() => set(id)) };
}

/** How often <html> got another family; each write is one record. */
function familyWrites() {
  const seen = new MutationObserver(() => undefined);
  seen.observe(root, { attributeFilter: ["data-theme-family"] });
  return () => seen.takeRecords().length;
}

function clean() {
  cleanup();
  localStorage.clear();
  document.body.replaceChildren();
  root.className = "";
  root.removeAttribute("style");
  root.removeAttribute("data-theme-family");
}
beforeEach(() => {
  clean();
  vi.useFakeTimers();
  drawn = [];
  device = "dark";
  listeners = new Set();
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return device === "dark";
    },
    addListener: (tell: never) => void listeners.add(tell),
    removeListener: (tell: never) => void listeners.delete(tell),
  }));
});
afterEach(() => {
  clean();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const DARK = { "yap-mode": "dark", "yap-family": "default" };

it("leaves at most two flashes in a second, and room for a late frame", () => {
  // The sixth change makes the third flash.
  expect(5 * LOOK_GAP_MS - 1000).toBeGreaterThanOrEqual(LOOK_GAP_MS);
});

it("shows the first change at once, then only the last one of the next 250ms", () => {
  const { result, pick } = open(DARK);
  pick("miku-dark");
  expect(page()).toBe("miku dark");

  pass(50);
  pick("light");
  pass(50);
  pick("spiderman-light");
  // The choice is there and stored; the page and what is drawn with it wait.
  expect(result.current.look).toEqual({ family: "spiderman", mode: "light" });
  expect(localStorage.getItem("yap-family")).toBe("spiderman");
  expect(localStorage.getItem("yap-mode")).toBe("light");
  pass(LOOK_GAP_MS - 101);
  expect(page()).toBe("miku dark");
  expect(root.style.colorScheme).toBe("dark");
  expect(result.current).toMatchObject({ family: "miku", scheme: "dark" });
  expect(mark()).toBe("/icons/home-miku-dark.svg");

  pass(1);
  expect(page()).toBe("spiderman light");
  expect(root.style.colorScheme).toBe("light");
  expect(mark()).toBe("/icons/home-spiderman-light.svg");

  // The held change opened the next window.
  pick("dark");
  pass(LOOK_GAP_MS - 1);
  expect(page()).toBe("spiderman light");
  pass(1);
  expect(page()).toBe("default dark");
  pass(LOOK_GAP_MS);
  pick("light");
  expect(page()).toBe("default light");
});

it("changes family and scheme in one step, held or not", () => {
  const { pick } = open(DARK);
  pick("miku-light");
  pick("spiderman-dark");
  pass(LOOK_GAP_MS);
  expect(drawn).toEqual(["default dark", "miku light", "spiderman dark"]);
});

it("never leaves a moment with the new pictures on the old page", async () => {
  // Outside a press React may paint between a render and its effects. The
  // slow child makes it hand over there every time.
  function Slow() {
    const { scheme } = useThemeLook();
    useLayoutEffect(() => {
      const from = performance.now();
      while (performance.now() - from < 12);
    }, [scheme]);
    return null;
  }
  vi.useRealTimers();
  localStorage.setItem("yap-mode", "dark");
  localStorage.setItem("yap-family", "miku");
  new Function(themeBootScript())();
  render(
    <ThemeProvider>
      <ThemeMark />
      <Slow />
    </ThemeProvider>,
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const seen = new Set<string>();
  const change = async (done: string, events: Record<string, string>) => {
    for (const [key, newValue] of Object.entries(events))
      window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    const until = performance.now() + 2000;
    while (page() !== done && performance.now() < until) {
      await new Promise((next) => setImmediate(next));
      seen.add(`${page()} ${mark()}`);
    }
  };
  // At once, then held.
  await change("miku light", { "yap-mode": "light" });
  await change("spiderman dark", {
    "yap-family": "spiderman",
    "yap-mode": "dark",
  });
  // Both transition stops end after 1ms.
  await new Promise((next) => setTimeout(next, 20));
  seen.delete("miku dark /icons/home-miku-dark.svg");
  expect([...seen]).toEqual([
    "miku light /icons/home-miku-light.svg",
    "spiderman dark /icons/home-spiderman-dark.svg",
  ]);
});

it("writes nothing when the choice is back at what is shown", () => {
  const { pick } = open(DARK);
  pick("miku-dark");
  pass(100);
  const writes = familyWrites();
  pick("spiderman-light");
  pick("miku-dark");
  // next-themes' and our own transition stops take 1ms.
  pass(1);
  expect(vi.getTimerCount()).toBe(0);
  pass(1000);
  expect(writes()).toBe(0);
  expect(page()).toBe("miku dark");
});

it.each(["press", "timer"])(
  "changes the page once when both meet at the end of the wait, %s first",
  (first) => {
    const { pick, set } = open(DARK);
    pick("miku-dark");
    pick("spiderman-dark");
    pass(LOOK_GAP_MS - 1);
    const writes = familyWrites();
    act(() => {
      if (first === "press") set("dark");
      vi.advanceTimersByTime(1);
      if (first === "timer") set("dark");
    });
    expect(writes()).toBe(1);
    pass(LOOK_GAP_MS - 1);
    expect(writes()).toBe(0);
    pass(1);
    expect(page()).toBe("default dark");
  },
);

it("holds the device's own change and another tab's too", () => {
  const { pick } = open({ "yap-mode": "system", "yap-family": "default" });
  setDevice("light");
  expect(page()).toBe("default light");
  setDevice("dark");
  expect(page()).toBe("default light");
  pass(LOOK_GAP_MS);
  expect(page()).toBe("default dark");

  for (const [key, newValue] of [
    ["yap-family", "miku"],
    ["yap-mode", "light"],
  ] as const)
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    });
  expect(page()).toBe("default dark");
  pass(LOOK_GAP_MS);
  expect(page()).toBe("miku light");
  pick("dark");
  expect(page()).toBe("miku light");
});

it("waits for the second half of another tab's change", () => {
  open(DARK);
  const tell = (key: string, newValue: string) =>
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    });
  tell("yap-family", "miku");
  pass(10);
  tell("yap-mode", "light");
  pass(40);
  expect(drawn).toEqual(["default dark", "miku light"]);
  expect(page()).toBe("miku light");
  // The page changed only now: the next one waits the whole time.
  tell("yap-family", "spiderman");
  pass(LOOK_GAP_MS - 1);
  expect(page()).toBe("miku light");
  pass(1);
  expect(page()).toBe("spiderman light");
  // A family alone comes a moment later.
  pass(LOOK_GAP_MS);
  tell("yap-family", "default");
  expect(page()).toBe("spiderman light");
  pass(50);
  expect(page()).toBe("default light");
});

it.each(["miku-light", "spiderman-dark", "spiderman-light"] as const)(
  "lets no colour ease in on a held change to %s",
  (id) => {
    // Styles whose timers went with an earlier test's clock.
    document.head.replaceChildren();
    const { pick } = open(DARK);
    pick("miku-dark");
    pass(1);
    pick(id);
    // Reading a value while transitions are off is what applies the colours.
    const read: string[] = [];
    const off = () => /transition:none/.test(document.head.textContent!);
    vi.stubGlobal("getComputedStyle", () => ({
      get color() {
        read.push(`${page()} ${off()}`);
        return "";
      },
    }));
    pass(LOOK_GAP_MS - 2);
    expect(read).toEqual([]);
    pass(2);
    const { family, mode } = lookOf(id);
    expect(read).toEqual([`${family} ${mode} true`]);
    expect(off()).toBe(false);
  },
);

it("shows the last choice after closing inside the wait, and stops the timer", () => {
  const { pick, unmount } = open(DARK);
  pick("miku-dark");
  pick("spiderman-light");
  unmount();
  pass(1);
  expect(vi.getTimerCount()).toBe(0);
  open({});
  expect(page()).toBe("spiderman light");
});

it("takes the stored choice on the server's page, and is in charge right after", () => {
  const seen: ReturnType<typeof useBoth>[] = [];
  const now = () => seen.at(-1)!;
  function Probe() {
    seen.push(useBoth());
    return null;
  }
  const app = (
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  );
  const html = renderToString(app);
  expect(seen.map((one) => one.forced)).toEqual([undefined]);

  // The device is dark, the stored choice is light.
  localStorage.setItem("yap-mode", "light");
  localStorage.setItem("yap-family", "miku");
  const place = document.body.appendChild(document.createElement("div"));
  place.innerHTML = html;
  new Function(themeBootScript())();
  new Function(place.querySelector("script")!.text)();
  expect(page()).toBe("miku light");

  seen.length = 0;
  drawn = [];
  const writes = familyWrites();
  let mounted: Root | undefined;
  act(() => void (mounted = hydrateRoot(place, app)));
  expect(seen[0]!.forced).toBeUndefined();
  expect(now().forced).toBe("light");
  expect(drawn).toEqual(["miku light"]);
  expect(writes()).toBe(0);
  expect(page()).toBe("miku light");

  // No wait after a load. The next change is held, the device's own too.
  act(() => now().setLook(lookOf("dark")));
  expect(page()).toBe("default dark");
  act(() => now().setLook(lookOf("system")));
  setDevice("light");
  expect(page()).toBe("default dark");
  act(() => mounted!.unmount());
});

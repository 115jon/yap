// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider as NextThemesProvider } from "next-themes";

import { ThemeProvider, useThemeLook } from "@/components/theme-provider";
import { ThemeMark } from "@/components/ui/theme-slots";
import {
  lookOf,
  THEME_ATTRIBUTES,
  type AppTheme,
} from "@/lib/theme-preferences";
import { themeBootScript } from "@/lib/theme-boot";

const root = document.documentElement;

function open(stored: Record<string, string>) {
  for (const [key, value] of Object.entries(stored))
    localStorage.setItem(key, value);
  new Function(themeBootScript())();
  const { result } = renderHook(() => useThemeLook(), {
    wrapper: ({ children }) => (
      <ThemeProvider>
        <ThemeMark />
        {children}
      </ThemeProvider>
    ),
  });
  return (id: AppTheme) => act(() => result.current.setLook(lookOf(id)));
}

const shown = () =>
  `${root.dataset.themeFamily ?? "default"} ${root.className}`;
const mark = () => document.querySelector("img")?.getAttribute("src") ?? null;

/** Another tab's write, then its storage event here. */
function otherTab(key: string, newValue: string) {
  localStorage.setItem(key, newValue);
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key,
        newValue,
        storageArea: localStorage,
      }),
    );
  });
}

function clean() {
  cleanup();
  localStorage.clear();
  root.className = "";
  root.removeAttribute("style");
  root.removeAttribute("data-theme-family");
}
beforeEach(() => {
  clean();
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  // Every change comes long after the last one: the wait has its own tests.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
});
afterEach(() => {
  clean();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("theme family and mode", () => {
  it("shows all six looks, their mark and their colour scheme", () => {
    const pick = open({});
    for (const id of [
      "dark",
      "light",
      "miku-dark",
      "miku-light",
      "spiderman-dark",
      "spiderman-light",
    ] as const) {
      const look = lookOf(id);
      pick(id);
      expect(shown()).toBe(`${look.family} ${look.mode}`);
      expect(root.style.colorScheme).toBe(look.mode);
      expect(mark()).toBe(
        look.family === "default" ? null : `/icons/home-${id}.svg`,
      );
    }
  });

  it("changes family and mode together", () => {
    open({ "yap-mode": "light", "yap-family": "default" })("miku-dark");
    expect(shown()).toBe("miku dark");
    expect(localStorage.getItem("yap-family")).toBe("miku");
    expect(localStorage.getItem("yap-mode")).toBe("dark");
    expect(localStorage.getItem("theme")).toBeNull();
  });

  it.each([
    ["family first", ["yap-family", "yap-mode"]],
    ["mode first", ["yap-mode", "yap-family"]],
  ] as const)(
    "follows another tab, %s, and writes nothing back",
    (_name, keys) => {
      open({ "yap-mode": "light", "yap-family": "default" });
      const next = {
        "yap-family": "spiderman",
        "yap-mode": "dark",
      };
      const write = vi.spyOn(Storage.prototype, "setItem");
      for (const key of keys) otherTab(key, next[key]);
      expect(write).toHaveBeenCalledTimes(2);
      write.mockRestore();
      expect(shown()).toBe("spiderman dark");
    },
  );

  it("ignores a tab of an earlier version, and leaves its key alone", () => {
    open({ theme: "miku-dark" })("spiderman-light");
    expect(localStorage.getItem("theme")).toBe("miku-dark");
    otherTab("theme", "dark");
    expect(shown()).toBe("spiderman light");
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("changes looks for this page when storage is blocked", () => {
    const pick = open({});
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    pick("miku-light");
    write.mockRestore();
    expect(shown()).toBe("miku light");
  });

  it("tells what watches <html> about a change of family alone", async () => {
    const pick = open({ "yap-mode": "dark", "yap-family": "miku" });
    const seen = vi.fn();
    const observer = new MutationObserver(seen);
    observer.observe(root, {
      attributes: true,
      attributeFilter: THEME_ATTRIBUTES,
    });
    pick("dark");
    await Promise.resolve();
    observer.disconnect();
    expect(seen).toHaveBeenCalled();
    expect(root.hasAttribute("data-theme-family")).toBe(false);
  });
});

it.each([
  ["sunhat", "light"],
  ["sunhat", "dark"],
  ["charge", "light"],
  ["charge", "dark"],
  ["ribbon", "light"],
  ["ribbon", "dark"],
  ["wizard", "light"],
  ["wizard", "dark"],
])("shows the mark of %s in %s", (family, mode) => {
  open({ "yap-mode": mode, "yap-family": family });
  expect(shown()).toBe(`${family} ${mode}`);
  expect(mark()).toBe(`/icons/home-${family}-${mode}.svg`);
});

it.each([
  ["miku-dark", "/icons/home-miku-dark.svg"],
  ["miku-light", "/icons/home-miku-light.svg"],
  ["spiderman-dark", "/icons/home-spiderman-dark.svg"],
  ["spiderman-light", "/icons/home-spiderman-light.svg"],
  ["dark", null],
  ["light", null],
])("the admin console's own %s keeps its mark", (id, src) => {
  render(
    <NextThemesProvider attribute="class" forcedTheme={id} defaultTheme={id}>
      <ThemeMark />
    </NextThemesProvider>,
  );
  expect(mark()).toBe(src);
});

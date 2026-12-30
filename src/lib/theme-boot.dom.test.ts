// @vitest-environment jsdom

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "@/components/theme-provider";
import { themeBootScript } from "@/lib/theme-boot";

const root = document.documentElement;
vi.stubGlobal("matchMedia", () => ({ matches: false }));
/** next-themes' own script, as the server renders it into the body. */
const NEXT_THEMES = /<script[^>]*>([\s\S]*?)<\/script>/.exec(
  renderToString(createElement(ThemeProvider, null, "x")),
)![1]!;

const BLOCKED = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

/** Runs both scripts as the page does and says what <html> shows. */
function paint(
  stored: Record<string, string>,
  device: "light" | "dark",
  storage?: Pick<Storage, "getItem" | "setItem">,
) {
  localStorage.clear();
  for (const [key, value] of Object.entries(stored))
    localStorage.setItem(key, value);
  vi.stubGlobal("matchMedia", () => ({ matches: device === "dark" }));
  const run = (code: string) =>
    new Function("localStorage", "matchMedia", code)(
      storage ?? localStorage,
      window.matchMedia,
    );
  run(themeBootScript());
  const early = root.className;
  run(NEXT_THEMES);
  return {
    early,
    shown: [root.dataset.themeFamily, root.className].filter(Boolean).join(" "),
    scheme: root.style.colorScheme,
    mode: localStorage.getItem("yap-mode"),
    family: localStorage.getItem("yap-family"),
    old: localStorage.getItem("theme"),
  };
}

function clean() {
  localStorage.clear();
  root.className = "";
  root.removeAttribute("style");
  root.removeAttribute("data-theme-family");
}
beforeEach(clean);
afterEach(() => {
  clean();
  vi.unstubAllGlobals();
});

describe.each(["light", "dark"] as const)("on a %s device", (device) => {
  it.each([
    ["light", "light", "default", "light"],
    ["dark", "dark", "default", "dark"],
    ["system", device, "default", "system"],
    ["miku-light", "miku light", "miku", "light"],
    ["miku-dark", "miku dark", "miku", "dark"],
    ["spiderman-light", "spiderman light", "spiderman", "light"],
    ["spiderman-dark", "spiderman dark", "spiderman", "dark"],
    ["miku-system", device, "default", "system"],
    ["someday-dark", device, "default", "system"],
    ["", device, "default", "system"],
  ])(
    "takes the old choice %j over once, unchanged",
    (old, shown, family, mode) => {
      const first = paint({ theme: old }, device);
      expect(first).toMatchObject({ shown, family, mode, old });
      expect(first.early).toBe(shown.split(" ").at(-1));
    },
  );

  it("follows the device when nothing is stored", () => {
    expect(paint({}, device)).toMatchObject({ shown: device, old: null });
  });

  it("keeps the new choice over a later old one", () => {
    const stored = {
      "yap-mode": "dark",
      "yap-family": "miku",
      theme: "spiderman-light",
    };
    expect(paint(stored, device)).toMatchObject({
      shown: "miku dark",
      scheme: "dark",
      old: "spiderman-light",
    });
  });

  it.each(["miku", "sunhat", "charge", "ribbon", "wizard"])(
    "follows the device within %s",
    (family) => {
      expect(
        paint({ "yap-mode": "system", "yap-family": family }, device).shown,
      ).toBe(`${family} ${device}`);
    },
  );

  it.each(["", "null", "miku-dark", "Dark"])(
    "replaces a broken stored mode %j",
    (broken) => {
      expect(
        paint({ "yap-mode": broken, theme: "miku-light" }, device),
      ).toMatchObject({ shown: "miku light", mode: "light", family: "miku" });
    },
  );

  it("shows the default colours for a family it does not know, and keeps it", () => {
    expect(
      paint({ "yap-mode": "dark", "yap-family": "someday" }, device),
    ).toMatchObject({ shown: "dark", family: "someday" });
  });

  it("still sets a scheme when storage is blocked", () => {
    expect(paint({}, device, BLOCKED).shown).toBe(device);
  });
});

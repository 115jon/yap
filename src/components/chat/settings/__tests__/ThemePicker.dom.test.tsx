// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import CommandMenu from "@/components/CommandMenu";
import ThemePreferenceBootstrap from "@/components/ThemePreferenceBootstrap";
import { ThemeProvider } from "@/components/theme-provider";
import { themeBootScript } from "@/lib/theme-boot";
import {
  APP_THEMES,
  lookOf,
  THEME_FAMILIES,
  THEMES,
  themeIdOf,
  type ThemeLook,
} from "@/lib/theme-preferences";
import { useChatStore } from "@/stores/chat-store";
import { resetThemeWriteQueueForTests } from "@/stores/theme-write-queue";
import ThemePreviewSidebar from "../../ThemePreviewSidebar";
import { searchSettings, type SettingsEnvironment } from "../schema";
import { ThemePicker } from "../ThemePicker";

const { apiPatch } = vi.hoisted(() => ({ apiPatch: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiPatch,
}));

// cmdk measures its list and scrolls the active item into view.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

type Scheme = "light" | "dark";
const root = document.documentElement;
const initialActions = useChatStore.getState().actions;
const session = { signal: new AbortController().signal };
const shown = () =>
  `${root.dataset.themeFamily ?? "default"} ${root.className}`;
const sent = () => apiPatch.mock.calls.map((call) => call[1]);

let device: Scheme;
let listeners: Set<(event: { matches: boolean }) => void>;
function setDevice(next: Scheme) {
  device = next;
  act(() =>
    listeners.forEach((listener) => listener({ matches: next === "dark" })),
  );
}

/** The picker as a signed-in user with this stored look sees it. */
function open(
  look: ThemeLook,
  on: Scheme,
  { sync = true, ui = <ThemePicker /> } = {},
) {
  device = on;
  localStorage.setItem("yap-mode", look.mode);
  localStorage.setItem("yap-family", look.family);
  new Function(themeBootScript())();
  useChatStore.setState({
    user: {
      id: "me",
      username: "me",
      theme_preference: sync ? themeIdOf(look, on) : null,
      theme_family: sync ? look.family : null,
      theme_mode: sync ? look.mode : null,
      theme_sync_enabled: sync,
    },
    actions: {
      ...initialActions,
      getVerifiedBootstrapSession: () => session as never,
      loadCurrentUser: vi.fn(),
    },
  });
  render(<ThemeProvider>{ui}</ThemeProvider>);
  return userEvent.setup();
}
const card = (family: keyof typeof THEMES) =>
  screen.getByRole("radio", {
    name: `${THEMES[family].name}, ${THEMES[family].description} theme`,
  });
const mode = (name: string) => screen.getByRole("radio", { name });

function clean() {
  cleanup();
  localStorage.clear();
  root.className = "";
  root.removeAttribute("style");
  root.removeAttribute("data-theme-family");
}
beforeEach(() => {
  clean();
  apiPatch.mockReset().mockResolvedValue({ user: {} });
  // Every change comes long after the last one: the wait has its own tests.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
  listeners = new Set();
  const listen = (_: unknown, listener: never) => void listeners.add(listener);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches() {
      return query.includes("dark") && device === "dark";
    },
    addEventListener: listen,
    removeEventListener: () => undefined,
    addListener: (listener: never) =>
      void (query.includes("dark") && listeners.add(listener)),
    removeListener: (listener: never) => void listeners.delete(listener),
  }));
});
afterEach(() => {
  clean();
  vi.restoreAllMocks();
  resetThemeWriteQueueForTests();
  useChatStore.setState({ user: null, actions: initialActions });
  vi.unstubAllGlobals();
});

it.each([
  ["dark", "light"],
  ["light", "dark"],
] as const)(
  "%s to System on a %s device saves the device's own scheme",
  async (from, on) => {
    // The device changes while a fixed mode is chosen.
    const user = open({ family: "miku", mode: from }, from);
    setDevice(on);
    expect(shown()).toBe(`miku ${from}`);
    await user.click(mode("System"));
    expect(shown()).toBe(`miku ${on}`);
    expect(sent()).toEqual([
      {
        themePreference: `miku-${on}`,
        themeSyncEnabled: true,
        themeFamily: "miku",
        themeMode: "system",
      },
    ]);
  },
);

it.each(APP_THEMES)(
  "reaches the old choice %s, one write a pick",
  async (id) => {
    const wanted = lookOf(id);
    const start = {
      family: wanted.family === "miku" ? "default" : "miku",
      mode: wanted.mode === "dark" ? "light" : "dark",
    } as const;
    const user = open(start, "light");
    await user.click(card(wanted.family));
    await user.click(
      mode(
        id.endsWith("system")
          ? "System"
          : wanted.mode === "dark"
            ? "Dark"
            : "Light",
      ),
    );
    const write = (look: ReturnType<typeof lookOf>) => ({
      themePreference: themeIdOf(look, "light"),
      themeSyncEnabled: true,
      themeFamily: look.family,
      themeMode: look.mode,
    });
    // The theme alone keeps the mode; then the mode alone keeps the theme.
    expect(sent()).toEqual([
      write({ family: wanted.family, mode: start.mode }),
      write(wanted),
    ]);
    expect(sent().at(-1).themePreference).toBe(id);
    expect(shown()).toBe(
      `${wanted.family} ${wanted.mode === "system" ? "light" : wanted.mode}`,
    );
  },
);

it("names the device's scheme at once while the page still waits", async () => {
  const user = open({ family: "default", mode: "dark" }, "dark");
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now);
  await user.click(mode("Light"));
  await user.click(mode("System"));
  expect(shown()).toBe("default light");
  expect(screen.getByText("Follows this device. It’s dark now.")).toBeTruthy();
});

it("follows the device in System and writes nothing, nor with sync off", async () => {
  const ui = (
    <>
      <ThemePreferenceBootstrap />
      <ThemePicker />
    </>
  );
  open({ family: "miku", mode: "system" }, "light", { ui });
  expect(screen.getByText("Follows this device. It’s light now.")).toBeTruthy();
  setDevice("dark");
  expect(shown()).toBe("miku dark");
  expect(screen.getByText("Follows this device. It’s dark now.")).toBeTruthy();
  expect(apiPatch).not.toHaveBeenCalled();
  cleanup();
  const user = open({ family: "miku", mode: "system" }, "dark", {
    sync: false,
    ui,
  });
  await user.click(card("spiderman"));
  await user.click(mode("Light"));
  expect(shown()).toBe("spiderman light");
  expect(apiPatch).not.toHaveBeenCalled();
});

it("is two groups with one tab stop each; an arrow picks once", async () => {
  const user = open({ family: "default", mode: "dark" }, "dark");
  const modes = screen.getByRole("radiogroup", { name: "Light or dark" });
  expect(modes).toHaveAccessibleDescription("Always dark.");
  const themes = screen.getByRole("radiogroup", { name: "Theme" });
  expect(
    within(themes)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual([
    "Yappy, plain dog theme",
    "Yappy 39, singer theme",
    "Web Yapper, web mask theme",
  ]);
  expect(screen.queryByRole("img")).toBeNull();
  await user.tab();
  expect(mode("Dark")).toHaveFocus();
  await user.tab();
  expect(card("default")).toHaveFocus();
  await user.keyboard("{ArrowRight}");
  expect(card("miku")).toHaveFocus();
  expect(card("miku")).toBeChecked();
  expect(card("default")).not.toBeChecked();
  expect(apiPatch).toHaveBeenCalledTimes(1);
  await user.tab();
  expect(document.body).toHaveFocus();
});

it("gives every card its own theme's colours on any page", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(
    resolve(__dirname, "../../../../styles/tokens.css"),
    "utf8",
  );
  document.head.appendChild(style);
  const names = ["ply-0", "ply-2", "primary-fill", "brand", "brand-2"];
  const colours = (element: Element) =>
    names.map((name) =>
      getComputedStyle(element).getPropertyValue(`--t-${name}`).trim(),
    );
  const pages = THEME_FAMILIES.flatMap((family) =>
    (["light", "dark"] as const).map((scheme) => ({ family, mode: scheme })),
  );
  const own = new Map<string, string[]>();
  for (const look of pages) {
    open(look, "light", { sync: false });
    own.set(`${look.family} ${look.mode}`, colours(root));
    clean();
  }
  expect(new Set([...own.values()].map(String)).size).toBe(6);
  for (const look of pages) {
    open(look, "light", { sync: false });
    const cards = document.querySelectorAll("[data-slot=theme-card]");
    expect([...cards].map(colours)).toEqual(
      THEME_FAMILIES.map((family) => own.get(`${family} ${look.mode}`)),
    );
    clean();
  }
  style.remove();
});

it.each(["sheet", "drawer"] as const)(
  "the preview %s shows the current mode and saves a pick",
  async (forceMode) => {
    const user = open({ family: "miku", mode: "system" }, "light", {
      ui: (
        <ThemePreviewSidebar
          open
          onBackToSettings={() => undefined}
          forceMode={forceMode}
        />
      ),
    });
    expect(mode("System")).toBeChecked();
    expect(card("miku")).toBeChecked();
    await user.click(card("spiderman"));
    expect(sent()).toEqual([
      {
        themePreference: "spiderman-light",
        themeSyncEnabled: true,
        themeFamily: "spiderman",
        themeMode: "system",
      },
    ]);
  },
);

it.each([
  ...THEME_FAMILIES.flatMap((family) => [
    [family, "dark", "light", "light"] as const,
    [family, "light", "dark", "dark"] as const,
  ]),
  ["miku", "system", "light", "dark"] as const,
  ["miku", "system", "dark", "light"] as const,
])(
  "the command menu flips %s, %s, on a %s device to %s",
  async (family, from, on, to) => {
    const user = open({ family, mode: from }, on, { ui: <CommandMenu /> });
    act(() => void window.dispatchEvent(new CustomEvent("open-command-menu")));
    await user.click(
      screen.getByRole("option", { name: new RegExp(`Switch to ${to} mode`) }),
    );
    expect(shown()).toBe(`${family} ${to}`);
    expect(sent()).toEqual([
      {
        themePreference: themeIdOf({ family, mode: to }, to),
        themeSyncEnabled: true,
        themeFamily: family,
        themeMode: to,
      },
    ]);
  },
);

it.each(
  "dark,light,midnight,miku,spider,spider-man,spiderman,system,colors,yappy,yappy 39,web yapper,plain dog,singer,web mask".split(
    ",",
  ),
)("settings search finds the theme by %s", (words) => {
  const rows = searchSettings(words, {} as SettingsEnvironment);
  expect(rows.map((hit) => hit.row.id)).toContain("theme");
});

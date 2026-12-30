// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import CommandMenu from "@/components/CommandMenu";
import ThemePreferenceBootstrap from "@/components/ThemePreferenceBootstrap";
import { LOOK_GAP_MS, ThemeProvider } from "@/components/theme-provider";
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
  vi.useRealTimers();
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

/** A clock that stands still; pass() moves it, and the wait with it. */
function holdClock() {
  vi.useFakeTimers();
  return (ms: number) => act(() => void vi.advanceTimersByTime(ms));
}
const press = (key: string, repeat = false) =>
  fireEvent.keyDown(document.activeElement!, { key, repeat });
const lit = (group: string) =>
  within(screen.getByRole("radiogroup", { name: group }))
    .getAllByRole("radio")
    .filter((radio) =>
      group === "Theme"
        ? radio.querySelector(".outline-ink-1")
        : radio.classList.contains("bg-primary-fill"),
    )
    .map((radio) => radio.getAttribute("aria-label") ?? radio.textContent);
/** Everything the picker draws about the choice, and the page. */
const drawn = () => {
  const [name, line] = document.querySelectorAll("p");
  const cards = screen.getByRole("radiogroup", { name: "Theme" });
  const checks = [...cards.querySelectorAll(".bg-primary-fill")];
  return [
    shown(),
    name!.textContent,
    line!.textContent,
    lit("Light or dark").join(),
    lit("Theme").join(),
    checks.map((check) => check.closest("button")!.ariaLabel).join(),
    [...cards.querySelectorAll(".font-semibold")]
      .map((label) => label.textContent)
      .join(),
  ].join(" | ");
};
const picture = (family: keyof typeof THEMES, is: Scheme, line: string) => {
  const { name, description } = THEMES[family];
  const label = `${name}, ${description} theme`;
  const on = line.startsWith("Follows")
    ? "System"
    : is === "dark"
      ? "Dark"
      : "Light";
  return [`${family} ${is}`, name, line, on, label, label, name].join(" | ");
};

it("takes two quick arrows on Light / Dark / System two steps, drawn with the page", () => {
  open({ family: "default", mode: "light" }, "dark");
  const pass = holdClock();
  mode("Light").focus();
  press("ArrowRight");
  expect(drawn()).toBe(picture("default", "dark", "Always dark."));
  pass(100);
  press("ArrowRight");
  expect(mode("System")).toBeChecked();
  expect(mode("System")).toHaveFocus();
  expect(mode("System").tabIndex).toBe(0);
  expect(mode("Dark").tabIndex).toBe(-1);
  expect(localStorage.getItem("yap-mode")).toBe("system");
  expect(sent().map((write) => write.themeMode)).toEqual(["dark", "system"]);
  expect(drawn()).toBe(picture("default", "dark", "Always dark."));
  pass(100);
  press("ArrowRight");
  expect(mode("Light")).toHaveFocus();
  pass(LOOK_GAP_MS - 201);
  expect(drawn()).toBe(picture("default", "dark", "Always dark."));
  pass(1);
  expect(drawn()).toBe(picture("default", "light", "Always light."));
});

it("takes two quick arrows on the cards two steps, and scrolls with the page", () => {
  open({ family: "default", mode: "dark" }, "dark");
  const pass = holdClock();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  const scrolled = () => scroll.mock.contexts.splice(0);
  card("default").focus();
  focus.mockClear();
  press("ArrowRight");
  expect(drawn()).toBe(picture("sunhat", "dark", "Always dark."));
  expect(scrolled()).toEqual([card("sunhat")]);
  pass(100);
  press("ArrowRight");
  expect(card("charge")).toBeChecked();
  expect(card("charge")).toHaveFocus();
  expect(card("charge").tabIndex).toBe(0);
  expect(card("sunhat").tabIndex).toBe(-1);
  expect(localStorage.getItem("yap-family")).toBe("charge");
  expect(sent().map((write) => write.themeFamily)).toEqual([
    "sunhat",
    "charge",
  ]);
  expect(focus.mock.calls).toEqual([
    [expect.objectContaining({ preventScroll: true })],
    [expect.objectContaining({ preventScroll: true })],
  ]);
  pass(LOOK_GAP_MS - 101);
  expect(drawn()).toBe(picture("sunhat", "dark", "Always dark."));
  expect(scrolled()).toEqual([]);
  pass(1);
  expect(drawn()).toBe(picture("charge", "dark", "Always dark."));
  expect(scrolled()).toEqual([card("charge")]);
});

it.each(["cards", "modes"])(
  "a held arrow moves one step per 250ms on the %s and stops when released",
  (where) => {
    open({ family: "default", mode: "light" }, "dark");
    const pass = holdClock();
    const start = where === "cards" ? card("default") : mode("Light");
    const radios = within(start.parentElement!).getAllByRole("radio");
    const at = () => radios.findIndex((radio) => radio.ariaChecked === "true");
    start.focus();
    const steps: number[] = [];
    expect(press("ArrowRight")).toBe(false);
    for (let ms = 0; ms < 1000; ms += 50) {
      steps.push(at());
      pass(50);
      // Prevented too, or the settings page would scroll.
      expect(press("ArrowRight", true)).toBe(false);
    }
    const five = (index: number) => Array<number>(5).fill(index);
    const count = radios.length;
    expect(steps).toEqual(
      [five(1), five(2), five(3 % count), five(4 % count)].flat(),
    );
    const last = at();
    pass(1000);
    expect(at()).toBe(last);
    // Separate presses all count, right after a held one too.
    press("ArrowRight");
    press("ArrowRight");
    expect(at()).toBe((last + 2) % count);
    // Only arrows are limited: a held Tab goes on.
    expect(press("Tab", true)).toBe(true);
  },
);

it("scrolls for an arrow key only", () => {
  open({ family: "default", mode: "dark" }, "dark");
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  const otherTab = (newValue: string) =>
    act(
      () =>
        void window.dispatchEvent(
          new StorageEvent("storage", { key: "yap-family", newValue }),
        ),
    );
  card("miku").focus();
  fireEvent.click(card("miku"));
  expect(drawn()).toBe(picture("miku", "dark", "Always dark."));
  otherTab("spiderman");
  expect(scroll).not.toHaveBeenCalled();
  // Onto the card another tab picked: nothing else changes.
  expect(card("miku")).toHaveFocus();
  press("ArrowRight");
  expect(card("spiderman")).toHaveFocus();
  expect(scroll.mock.contexts).toEqual([card("spiderman")]);
  otherTab("miku");
  expect(scroll).toHaveBeenCalledOnce();
  // An arrow's scroll is spent once its look is shown.
  press("ArrowRight");
  expect(card("default")).toHaveFocus();
  expect(scroll).toHaveBeenCalledTimes(2);
  otherTab("miku");
  expect(card("miku")).toBeChecked();
  expect(scroll).toHaveBeenCalledTimes(2);
});

it("keeps the focus ring on the card and the mode still drawn as chosen", () => {
  const css = readFileSync(
    resolve(__dirname, "../../../../styles.css"),
    "utf8",
  );
  const [, hide, show] = css.match(
    /(\[aria-checked[^{]*):focus-visible \{\s*outline: none;\s*\}\s*([^{]*) \{\s*outline: 2px solid var\(--focus\);/,
  )!;
  open({ family: "default", mode: "light" }, "dark");
  holdClock();
  for (const [start, name] of [
    [mode("Light"), "Dark System"],
    [card("default"), "sunhat charge"],
  ] as const) {
    const [drawnOn, chosen] = name.split(" ");
    const of = (id: string) =>
      start === card("default") ? card(id as "charge") : mode(id);
    start.focus();
    if (start !== mode("Light")) act(() => void vi.advanceTimersByTime(500));
    press("ArrowRight");
    expect(document.querySelector(hide!)).toBeNull();
    press("ArrowRight");
    expect(document.querySelectorAll(hide!)).toHaveLength(1);
    expect(document.querySelector(hide!)).toBe(of(chosen!));
    const ring = show!.replace(":focus-visible", ":focus");
    expect(document.querySelector(ring)).toBe(of(drawnOn!));
    const frame = [...of(drawnOn!).children].find((child) =>
      child.classList.contains("outline-ink-1"),
    );
    if (start === card("default"))
      expect(frame!.className).toContain(
        `[${ring
          .replaceAll('"', "")
          .replace(/\s*([>])\s*/g, "$1")
          .replace(":focus)", ":focus-visible)")}>&]`,
      );
    act(() => void vi.advanceTimersByTime(500));
    expect(document.querySelector(hide!)).toBeNull();
  }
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

it("loads every card's mark for light and dark at once", () => {
  open({ family: "default", mode: "dark" }, "dark");
  const marks = (family: keyof typeof THEMES) => [
    ...card(family).querySelectorAll<HTMLImageElement>('img[src$=".svg"]'),
  ];
  for (const family of THEME_FAMILIES) {
    const name = family === "default" ? "" : `${family}-`;
    expect(
      marks(family).map((mark) => [
        mark.getAttribute("src"),
        mark.classList.contains("hidden"),
      ]),
    ).toEqual([
      [`/icons/home-${name}light.svg`, true],
      [`/icons/home-${name}dark.svg`, false],
    ]);
  }
  const before = THEME_FAMILIES.map(marks);
  fireEvent.click(mode("Light"));
  // The same elements, so nothing is fetched or waited for.
  THEME_FAMILIES.forEach((family, i) =>
    marks(family).forEach((mark, j) => expect(mark).toBe(before[i]![j])),
  );
  expect(
    marks("sunhat").map((mark) => mark.className.includes("hidden")),
  ).toEqual([false, true]);
});

it("changes between a theme with old ids and one without, on a device in System", async () => {
  const user = open({ family: "sunhat", mode: "system" }, "dark");
  const write = (themeFamily: string, themePreference: string) => ({
    themePreference,
    themeSyncEnabled: true,
    themeFamily,
    themeMode: "system",
  });
  expect(shown()).toBe("sunhat dark");
  setDevice("light");
  expect(shown()).toBe("sunhat light");
  expect(sent()).toEqual([]);
  await user.click(card("miku"));
  expect(shown()).toBe("miku light");
  await user.click(card("sunhat"));
  expect(shown()).toBe("sunhat light");
  expect(sent()).toEqual([
    write("miku", "miku-light"),
    write("sunhat", "system"),
  ]);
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
    "Straw Hat Yap, sun hat theme",
    "Over 9000, spiky hair theme",
    "Bow Wow, bow tie theme",
    "Yapracadabra, wizard theme",
    "Yappy 39, singer theme",
    "Web Yapper, web mask theme",
  ]);
  expect(screen.queryByRole("img")).toBeNull();
  await user.tab();
  expect(mode("Dark")).toHaveFocus();
  await user.tab();
  expect(card("default")).toHaveFocus();
  await user.keyboard("{ArrowRight}");
  expect(card("sunhat")).toHaveFocus();
  expect(card("sunhat")).toBeChecked();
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
  expect(new Set([...own.values()].map(String)).size).toBe(
    2 * THEME_FAMILIES.length,
  );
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
  "dark,light,midnight,miku,spider,spider-man,spiderman,system,colors,yappy,yappy 39,web yapper,plain dog,singer,web mask,straw hat,sunhat,sun hat,over 9000,spiky hair,charge,bow wow,bow tie,ribbon,yapracadabra,wizard".split(
    ",",
  ),
)("settings search finds the theme by %s", (words) => {
  const rows = searchSettings(words, {} as SettingsEnvironment);
  expect(rows.map((hit) => hit.row.id)).toContain("theme");
});

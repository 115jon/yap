// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThemeFamily, ThemeLook } from "@/lib/theme-preferences";
import * as homeMoves from "../../home-moves";
import { ThemePicker } from "../ThemePicker";

const pick = vi.fn<(look: ThemeLook) => void>();
let scheme: "light" | "dark";
let reduced: boolean;
vi.mock("../../useAppearanceTheme", () => ({
  useAppearanceTheme: () => {
    const [look, setLook] = useState<ThemeLook>({
      family: "default",
      mode: "dark",
    });
    return {
      look,
      scheme,
      setAppearanceTheme: async (next: ThemeLook) => {
        pick(next);
        setLook(next);
      },
    };
  },
}));

const shownFamily = vi.hoisted(() => ({ current: null as string | null }));
vi.mock("@/components/theme-provider", async (original) => {
  const real = await original<typeof import("@/components/theme-provider")>();
  return {
    ...real,
    useShownLook: () => {
      const shown = real.useShownLook();
      return shownFamily.current
        ? { ...shown, family: shownFamily.current as ThemeFamily }
        : shown;
    },
  };
});

const NAMES = {
  default: "Yappy, ",
  sunhat: "Straw Hat Yap",
  charge: "Over 9000",
  ribbon: "Bow Wow",
  wizard: "Yapracadabra",
  miku: "Yappy 39",
  spiderman: "Web Yapper",
};
const card = (family: ThemeFamily) =>
  screen.getByRole("radio", { name: new RegExp(`^${NAMES[family]}`) });
const strip = (family: ThemeFamily) =>
  card(family).querySelector<HTMLElement>("[data-slot=home-moves]");
const image = (family: ThemeFamily) => strip(family)!.querySelector("img")!;
const moving = () =>
  (Object.keys(NAMES) as ThemeFamily[]).filter(
    (family) =>
      strip(family) && !strip(family)!.classList.contains("invisible"),
  );
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const last = () => pick.mock.lastCall?.[0].family;
function open({ load = true } = {}) {
  const view = render(<ThemePicker />);
  if (load) loadAll();
  return view;
}
const loadAll = () =>
  (Object.keys(NAMES) as ThemeFamily[]).forEach((id) =>
    fireEvent.load(image(id)),
  );

beforeEach(() => {
  vi.useFakeTimers();
  pick.mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  scheme = "dark";
  reduced = false;
  shownFamily.current = null;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("changes the theme before anything of the player, and when it fails", () => {
  const order: string[] = [];
  pick.mockImplementation(({ family }) => order.push(family));
  vi.spyOn(homeMoves, "createHomePlayer").mockReturnValue({
    stop: () => {},
    wears: () => {},
    hover: () => {},
    leave: () => {},
    press: () => {
      order.push("player");
      throw new Error("player");
    },
  });
  // React reports what a handler throws to the window.
  const quiet = (event: ErrorEvent) => event.preventDefault();
  window.addEventListener("error", quiet);
  open();
  fireEvent.click(card("miku"));
  window.removeEventListener("error", quiet);
  expect(order).toEqual(["miku", "player"]);
  expect(card("miku")).toBeChecked();
});

it("changes the theme and stays still when the pictures fail or are late", () => {
  open({ load: false });
  fireEvent.error(image("miku"));
  fireEvent.click(card("miku"));
  expect(last()).toBe("miku");
  wait(100);
  loadAll();
  wait(1000);
  expect(moving()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it("lets the pressed card yap once, also the one already chosen", () => {
  open();
  for (const family of ["miku", "miku", "default"] as const) {
    fireEvent.pointerDown(card(family));
    fireEvent.click(card(family));
    expect(moving()).toEqual([family]);
    wait(409);
    expect(moving()).toEqual([family]);
    wait(1);
    expect(moving()).toEqual([]);
    wait(250);
    expect(vi.getTimerCount()).toBe(0);
  }
});

it("moves one card at a time; a pick in between only changes the theme", () => {
  open();
  fireEvent.click(card("miku"));
  wait(100);
  fireEvent.click(card("spiderman"));
  expect(card("spiderman")).toBeChecked();
  expect(moving()).toEqual(["miku"]);
  expect(vi.getTimerCount()).toBe(1);
  wait(400);
  fireEvent.click(card("default"));
  expect(card("default")).toBeChecked();
  wait(2000);
  expect(moving()).toEqual([]);
  fireEvent.click(card("spiderman"));
  expect(moving()).toEqual(["spiderman"]);
});

it("never plays a special or the bone", () => {
  open();
  for (let i = 0; i < 12; i++) {
    fireEvent.click(card("miku"));
    expect(moving()).toEqual(["miku"]);
    wait(660);
    expect(moving()).toEqual([]);
  }
});

it("picks silently with the arrow keys, Home and End", () => {
  open();
  card("default").focus();
  for (const [key, family] of [
    ["ArrowRight", "sunhat"],
    ["ArrowDown", "charge"],
    ["Home", "default"],
    ["End", "spiderman"],
    ["ArrowLeft", "miku"],
  ] as const) {
    fireEvent.keyDown(document.activeElement!, { key });
    expect(last()).toBe(family);
    expect(moving()).toEqual([]);
    fireEvent.keyUp(document.activeElement!, { key });
  }
});

it("yaps for Enter, which clicks on the way down, and Space, on the way up", () => {
  open();
  for (const key of ["Enter", " "]) {
    expect(fireEvent.keyDown(card("default"), { key })).toBe(true);
    if (key === " ") fireEvent.keyUp(card("default"), { key });
    fireEvent.click(card("default"));
    expect(moving()).toEqual(["default"]);
    if (key === "Enter") fireEvent.keyUp(card("default"), { key });
    wait(660);
  }
  expect(pick).toHaveBeenCalledTimes(2);
});

it("counts a held Enter as one press", () => {
  open();
  // As a browser does: the click follows a keydown nobody prevented.
  const enter = (repeat: boolean) => {
    if (fireEvent.keyDown(card("default"), { key: "Enter", repeat }))
      fireEvent.click(card("default"));
  };
  enter(false);
  expect(moving()).toEqual(["default"]);
  wait(660);
  enter(true);
  expect(moving()).toEqual([]);
  expect(pick).toHaveBeenCalledOnce();
  fireEvent.keyUp(card("default"), { key: "Enter" });
  enter(false);
  expect(moving()).toEqual(["default"]);
});

it("yaps for a screen reader's click, also after an arrow key", () => {
  open();
  card("default").focus();
  fireEvent.keyDown(card("default"), { key: "ArrowRight" });
  // Its click comes from script with no key and no pointer.
  act(() => card("miku").click());
  expect(moving()).toEqual(["miku"]);
});

it("drops the pictures of the other scheme and ends the move", () => {
  const { rerender } = open();
  const old = image("miku");
  fireEvent.click(card("miku"));
  scheme = "light";
  rerender(<ThemePicker />);
  expect(moving()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  fireEvent.load(old);
  fireEvent.click(card("miku"));
  expect(moving()).toEqual([]);
  expect(image("miku")).toHaveAttribute(
    "src",
    "/icons/home-moves-miku-light.png",
  );
  loadAll();
  expect(moving()).toEqual([]);
  fireEvent.click(card("miku"));
  expect(moving()).toEqual(["miku"]);
});

it("loads nothing and plays nothing under reduced motion", () => {
  reduced = true;
  // A picture is requested as soon as it has its address, also in a first
  // render that the next one takes back.
  const set = vi.spyOn(Element.prototype, "setAttribute");
  open({ load: false });
  expect(
    set.mock.calls.filter(([, value]) => /home-moves-/.test(value)),
  ).toEqual([]);
  expect(strip("miku")).toBeNull();
  fireEvent.click(card("miku"));
  expect(last()).toBe("miku");
  expect(vi.getTimerCount()).toBe(0);
});

it("leaves no timer and no listener when it closes during a move", () => {
  const remove = vi.spyOn(document, "removeEventListener");
  const { unmount } = open();
  fireEvent.click(card("miku"));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
});

it("stays still after two changes of light and dark within a second", () => {
  const { rerender } = open();
  for (const next of ["light", "dark"] as const) {
    scheme = next;
    rerender(<ThemePicker />);
    loadAll();
    wait(300);
  }
  fireEvent.click(card("miku"));
  expect(last()).toBe("miku");
  expect(moving()).toEqual([]);
  wait(400);
  fireEvent.click(card("miku"));
  expect(moving()).toEqual(["miku"]);
});

it("draws the large Yappy in the page's theme, not in a held choice", () => {
  // No provider here: the page stays in the default theme.
  const { container } = open();
  const large = container.querySelector("img")!;
  fireEvent.click(card("miku"));
  expect(card("miku")).toBeChecked();
  expect(large).toHaveAttribute("src", "/icons/home-dark.svg");
});

it("puts the plain Yappy in for a picture that fails", () => {
  const { container, rerender } = open();
  const marks = (family: ThemeFamily) =>
    [
      ...card(family).querySelectorAll<HTMLImageElement>(
        "img[src^='/icons/home-']:not([data-slot=home-moves] img)",
      ),
    ].map((img) => img.getAttribute("src"));
  const mikuMark = card("miku").querySelector("img[src$='miku-dark.svg']")!;
  fireEvent.error(mikuMark);
  expect(marks("miku")).toEqual([
    "/icons/home-miku-light.svg",
    "/icons/home-dark.svg",
  ]);
  expect(marks("spiderman")).toEqual([
    "/icons/home-spiderman-light.svg",
    "/icons/home-spiderman-dark.svg",
  ]);
  // The plain one can fail as well: then nothing, without a broken sign.
  fireEvent.error(card("miku").querySelector("img[src$='home-dark.svg']")!);
  expect(marks("miku")).toEqual(["/icons/home-miku-light.svg"]);

  const large = () => container.querySelector("img.size-12");
  shownFamily.current = "miku";
  rerender(<ThemePicker />);
  expect(large()).toHaveAttribute("src", "/icons/home-miku-dark.svg");
  fireEvent.error(large()!);
  expect(large()).toHaveAttribute("src", "/icons/home-dark.svg");
  shownFamily.current = "default";
  rerender(<ThemePicker />);
  fireEvent.error(large()!);
  expect(large()).toBeNull();
});

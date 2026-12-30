// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThemeFamily } from "@/lib/theme-preferences";
import * as homeMoves from "../home-moves";
import ServerList from "../ServerList";

const look = vi.hoisted(() => ({
  family: "default" as ThemeFamily,
  scheme: "dark" as "light" | "dark",
}));
vi.mock("@/components/theme-provider", () => ({
  useThemeFamily: () => look.family,
  useThemeLook: () => ({ look: null, scheme: look.scheme }),
}));

const onSelect = vi.fn();
const rail = (server: string | null) => (
  <ServerList
    servers={[]}
    activeServerId={server}
    onSelect={onSelect}
    homeBadgeCount={3}
  />
);
const home = () => screen.getByRole("button", { name: "Direct messages" });
const strip = () => home().querySelector('[data-slot="home-moves"]');
const image = () => strip()?.querySelector("img");
/** The picture on screen, 0 for the plain mark. */
function picture() {
  if (!strip() || strip()!.classList.contains("invisible")) return 0;
  const { translate, width } = image()!.style;
  const size = parseFloat(width) / 100;
  return Math.round((-parseFloat(translate) / 100) * size) + 1;
}
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
function reachAndLoad() {
  fireEvent.pointerEnter(home());
  fireEvent.load(image()!);
}

beforeEach(() => {
  vi.useFakeTimers();
  onSelect.mockReset();
  look.family = "default";
  look.scheme = "dark";
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("opens Home before anything of the player runs, on every press", () => {
  const order: string[] = [];
  vi.spyOn(homeMoves, "createHomePlayer").mockReturnValue({
    stop: () => {},
    wears: () => {},
    hover: () => {},
    leave: () => {},
    press: () => order.push("player"),
  });
  onSelect.mockImplementation((id) => order.push(id));
  render(rail("s-1"));
  fireEvent.click(home());
  fireEvent.click(home());
  expect(order).toEqual(["@me", "player", "@me", "player"]);
});

it("opens Home on every press when the player fails", () => {
  const swallow = (event: ErrorEvent) => event.preventDefault();
  window.addEventListener("error", swallow);
  const press = vi.fn(() => {
    throw new Error("player");
  });
  vi.spyOn(homeMoves, "createHomePlayer").mockReturnValue({
    stop: () => {},
    wears: () => {},
    hover: () => {},
    leave: () => {},
    press,
  });
  render(rail("s-1"));
  for (let i = 0; i < 3; i++) fireEvent.click(home());
  window.removeEventListener("error", swallow);
  expect(press).toHaveBeenCalledTimes(3);
  expect(onSelect.mock.calls).toEqual([["@me"], ["@me"], ["@me"]]);
});

it("opens Home and stays still when the pictures fail", () => {
  render(rail("s-1"));
  fireEvent.pointerEnter(home());
  fireEvent.error(image()!);
  fireEvent.click(home());
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("@me");
  expect(picture()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("opens Home during a move as well", () => {
  render(rail("@me"));
  reachAndLoad();
  for (let i = 0; i < 4; i++) {
    fireEvent.click(home());
    wait(50);
  }
  expect(onSelect).toHaveBeenCalledTimes(4);
});

it("adds and fetches nothing until somebody reaches for it", () => {
  render(rail("@me"));
  expect(strip()).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  fireEvent.focus(home());
  expect(image()).toHaveAttribute("src", "/icons/home-moves-default-dark.png");
  expect(picture()).toBe(0);
});

it("keeps its name, its state and its badge during a move, and says nothing new", () => {
  render(rail("@me"));
  const words = home().textContent;
  reachAndLoad();
  fireEvent.click(home());
  expect(picture()).toBe(1);
  expect(home()).toHaveAttribute("aria-current", "page");
  expect(home().textContent).toBe(words);
  expect(strip()).toHaveAttribute("aria-hidden");
  expect(image()).toHaveAttribute("alt", "");
  expect(document.querySelector("[aria-live],[role=status]")).toBeNull();
});

it("never covers the plain mark under forced colours", () => {
  render(rail("@me"));
  reachAndLoad();
  fireEvent.click(home());
  expect(strip()).toHaveClass("forced-colors:hidden");
  const mark = home().firstElementChild!;
  expect(mark).toHaveClass("not-forced-colors:invisible");
  expect(mark).not.toHaveClass("invisible");
});

it("plays the first press that also opens Home", () => {
  const { rerender } = render(rail("s-1"));
  reachAndLoad();
  fireEvent.click(home());
  rerender(rail("@me"));
  expect(picture()).toBe(1);
  wait(210);
  expect(picture()).toBe(3);
  wait(200);
  expect(picture()).toBe(0);
  wait(250);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not play a press again when its pictures arrive late", () => {
  render(rail("@me"));
  fireEvent.pointerDown(home());
  fireEvent.click(home());
  // Within the time a yap would take.
  wait(100);
  fireEvent.load(image()!);
  expect(picture()).toBe(0);
  wait(1000);
  expect(picture()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("drops pictures of a theme or scheme that has gone", () => {
  const { rerender } = render(rail("@me"));
  fireEvent.pointerEnter(home());
  const old = image()!;
  look.family = "miku";
  look.scheme = "light";
  rerender(rail("@me"));
  fireEvent.load(old);
  fireEvent.click(home());
  expect(image()).toHaveAttribute("src", "/icons/home-moves-miku-light.png");
  expect(picture()).toBe(0);
  fireEvent.load(image()!);
  wait(1000);
  expect(picture()).toBe(0);
  fireEvent.click(home());
  expect(picture()).toBe(1);
});

it("goes on in the new colours when only light or dark changes", () => {
  const { rerender } = render(rail("@me"));
  reachAndLoad();
  fireEvent.click(home());
  look.scheme = "light";
  rerender(rail("@me"));
  // The plain mark until the other strip is there.
  expect(picture()).toBe(0);
  fireEvent.load(image()!);
  wait(70);
  expect(picture()).toBe(2);
});

it("stops when the theme changes", () => {
  const { rerender } = render(rail("@me"));
  reachAndLoad();
  fireEvent.click(home());
  look.family = "spiderman";
  rerender(rail("@me"));
  fireEvent.load(image()!);
  expect(picture()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the bone on Home and drops it when Home is left", () => {
  const { rerender } = render(rail("@me"));
  reachAndLoad();
  for (let i = 0; i < 10; i++) {
    fireEvent.click(home());
    wait(100);
  }
  wait(5000);
  expect(picture()).toBe(6);
  expect(vi.getTimerCount()).toBe(0);
  // However it is left (a press, a shortcut, a link, back), this changes.
  rerender(rail("s-1"));
  expect(picture()).toBe(0);
  rerender(rail("@me"));
  wait(5000);
  expect(picture()).toBe(0);
});

it("counts a held Enter key as one press", () => {
  render(rail("@me"));
  reachAndLoad();
  // What a browser sends: every repeated keydown clicks.
  for (let i = 0; i < 12; i++) {
    fireEvent.keyDown(home(), { key: "Enter", repeat: i > 0 });
    fireEvent.click(home());
    wait(30);
  }
  fireEvent.keyUp(home(), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledTimes(12);
  // One yap (660 ms with its pause) and nothing waiting after it.
  wait(600);
  expect(picture()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("leaves no timer and no listener when it unmounts during a move", () => {
  const add = vi.spyOn(document, "addEventListener");
  const remove = vi.spyOn(document, "removeEventListener");
  const { unmount } = render(rail("@me"));
  reachAndLoad();
  fireEvent.click(home());
  const added = add.mock.calls.find(([type]) => type === "visibilitychange")!;
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledWith("visibilitychange", added[1]);
});

it("ends the long special at once when another place opens", () => {
  look.family = "charge";
  const { rerender } = render(rail("@me"));
  reachAndLoad();
  for (let i = 0; i < 5; i++) fireEvent.click(home());
  // The click and its pause are 1330, the special runs for 3160 more.
  wait(3000);
  expect([12, 13]).toContain(picture());
  rerender(rail(null));
  expect(picture()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  wait(5000);
  expect(picture()).toBe(0);
});

const mouse = (pointerType = "mouse") => {
  fireEvent.pointerEnter(home(), { pointerType });
  fireEvent.pointerMove(home(), { pointerType });
};

it("tips for a real mouse only, and only in a theme that has it", () => {
  look.family = "sunhat";
  const { rerender } = render(rail("@me"));
  reachAndLoad();
  // The page scrolled under a resting mouse: it enters and never moves.
  expect(picture()).toBe(0);
  fireEvent.pointerLeave(home());
  mouse("touch");
  fireEvent.pointerLeave(home());
  mouse("pen");
  fireEvent.pointerLeave(home());
  expect(picture()).toBe(0);
  mouse();
  expect(picture()).toBe(9);
  expect(onSelect).not.toHaveBeenCalled();
  look.family = "miku";
  rerender(rail("@me"));
  fireEvent.load(image()!);
  expect(picture()).toBe(0);
  wait(2000);
  fireEvent.pointerLeave(home());
  mouse();
  expect(picture()).toBe(0);
});

it("waits for the next visit when the pictures come under the mouse", () => {
  look.family = "sunhat";
  render(rail("@me"));
  mouse();
  fireEvent.load(image()!);
  fireEvent.pointerMove(home(), { pointerType: "mouse" });
  expect(picture()).toBe(0);
  fireEvent.pointerLeave(home());
  mouse();
  expect(picture()).toBe(9);
  fireEvent.pointerLeave(home());
  expect(picture()).toBe(0);
});

it("opens Home at once from the tip, and tips again only after a new visit", () => {
  look.family = "sunhat";
  render(rail("@me"));
  reachAndLoad();
  mouse();
  fireEvent.pointerDown(home());
  fireEvent.click(home());
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("@me");
  expect(picture()).toBe(7);
  wait(5000);
  fireEvent.pointerMove(home(), { pointerType: "mouse" });
  expect(picture()).toBe(0);
  fireEvent.pointerLeave(home());
  mouse();
  expect(picture()).toBe(9);
});

it("leaves the tip to a press that comes before the mouse moves", () => {
  look.family = "sunhat";
  render(rail("@me"));
  reachAndLoad();
  fireEvent.pointerDown(home());
  wait(1);
  fireEvent.pointerMove(home(), { pointerType: "mouse" });
  expect(picture()).toBe(0);
});

it("stays still after two changes of colour within a second, not after one", () => {
  const { rerender } = render(rail("@me"));
  reachAndLoad();
  const change = (scheme: "light" | "dark", family = look.family) => {
    look.scheme = scheme;
    look.family = family;
    // A new element: the list keeps what it drew for the same props.
    rerender(rail(null));
    rerender(rail("@me"));
    fireEvent.load(image()!);
  };
  change("light");
  fireEvent.click(home());
  expect(picture()).toBe(1);
  wait(700);
  change("light", "miku");
  fireEvent.click(home());
  expect(picture()).toBe(0);
  expect(onSelect).toHaveBeenCalledTimes(2);
  wait(300);
  fireEvent.click(home());
  expect(picture()).toBe(1);
});

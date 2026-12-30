// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PublicFrame } from "@/components/auth/PublicFrame";
import ChannelSidebar from "@/components/chat/ChannelSidebar";
import { HomeButton } from "@/components/chat/HomeButton";
import type { ThemeFamily } from "@/lib/theme-preferences";
import { THEME_MARK_BASE, ThemeBanner, ThemeMark } from "../theme-slots";

const look = vi.hoisted(() => ({
  family: "miku" as ThemeFamily,
  scheme: "dark" as "light" | "dark",
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: look.scheme }),
}));
vi.mock("@/components/theme-provider", () => ({
  useThemeFamily: () => look.family,
  useThemeLook: () => ({ look: null, scheme: look.scheme }),
}));

const mark = () =>
  document.querySelector<HTMLImageElement>("[data-slot=theme-mark]");
const glyph = () => document.querySelector("[data-slot=theme-banner] img");
const strip = () => document.querySelector("[data-slot=home-moves]")!;
const image = () => strip().querySelector("img")!;
const button = () => screen.getByRole("button", { name: "Direct messages" });
/** The plain mark's box steps aside for the strip: exactly one is drawn. */
const drawn = () => ({
  still: !button().firstElementChild!.className.includes(
    "not-forced-colors:invisible",
  ),
  strip: !strip().classList.contains("invisible"),
});
const home = () => <HomeButton active onOpen={() => {}} />;

beforeEach(() => {
  vi.useFakeTimers();
  look.family = "miku";
  look.scheme = "dark";
});
afterEach(() => vi.useRealTimers());

it("takes a mark away when its picture fails, so the plain one shows", () => {
  const { container } = render(<ThemeMark />);
  expect(mark()).toHaveAttribute("src", "/icons/home-miku-dark.svg");
  fireEvent.error(mark()!);
  expect(container).toBeEmptyDOMElement();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["theme", { family: "spiderman" }, "/icons/home-spiderman-dark.svg"],
  ["scheme", { scheme: "light" }, "/icons/home-miku-light.svg"],
] as const)(
  "tries again with another %s, and on the way back",
  (_, to, src) => {
    const { rerender } = render(<ThemeMark />);
    fireEvent.error(mark()!);
    Object.assign(look, to);
    rerender(<ThemeMark />);
    expect(mark()).toHaveAttribute("src", src);
    Object.assign(look, { family: "miku", scheme: "dark" });
    rerender(<ThemeMark />);
    expect(mark()).toHaveAttribute("src", "/icons/home-miku-dark.svg");
    // And that second try can fail as well.
    fireEvent.error(mark()!);
    expect(mark()).toBeNull();
  },
);

it("keeps the element of a mark whose picture changes", () => {
  const { rerender } = render(<ThemeMark />);
  const before = mark();
  look.family = "spiderman";
  rerender(<ThemeMark />);
  // A new element would be empty for a frame.
  expect(mark()).toBe(before);
});

it("shows the plain mark on the public pages too", () => {
  render(<PublicFrame>page</PublicFrame>);
  const plain = mark()!.previousElementSibling;
  expect(plain).toHaveClass(THEME_MARK_BASE);
  fireEvent.error(mark()!);
  expect(mark()).toBeNull();
  expect(plain).toBeInTheDocument();
});

it("leaves the header glyph out and keeps the rule", () => {
  const { rerender } = render(<ThemeBanner />);
  fireEvent.error(glyph()!);
  expect(glyph()).toBeNull();
  expect(
    document.querySelector("[data-slot=theme-banner]")!.children,
  ).toHaveLength(1);
  look.family = "spiderman";
  rerender(<ThemeBanner />);
  expect(glyph()).not.toBeNull();
});

it("gives the header glyph its own place, left of the chevron", () => {
  render(
    <ChannelSidebar
      channels={[]}
      categories={[]}
      activeChannelId={null}
      serverId="srv-1"
      serverName="Ralph HQ"
      onSelect={() => {}}
      voiceChannelStates={{}}
    />,
  );
  const header = screen.getByRole("button", { name: "Open server menu" });
  const banner = header.querySelector("[data-slot=theme-banner]")!;
  expect(banner.previousElementSibling).toHaveTextContent("Ralph HQ");
  expect(banner.nextElementSibling).toBe(header.lastElementChild);
  expect(header.lastElementChild!.tagName).toBe("svg");
  // An item of the row: nothing can lie on it, and the name ends before it.
  expect(banner).toHaveClass("contents");
  expect(glyph()).not.toHaveClass("absolute");
  expect(glyph()).toHaveClass("ml-auto", "shrink-0");
});

it("moves on Home without the mark, and rests in the plain one", () => {
  render(home());
  fireEvent.error(mark()!);
  fireEvent.pointerEnter(button());
  fireEvent.load(image());
  expect(drawn()).toEqual({ still: true, strip: false });
  fireEvent.click(button());
  expect(drawn()).toEqual({ still: false, strip: true });
  act(() => vi.advanceTimersByTime(1000));
  expect(drawn()).toEqual({ still: true, strip: false });
  expect(mark()).toBeNull();
});

/** Moves that loaded, another theme, and back: the strip loads again. */
function thereAndBack() {
  const { rerender } = render(home());
  fireEvent.pointerEnter(button());
  fireEvent.load(image());
  for (const family of ["spiderman", "miku"] as const) {
    look.family = family;
    rerender(home());
  }
  act(() => vi.advanceTimersByTime(1000));
}

it.each(["fail", "are late"])(
  "stays still on Home when its moves %s, with the mark there",
  (how) => {
    thereAndBack();
    if (how === "fail") fireEvent.error(image());
    fireEvent.click(button());
    expect(drawn()).toEqual({ still: true, strip: false });
    expect(mark()).not.toBeNull();
  },
);

it("moves on Home again once the moves are back", () => {
  thereAndBack();
  fireEvent.load(image());
  fireEvent.click(button());
  expect(drawn()).toEqual({ still: false, strip: true });
});

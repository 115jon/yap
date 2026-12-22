// @vitest-environment jsdom

// A menu shows every row when the window can hold it, and says so when it
// can't. jsdom has no layout: sizes are stubbed here, and where the menu ends
// up on screen is checked in a browser.

import { act, fireEvent, render, screen } from "@testing-library/react";
import type * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ActionSheet } from "../action-sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu";

const avoidance = vi.hoisted(() => ({ seen: [] as unknown[] }));

vi.mock("@base-ui/react/menu", async (importOriginal) => {
  const real = await importOriginal<typeof import("@base-ui/react/menu")>();
  const Positioner = (
    props: React.ComponentProps<typeof real.Menu.Positioner>,
  ) => {
    avoidance.seen.push(props.collisionAvoidance);
    return <real.Menu.Positioner {...props} />;
  };
  return { ...real, Menu: { ...real.Menu, Positioner } };
});

const resizes = new Set<(entries: unknown[]) => void>();

beforeEach(() => {
  avoidance.seen.length = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly run: (entries: unknown[]) => void) {}
      observe() {
        resizes.add(this.run);
      }
      unobserve() {}
      disconnect() {
        resizes.delete(this.run);
      }
    },
  );
});

afterEach(() => {
  resizes.clear();
  vi.unstubAllGlobals();
});

/** Gives the element a layout: `content` px of rows in `visible` px. */
function lay(element: HTMLElement, content: number, visible: number) {
  Object.defineProperties(element, {
    scrollHeight: { configurable: true, get: () => content },
    clientHeight: { configurable: true, get: () => visible },
    offsetHeight: { configurable: true, get: () => visible },
  });
  act(() => {
    for (const run of resizes) run([]);
  });
}

function scrollTo(element: HTMLElement, top: number) {
  element.scrollTop = top;
  fireEvent.scroll(element);
}

const fade = (edge: "above" | "below") =>
  document.querySelector(`[data-scroll-more="${edge}"]`);

function openMenu() {
  render(
    <DropdownMenu open modal={false}>
      <DropdownMenuContent atPoint anchor={document.body}>
        <DropdownMenuItem>Copy text</DropdownMenuItem>
        <DropdownMenuItem>Delete message</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  return screen.getByRole("menu");
}

describe("menu position", () => {
  it("keeps the library's flip while the whole menu shows", () => {
    lay(openMenu(), 300, 300);
    expect(avoidance.seen.at(-1)).toBeUndefined();
  });

  it("moves over the click point when neither side holds it", () => {
    lay(openMenu(), 600, 260);
    expect(avoidance.seen.at(-1)).toEqual({ side: "shift", align: "shift" });
  });

  it("does the same in a window too short for it, to scroll as little as it can", () => {
    lay(openMenu(), window.innerHeight + 100, 260);
    expect(avoidance.seen.at(-1)).toEqual({ side: "shift", align: "shift" });
  });
});

describe("a menu with a trigger", () => {
  // Base UI presses the row a held trigger press is released over.
  it("never moves over its trigger", () => {
    render(
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Remove friend</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    lay(screen.getByRole("menu"), 600, 260);
    expect(avoidance.seen.at(-1)).toBeUndefined();
    expect(fade("below")).not.toBeNull();
  });
});

describe("a menu anchored to an element", () => {
  // The audio device menu: a second click on its caret has to close it.
  it("stays off its anchor unless it opened at a point", () => {
    render(
      <DropdownMenu open modal={false}>
        <DropdownMenuContent anchor={document.body}>
          <DropdownMenuItem>Speakers</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    lay(screen.getByRole("menu"), 600, 260);
    expect(avoidance.seen.at(-1)).toBeUndefined();
    expect(fade("below")).not.toBeNull();
  });
});

describe("the hint that there is more", () => {
  it("is absent when everything shows", () => {
    lay(openMenu(), 300, 300);
    expect(fade("above")).toBeNull();
    expect(fade("below")).toBeNull();
  });

  it("marks each edge with rows past it, and leaves at the end", () => {
    const menu = openMenu();
    lay(menu, 900, 300);
    expect(fade("above")).toBeNull();
    expect(fade("below")).not.toBeNull();

    scrollTo(menu, 300);
    expect(fade("above")).not.toBeNull();
    expect(fade("below")).not.toBeNull();

    scrollTo(menu, 600);
    expect(fade("above")).not.toBeNull();
    expect(fade("below")).toBeNull();
  });

  it("is there on the phone sheet too", () => {
    render(
      <ActionSheet
        open
        onOpenChange={() => {}}
        items={[{ label: "Copy text", onClick: () => {} }]}
      />,
    );
    const list = screen
      .getByRole("button", { name: "Copy text" })
      .closest("ul")!.parentElement!;
    lay(list, 650, 300);
    expect(fade("below")).not.toBeNull();
    scrollTo(list, 350);
    expect(fade("below")).toBeNull();
    expect(fade("above")).not.toBeNull();
  });
});

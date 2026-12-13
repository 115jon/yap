// @vitest-environment jsdom

/**
 * The emoji set loads after the first render. Until it lands, inline text
 * keeps every emoji in a box the size its image will have, so the swap moves
 * nothing. The lazy set reads as empty until the test releases it.
 */

import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const lazySet = vi.hoisted(() => ({ released: false }));

vi.mock("@emoji-mart/data/sets/15/native.json", async () => {
  const real = (
    (await vi.importActual("@emoji-mart/data/sets/15/native.json")) as {
      default: Record<string, unknown>;
    }
  ).default;
  return {
    default: {
      get categories() {
        return lazySet.released ? real.categories : [];
      },
      get emojis() {
        return lazySet.released ? real.emojis : {};
      },
      get aliases() {
        return lazySet.released ? real.aliases : {};
      },
    },
  };
});
vi.mock("@/hooks/useCustomEmojiLookup", () => ({
  useCustomEmojiLookup: (ids: string[]) =>
    ids.includes("emoji-1")
      ? { "emoji-1": { image_url: "/api/emojis/assets/emoji-1" } }
      : {},
}));

import InlineEmojiText from "@/components/chat/InlineEmojiText";
import { isEmojiDataReady, loadEmojiData } from "@/lib/emoji";

/** The box that decides layout: size, alignment and display. */
function box(element: Element) {
  const style = (element as HTMLElement).style;
  return {
    width: style.width,
    height: style.height,
    verticalAlign: style.verticalAlign,
    aspectRatio: style.aspectRatio,
    inlineBlock: element.classList.contains("inline-block"),
  };
}

/** What a screen reader announces for each emoji, in document order. */
function accessibleNames(container: HTMLElement): (string | null)[] {
  return Array.from(
    container.querySelectorAll(
      '[data-emoji-placeholder], .emoji-selectable, img[alt]:not([alt=""])',
    ),
  ).map(
    (element) =>
      element.getAttribute("aria-label") ?? element.getAttribute("alt"),
  );
}

/**
 * The text a drag-select and copy picks up: the text nodes that are not under
 * a `user-select: none` element (the nearest setting wins).
 */
function copyText(container: HTMLElement): string {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let text = "";
  while (walker.nextNode()) {
    let selectable = true;
    for (
      let element = walker.currentNode.parentElement;
      element && element !== container;
      element = element.parentElement
    ) {
      if (
        element.style.userSelect === "text" ||
        element.classList.contains("select-text")
      )
        break;
      if (
        element.style.userSelect === "none" ||
        element.classList.contains("select-none")
      ) {
        selectable = false;
        break;
      }
    }
    if (selectable) text += walker.currentNode.textContent;
  }
  return text;
}

describe("InlineEmojiText before the emoji set has loaded", () => {
  it("reserves the loaded emoji's box, then swaps without changing it", async () => {
    expect(isEmojiDataReady()).toBe(false);

    const { container } = render(
      <p>
        <InlineEmojiText text="ship 😂 it 👍🏽 now" />
        <InlineEmojiText text="pick 😂" selectable />
        <InlineEmojiText text="a <:party:emoji-1> b" />
      </p>,
    );

    // Each emoji sits in a placeholder; the text around it is untouched.
    const placeholders = Array.from(
      container.querySelectorAll("[data-emoji-placeholder]"),
    );
    expect(placeholders.map((element) => element.textContent)).toEqual([
      "😂",
      "👍🏽",
    ]);
    expect(container.textContent).toContain("ship ");
    expect(container.textContent).toContain(" it ");
    expect(container.textContent).toContain(" now");
    const before = placeholders.map(box);
    expect(before[0]).toEqual({
      width: "1.35em",
      height: "1.35em",
      verticalAlign: "-0.3em",
      aspectRatio: "1 / 1",
      inlineBlock: true,
    });
    expect(before[1]).toEqual(before[0]);

    // The selectable form already holds its box (1.2em square) with the
    // native glyph in it; the image will fill the same one.
    const selectableBefore = Array.from(
      container.querySelectorAll<HTMLElement>(".emoji-selectable"),
    ).map((element) => ({
      width: element.style.width,
      height: element.style.height,
      verticalAlign: element.style.verticalAlign,
    }));
    expect(selectableBefore).toEqual([
      { width: "1.2em", height: "1.2em", verticalAlign: "-0.01em" },
    ]);

    // A custom emoji needs no emoji set, so it is an image from the start.
    const customBefore = container.querySelector(
      'img[alt=":party:"]',
    ) as HTMLElement;
    expect(customBefore).toBeInTheDocument();
    expect(customBefore.getAttribute("src")).toContain("emoji-1");

    const namesBefore = accessibleNames(container);
    const copyBefore = copyText(container);
    expect(namesBefore).toEqual(["😂", "👍🏽", "😂", ":party:"]);
    // The selectable form copies its emoji once, not once per layer.
    expect(copyBefore).toContain("pick 😂");
    expect(copyBefore).not.toContain("😂😂");

    lazySet.released = true;
    await act(async () => {
      await loadEmojiData();
    });

    expect(container.querySelectorAll("[data-emoji-placeholder]")).toHaveLength(
      0,
    );
    const images = Array.from(
      container.querySelectorAll<HTMLImageElement>("img[alt]:not([alt=''])"),
    ).filter((image) => image.alt !== ":party:");
    expect(images.map((image) => image.alt)).toEqual(["😂", "👍🏽"]);
    // The loaded image has the very box the placeholder reserved.
    expect(images.map(box)).toEqual(before);

    const selectableAfter = Array.from(
      container.querySelectorAll<HTMLElement>(".emoji-selectable"),
    ).map((element) => ({
      width: element.style.width,
      height: element.style.height,
      verticalAlign: element.style.verticalAlign,
    }));
    expect(selectableAfter).toEqual(selectableBefore);
    // Screen readers and copy and paste read the same before and after.
    expect(accessibleNames(container)).toEqual(namesBefore);
    expect(copyText(container)).toBe(copyBefore);
    // The custom emoji is the same node it was.
    expect(container.querySelector('img[alt=":party:"]')).toBe(customBefore);
  });

  it("renders text with no emoji as plain text", () => {
    const { container } = render(<InlineEmojiText text="just words 123 #1" />);

    expect(container.textContent).toBe("just words 123 #1");
    expect(container.querySelector("[data-emoji-placeholder]")).toBeNull();
  });
});

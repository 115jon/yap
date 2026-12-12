// @vitest-environment jsdom

/**
 * Nothing imports the emoji set up front. The first emoji-aware component to
 * mount schedules one load, run when the browser is idle.
 */

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({ count: 0 }));

vi.mock("@emoji-mart/data/sets/15/native.json", async () => {
  const real = (
    (await vi.importActual("@emoji-mart/data/sets/15/native.json")) as {
      default: Record<string, unknown>;
    }
  ).default;
  loads.count += 1;
  return { default: real };
});
vi.mock("@/hooks/useCustomEmojiLookup", () => ({
  useCustomEmojiLookup: () => ({}),
}));

import InlineEmojiText from "@/components/chat/InlineEmojiText";
import { isEmojiDataReady } from "@/lib/emoji";

describe("emoji set load trigger", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads once, at idle, after the first emoji text mounts", async () => {
    const { container } = render(
      <>
        <InlineEmojiText text="one 😂" />
        <InlineEmojiText text="two 🔥" />
        <InlineEmojiText text="three" />
      </>,
    );

    expect(loads.count).toBe(0);
    expect(isEmojiDataReady()).toBe(false);
    expect(container.querySelectorAll("[data-emoji-placeholder]")).toHaveLength(
      2,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    vi.useRealTimers();
    await vi.waitFor(() => expect(isEmojiDataReady()).toBe(true));

    expect(loads.count).toBe(1);
    expect(container.querySelectorAll("[data-emoji-placeholder]")).toHaveLength(
      0,
    );
    expect(container.querySelectorAll('img[alt^=":"]')).toHaveLength(2);
  });
});

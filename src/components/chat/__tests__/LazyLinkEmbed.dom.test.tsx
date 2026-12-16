// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LazyLinkEmbed } from "../LazyLinkEmbed";
import { resetLinkEmbedLoadedForTests } from "../link-embed-loaded";
import { VIRTUALIZER_BUFFER_PX } from "../message-list-buffer";

const load = vi.hoisted(() => vi.fn());
vi.mock("../LinkEmbed", () => {
  load();
  return { LinkEmbed: () => <div>Rendered embed</div> };
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetLinkEmbedLoadedForTests();
});

const imageEmbed = {
  id: "embed-1",
  type: "image" as const,
  url: "/image",
  fields: [],
  direct: true,
  media: [{ type: "image" as const, url: "/image", width: 640, height: 320 }],
};

it("reserves a buffered embed's media space and waits for intersection before loading it", async () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  let enter = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        enter = () => callback([{ isIntersecting: true }]);
      }
      observe = observe;
      disconnect = disconnect;
    },
  );

  const { container } = render(
    <LazyLinkEmbed
      embed={{
        id: "embed-1",
        type: "image",
        url: "/image",
        fields: [],
        direct: true,
        media: [{ type: "image", url: "/image", width: 640, height: 320 }],
      }}
    />,
  );

  expect(container.querySelector('[style*="aspect-ratio"]')).toHaveStyle({
    aspectRatio: "2",
  });
  expect(observe).toHaveBeenCalledOnce();
  expect(load).not.toHaveBeenCalled();
  act(enter);
  await waitFor(() => expect(screen.getByText("Rendered embed")).toBeVisible());
  expect(load).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalled();
});

it("loads embeds inside the message list's buffer, not just its viewport", () => {
  const options: IntersectionObserverInit[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        _callback: unknown,
        init: IntersectionObserverInit | undefined,
      ) {
        options.push(init ?? {});
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );

  const { container } = render(
    <div data-message-scroller>
      <LazyLinkEmbed embed={imageEmbed} />
    </div>,
  );

  expect(options).toEqual([
    {
      root: container.querySelector("[data-message-scroller]"),
      rootMargin: `${VIRTUALIZER_BUFFER_PX}px 0px`,
    },
  ]);
});

it("renders a later row's embed at once after the chunk has loaded", async () => {
  let enter = () => {};
  const created = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        created();
        enter = () => callback([{ isIntersecting: true }]);
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );

  const first = render(<LazyLinkEmbed embed={imageEmbed} />);
  act(enter);
  await waitFor(() => expect(screen.getByText("Rendered embed")).toBeVisible());
  first.unmount();
  created.mockClear();

  const { container } = render(<LazyLinkEmbed embed={imageEmbed} />);
  expect(screen.getByText("Rendered embed")).toBeVisible();
  expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  expect(created).not.toHaveBeenCalled();
});

// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LazyLinkEmbed } from "../LazyLinkEmbed";

const load = vi.hoisted(() => vi.fn());
vi.mock("../LinkEmbed", () => {
  load();
  return { LinkEmbed: () => <div>Rendered embed</div> };
});

afterEach(() => vi.unstubAllGlobals());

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

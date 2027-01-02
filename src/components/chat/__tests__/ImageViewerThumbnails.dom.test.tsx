// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ImageViewerThumbnails } from "@/components/chat/ImageViewerThumbnails";

const images = ["one", "two"].map((name) => ({
  id: name,
  filename: `${name}.jpg`,
  file_key: `attachments/${name}.jpg`,
  content_type: "image/jpeg",
  size_bytes: 100,
  url: `https://cdn.example.com/${name}.jpg`,
}));

// jsdom has none.
vi.stubGlobal("matchMedia", () => ({ matches: false }));

it("switches to another thumbnail and ignores the selected one", () => {
  const setLocalState = vi.fn();
  const outside = vi.fn();
  render(
    <div onClick={outside}>
      <ImageViewerThumbnails
        images={images}
        currentIndex={0}
        contentFilter="off"
        thumbAspects={{ current: new Map() }}
        setLocalState={setLocalState}
        getUrl={(image) => image.url}
        getPosterUrl={() => undefined}
      />
    </div>,
  );

  // The same picture would not load again and would stay hidden.
  fireEvent.click(screen.getByRole("button", { name: "Media thumbnail 1" }));
  expect(setLocalState).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Media thumbnail 2" }));
  expect(setLocalState).toHaveBeenCalledExactlyOnceWith({
    currentIndex: 1,
    isLoaded: false,
  });
  expect(outside).not.toHaveBeenCalled();
});

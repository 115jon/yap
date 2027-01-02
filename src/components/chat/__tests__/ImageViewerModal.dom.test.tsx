// @vitest-environment jsdom

import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
  configurable: true,
});

vi.mock("@/hooks/useBackButton", () => ({
  useBackButton: () => {},
  useDialogBackButton: () => {},
}));

vi.mock("@/components/chat/ImageViewerToolbar", () => ({
  ImageViewerToolbar: ({
    dimensions,
  }: {
    dimensions: { width: number; height: number } | null;
  }) => (
    <output data-testid="viewer-dimensions">
      {dimensions ? `${dimensions.width}x${dimensions.height}` : "none"}
    </output>
  ),
}));

vi.mock("@/components/chat/ImageViewerThumbnails", () => ({
  ImageViewerThumbnails: () => null,
}));

vi.mock("@/components/chat/ImageViewerNavigation", () => ({
  ImageViewerNavigation: () => null,
}));

vi.mock("@/lib/video-playback-availability", () => ({
  useVideoPlaybackAvailability: () => "playable",
  primeVideoPlaybackAvailability: vi.fn(() => Promise.resolve()),
}));

import { ImageViewerModal } from "@/components/chat/ImageViewerModal";
import { useImageViewerStore } from "@/stores/useImageViewerStore";
import type { Attachment } from "@/lib/types";

const viewerImages: Attachment[] = [
  {
    id: "img-1",
    filename: "one.jpg",
    file_key: "attachments/one.jpg",
    content_type: "image/jpeg",
    size_bytes: 100,
    url: "https://cdn.example.com/one.jpg",
  },
  {
    id: "img-2",
    filename: "two.jpg",
    file_key: "attachments/two.jpg",
    content_type: "image/jpeg",
    size_bytes: 200,
    url: "https://cdn.example.com/two.jpg",
  },
];

describe("ImageViewerModal drag navigation", () => {
  const actions = useImageViewerStore.getState().actions;

  beforeEach(() => {
    useImageViewerStore.setState({
      isOpen: true,
      initialIndex: 0,
      images: viewerImages,
      context: undefined,
      actions,
    });
  });

  afterEach(() => {
    useImageViewerStore.setState({
      isOpen: false,
      initialIndex: 0,
      images: [],
      context: undefined,
      actions,
    });
    vi.restoreAllMocks();
  });

  it("advances to the next image on a touch swipe", () => {
    render(<ImageViewerModal />);

    const stage = screen.getByTestId("image-viewer-stage");
    Object.defineProperty(stage, "clientWidth", {
      configurable: true,
      value: 320,
    });

    expect(screen.getByTestId("image-viewer-image")).toHaveAttribute(
      "src",
      "https://cdn.example.com/one.jpg",
    );

    fireEvent.touchStart(stage, { touches: [{ clientX: 260, clientY: 120 }] });
    fireEvent.touchMove(stage, { touches: [{ clientX: 120, clientY: 126 }] });
    fireEvent.touchEnd(stage, {
      changedTouches: [{ clientX: 120, clientY: 126 }],
    });

    expect(screen.getByTestId("image-viewer-image")).toHaveAttribute(
      "src",
      "https://cdn.example.com/two.jpg",
    );
  });

  it("advances to the next image on a mouse drag", () => {
    render(<ImageViewerModal />);

    const stage = screen.getByTestId("image-viewer-stage");
    Object.defineProperty(stage, "clientWidth", {
      configurable: true,
      value: 320,
    });

    expect(screen.getByTestId("image-viewer-image")).toHaveAttribute(
      "src",
      "https://cdn.example.com/one.jpg",
    );

    fireEvent.mouseDown(stage, { button: 0, clientX: 260, clientY: 120 });
    fireEvent.mouseMove(stage, { clientX: 120, clientY: 122 });
    fireEvent.mouseUp(stage, { clientX: 120, clientY: 122 });

    expect(screen.getByTestId("image-viewer-image")).toHaveAttribute(
      "src",
      "https://cdn.example.com/two.jpg",
    );
  });

  it("starts the viewer under the desktop title bar, not at the window top", () => {
    render(<ImageViewerModal />);

    // The surface is the scrim and holds the top toolbar; --app-chrome-top is
    // the desktop title bar's height (0 on the web).
    const surface = screen
      .getByTestId("image-viewer-stage")
      .closest('[data-slot="dialog-surface"]');
    expect(surface).toHaveClass("fixed", "inset-below-chrome");
    expect(surface).not.toHaveClass("inset-0");
  });

  it("opens the media context menu for the current remote image", async () => {
    render(<ImageViewerModal />);

    fireEvent.contextMenu(screen.getByTestId("image-viewer-image"), {
      clientX: 120,
      clientY: 80,
    });

    // The menu is a Base UI popup: it shows once its positioner has placed it.
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "Save image" }),
      ).toBeVisible(),
    );
    expect(
      screen.getByRole("menuitem", { name: "Copy media link" }),
    ).toBeVisible();
    expect(
      screen.getByRole("menuitem", { name: "Open media link" }),
    ).toBeVisible();
  });

  it("normalizes internal attachment keys for media links", () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    useImageViewerStore.setState({
      isOpen: true,
      initialIndex: 0,
      images: [
        {
          id: "internal-image",
          filename: "internal.jpg",
          file_key: "attachments/internal.jpg",
          content_type: "image/jpeg",
          size_bytes: 100,
        },
      ],
      context: undefined,
      actions,
    });

    render(<ImageViewerModal />);
    fireEvent.contextMenu(screen.getByTestId("image-viewer-image"), {
      clientX: 120,
      clientY: 80,
    });
    act(() => {
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Copy media link" }),
      );
    });

    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("/api/attachments/internal.jpg"),
    );
  });

  it("drops the previous image's dimensions when the viewer reopens", () => {
    render(<ImageViewerModal />);
    const img = screen.getByTestId("image-viewer-image");
    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      value: 640,
    });
    Object.defineProperty(img, "naturalHeight", {
      configurable: true,
      value: 480,
    });
    fireEvent.load(img);
    expect(screen.getByTestId("viewer-dimensions")).toHaveTextContent(
      "640x480",
    );

    act(() => {
      useImageViewerStore.setState({ isOpen: false });
    });
    act(() => {
      useImageViewerStore.setState({
        isOpen: true,
        initialIndex: 0,
        images: [{ ...viewerImages[1]!, id: "other" }],
      });
    });
    expect(screen.getByTestId("viewer-dimensions")).toHaveTextContent("none");
  });
});

describe("ImageViewerModal keyboard", () => {
  const actions = useImageViewerStore.getState().actions;
  const video: Attachment = {
    id: "vid-1",
    filename: "clip.mp4",
    file_key: "attachments/clip.mp4",
    content_type: "video/mp4",
    size_bytes: 300,
    url: "https://cdn.example.com/clip.mp4",
  };

  const show = (images: Attachment[]) => {
    useImageViewerStore.setState({
      isOpen: true,
      initialIndex: 0,
      images,
      context: undefined,
      actions,
    });
    render(<ImageViewerModal />);
  };
  const press = (key: string, modifiers: KeyboardEventInit = {}) =>
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key,
      ...modifiers,
    });
  const shown = () =>
    screen.getByTestId("image-viewer-image").getAttribute("src");
  const isOpen = () => useImageViewerStore.getState().isOpen;
  const [one, two] = viewerImages.map((image) => image.url);

  const openMenu = async () => {
    fireEvent.contextMenu(screen.getByTestId("image-viewer-image"), {
      clientX: 120,
      clientY: 80,
    });
    const item = await screen.findByRole("menuitem", {
      name: "Open media link",
    });
    await waitFor(() => expect(item).toBeVisible());
    return item;
  };

  afterEach(() => {
    cleanup();
    useImageViewerStore.setState({
      isOpen: false,
      initialIndex: 0,
      images: [],
      context: undefined,
      actions,
    });
  });

  it("closes on Escape", () => {
    show(viewerImages);
    press("Escape");
    expect(isOpen()).toBe(false);
  });

  it("switches with the arrows and wraps around", () => {
    show(viewerImages);
    press("ArrowRight");
    expect(shown()).toBe(two);
    press("ArrowRight");
    expect(shown()).toBe(one);
    press("ArrowLeft");
    expect(shown()).toBe(two);
  });

  it("keeps a single image visible when an arrow is pressed", () => {
    show([viewerImages[0]!]);
    const image = screen.getByTestId("image-viewer-image");
    fireEvent.load(image);
    expect(image).toHaveClass("opacity-100");
    press("ArrowRight");
    press("ArrowLeft");
    expect(image).toHaveClass("opacity-100");
  });

  /** A player that can seek: jsdom's has no length and ignores the time. */
  const showVideo = () => {
    show([video, viewerImages[0]!]);
    const player = document.querySelector("video")!;
    Object.defineProperty(player, "duration", { value: 30 });
    Object.defineProperty(player, "currentTime", { value: 10, writable: true });
    return player;
  };

  /** A control outside the viewer, such as a row of a menu above it. */
  const controlOutside = () => {
    const control = document.body.appendChild(document.createElement("button"));
    onTestFinished(() => {
      control.remove();
    });
    return control;
  };

  it("leaves the arrows to the player on a video", () => {
    const player = showVideo();
    press("ArrowRight");
    expect(player.currentTime).toBe(15);
    press("ArrowLeft");
    press("ArrowLeft");
    expect(player.currentTime).toBe(5);
    expect(screen.queryByTestId("image-viewer-image")).toBeNull();
    expect(isOpen()).toBe(true);
  });

  it("switches away from a GIF stored as a video", () => {
    show([{ ...video, isGif: true }, viewerImages[0]!]);
    press("ArrowRight");
    expect(shown()).toBe(one);
  });

  it("does not jump in a video with Alt held", () => {
    const player = showVideo();
    press("ArrowLeft", { altKey: true });
    expect(player.currentTime).toBe(10);
  });

  it("leaves Space to a focused button on a video", () => {
    const player = showVideo();
    const play = vi.spyOn(player, "play").mockResolvedValue();
    // Stands for the toolbar's Close or a thumbnail, outside the player.
    const button = screen
      .getByRole("dialog")
      .appendChild(document.createElement("button"));
    // Not prevented: the browser presses the button.
    expect(fireEvent.keyDown(button, { key: " " })).toBe(true);
    expect(play).not.toHaveBeenCalled();
    press(" ");
    expect(play).toHaveBeenCalledTimes(1);
    // Space does nothing on a link, so it stays the player's.
    const link = button.parentElement!.appendChild(document.createElement("a"));
    fireEvent.keyDown(link, { key: " " });
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("ignores keys typed in a field of the viewer", () => {
    const player = showVideo();
    const field = screen
      .getByRole("dialog")
      .appendChild(document.createElement("input"));
    fireEvent.keyDown(field, { key: "ArrowRight" });
    expect(player.currentTime).toBe(10);
  });

  it("ignores keys meant for a layer above an image", () => {
    show(viewerImages);
    fireEvent.keyDown(controlOutside(), { key: "ArrowRight" });
    expect(shown()).toBe(one);
  });

  it("ignores keys meant for a layer above a video", () => {
    const player = showVideo();
    const control = controlOutside();
    fireEvent.keyDown(control, { key: "ArrowRight" });
    expect(player.currentTime).toBe(10);
    // Not prevented: the key keeps its own effect there.
    expect(fireEvent.keyDown(control, { key: "k" })).toBe(true);
  });

  it.each(["altKey", "ctrlKey", "metaKey", "shiftKey"])(
    "ignores an arrow with %s held",
    (modifier) => {
      show(viewerImages);
      press("ArrowLeft", { [modifier]: true });
      expect(shown()).toBe(one);
    },
  );

  it("gives the keys to the link question while it is open", async () => {
    show(viewerImages);
    fireEvent.click(await openMenu());
    const name = "Leaving Yap";
    await screen.findByRole("dialog", { name });

    press("ArrowRight");
    expect(shown()).toBe(one);
    press("Escape");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name })).toBeNull(),
    );
    expect(isOpen()).toBe(true);

    press("ArrowRight");
    expect(shown()).toBe(two);
    press("Escape");
    expect(isOpen()).toBe(false);
  });

  it("gives the keys to the context menu while it is open", async () => {
    show(viewerImages);
    await openMenu();

    press("ArrowRight");
    expect(shown()).toBe(one);
    press("Escape");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    expect(isOpen()).toBe(true);

    press("Escape");
    expect(isOpen()).toBe(false);
  });
});

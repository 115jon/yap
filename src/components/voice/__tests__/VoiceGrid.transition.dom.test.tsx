// @vitest-environment jsdom

// A tile reflow that a newer one overtakes is skipped by the browser, which
// rejects `ready`. That is expected and handled; any other failure still is not.

import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VoiceGrid } from "../VoiceGrid";

vi.mock("../ParticipantCard", () => ({
  ParticipantCard: ({ item }: { item: { id: string } }) => <p>{item.id}</p>,
}));

afterEach(() => {
  delete (document as { startViewTransition?: unknown }).startViewTransition;
});

type GridProps = ComponentProps<typeof VoiceGrid>;

function grid(...ids: string[]) {
  return (
    <VoiceGrid
      items={ids.map((id) => ({ id })) as unknown as GridProps["items"]}
      focusedId={null}
      onFocus={() => {}}
      globalDeafened={false}
      currentSettings={{}}
      watchedStreams={{}}
      streamThumbnails={{}}
    />
  );
}

describe("tile reflow transition", () => {
  it("swallows only the rejection of a skipped transition", () => {
    const ready = { catch: vi.fn() };
    Object.assign(document, {
      startViewTransition: (update: () => void) => {
        queueMicrotask(update);
        return { ready };
      },
    });
    const view = render(grid("first"));

    view.rerender(grid("first", "second"));

    expect(ready.catch).toHaveBeenCalledOnce();
    const handle = ready.catch.mock.calls[0]![0] as (error: unknown) => void;
    expect(() =>
      handle(new DOMException("Transition was skipped", "AbortError")),
    ).not.toThrow();
    expect(() => handle(new Error("update failed"))).toThrow("update failed");
    expect(screen.getByText("first")).toBeDefined();
  });
});

// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatLoadFailed } from "../ChatLoadFailed";

describe("ChatLoadFailed", () => {
  afterEach(cleanup);

  it("keeps its live region, empty, until a load fails", () => {
    render(<ChatLoadFailed state={null} onRetry={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers to try again, and sends nothing while it is trying", () => {
    const onRetry = vi.fn();
    const view = render(<ChatLoadFailed state="failed" onRetry={onRetry} />);
    expect(screen.getByRole("status").textContent).toContain(
      "Couldn't load messages.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    view.rerender(<ChatLoadFailed state="retrying" onRetry={onRetry} />);
    const button = screen.getByRole("button");
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  const focused = () => {
    const button = screen.getByRole("button", { name: "Try again" });
    button.focus();
    return button;
  };

  /** The row, and a button elsewhere in the page. */
  function Page({
    state,
    onFocusLost,
  }: {
    state: "failed" | "retrying" | null;
    onFocusLost: () => void;
  }) {
    return (
      <>
        <button type="button">Elsewhere</button>
        <ChatLoadFailed
          state={state}
          onRetry={() => {}}
          onFocusLost={onFocusLost}
        />
      </>
    );
  }

  it("says when it takes the focus with it", async () => {
    const onFocusLost = vi.fn();
    const view = render(<Page state="failed" onFocusLost={onFocusLost} />);
    focused();
    await act(async () =>
      view.rerender(<Page state={null} onFocusLost={onFocusLost} />),
    );
    expect(document.activeElement).toBe(document.body);
    expect(onFocusLost).toHaveBeenCalledTimes(1);
  });

  it("keeps its button focused while it tries, and after it fails", async () => {
    const onFocusLost = vi.fn();
    const view = render(<Page state="failed" onFocusLost={onFocusLost} />);
    const button = focused();
    for (const state of ["retrying", "failed"] as const) {
      await act(async () =>
        view.rerender(<Page state={state} onFocusLost={onFocusLost} />),
      );
      expect(document.activeElement).toBe(button);
      expect(button.hasAttribute("disabled")).toBe(false);
    }
    expect(onFocusLost).not.toHaveBeenCalled();
  });

  it.each(["Elsewhere", "nothing"])(
    "says nothing when the focus was on %s",
    async (where) => {
      const onFocusLost = vi.fn();
      const view = render(<Page state="failed" onFocusLost={onFocusLost} />);
      if (where !== "nothing") screen.getByText(where).focus();
      await act(async () =>
        view.rerender(<Page state={null} onFocusLost={onFocusLost} />),
      );
      expect(onFocusLost).not.toHaveBeenCalled();
    },
  );

  it("says nothing when only its listener changes", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<Page state="failed" onFocusLost={first} />);
    focused();
    await act(async () =>
      view.rerender(<Page state="failed" onFocusLost={second} />),
    );
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });
});

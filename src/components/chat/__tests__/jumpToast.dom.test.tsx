// @vitest-environment jsdom
// The real toaster: what a dismissal does to the next toast is the library's.

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { toast, Toaster } from "@/components/ui/toast";

import { clearJumpToast, sayJumpFailed } from "../jumpToast";

afterEach(() => {
  clearJumpToast();
  toast.dismiss();
  cleanup();
});

/** The toasts in the list that carry `text`. */
const shown = (text: string) =>
  [...document.querySelectorAll("[data-sonner-toast]")].filter((node) =>
    node.textContent!.includes(text),
  ).length;

/** Waits until no toast is on its way out. */
const settled = (gone: string) =>
  waitFor(() => {
    expect(shown(gone)).toBe(0);
    expect(document.querySelector('[data-removed="true"]')).toBeNull();
  });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("the toast of a failed jump", () => {
  it.each([0, 60, 150, 1000])(
    "is on screen once when the next jump fails %i ms later",
    async (gap) => {
      render(<Toaster />);
      sayJumpFailed("first failure");
      await screen.findByText("first failure");

      clearJumpToast();
      await sleep(gap);
      sayJumpFailed("second failure");

      await screen.findByText("second failure");
      await settled("first failure");
      expect(shown("second failure")).toBe(1);
    },
  );

  it("takes the place of the one before it", async () => {
    render(<Toaster />);
    sayJumpFailed("first failure");
    await screen.findByText("first failure");

    sayJumpFailed("second failure");

    await screen.findByText("second failure");
    await settled("first failure");
    expect(shown("second failure")).toBe(1);
  });

  it("leaves the other toasts alone", async () => {
    render(<Toaster />);
    toast.info("something else");
    await screen.findByText("something else");

    // Nothing is remembered yet.
    clearJumpToast();
    sayJumpFailed("a failure");
    await screen.findByText("a failure");
    clearJumpToast();
    // Nor after it is forgotten.
    clearJumpToast();

    await settled("a failure");
    expect(shown("something else")).toBe(1);
  });

  it("is not brought back by a jump after the reader closed it", async () => {
    render(<Toaster />);
    sayJumpFailed("a failure");
    await screen.findByText("a failure");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await settled("a failure");

    clearJumpToast();
    await sleep(100);

    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
  });
});

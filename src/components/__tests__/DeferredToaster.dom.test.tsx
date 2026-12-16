// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { DeferredToaster } from "@/components/DeferredToaster";

// A deploy removed the toast chunk: its import rejects.
vi.mock("@/components/ui/toast", () => {
  throw new TypeError(
    "Failed to fetch dynamically imported module: /assets/toast-Ab12Cd34.js",
  );
});

afterEach(() => {
  cleanup();
  delete window.__yapRecover;
});

it("renders nothing and hands the failure to recovery when the toaster cannot load", async () => {
  const recover = vi.fn(() => {
    throw new Error("recovery broke");
  });
  window.__yapRecover = recover;
  const { container } = render(<DeferredToaster />);
  await vi.waitFor(() => expect(recover).toHaveBeenCalledTimes(1));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(container.innerHTML).toBe("");
});

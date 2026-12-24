// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
});

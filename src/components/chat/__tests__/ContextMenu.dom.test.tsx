// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import ContextMenu from "../ContextMenu";

function openRow(onClose = vi.fn()) {
  const onClick = vi.fn();
  render(
    <ContextMenu
      x={10}
      y={10}
      onClose={onClose}
      items={[{ label: "Mute", checked: false, closeOnClick: false, onClick }]}
    />,
  );
  return { onClick, row: screen.getByRole("menuitemcheckbox") };
}

function press(row: HTMLElement, detail: number) {
  const took = fireEvent.mouseDown(row, { detail });
  fireEvent.mouseUp(row, { detail });
  fireEvent.click(row, { detail });
  return took;
}

// Opened by a left click, the menu can lie under the pointer, so the second
// click of a double click arrives on a row.
describe("ContextMenu and a double click", () => {
  it("presses nothing with the presses that follow the opening one", () => {
    const onClose = vi.fn();
    const { onClick, row } = openRow(onClose);

    expect(press(row, 2)).toBe(false);
    expect(press(row, 3)).toBe(false);
    expect(onClick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    press(row, 1);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("takes the keyboard at once", () => {
    const { onClick, row } = openRow();
    fireEvent.click(row, { detail: 0 });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("leaves a double click on an open menu alone", () => {
    const { onClick, row } = openRow();
    press(row, 1);
    press(row, 2);
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});

describe("ContextMenu", () => {
  it("renders no portal markup or layout-effect warning during SSR", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      expect(
        renderToString(
          <ContextMenu
            x={10}
            y={10}
            onClose={() => {}}
            items={[{ label: "Action", onClick: () => {} }]}
          />,
        ),
      ).toBe("");
      expect(consoleError).not.toHaveBeenCalledWith(
        expect.stringContaining("useLayoutEffect does nothing on the server"),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("focuses the first item after the portal mounts during hydration", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(
      <ContextMenu
        x={10}
        y={10}
        onClose={() => {}}
        items={[{ label: "Action", onClick: () => {} }]}
      />,
    );
    document.body.appendChild(container);
    let root: Root | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(
          container,
          <ContextMenu
            x={10}
            y={10}
            onClose={() => {}}
            items={[{ label: "Action", onClick: () => {} }]}
          />,
        );
      });
      expect(screen.getByRole("menuitem", { name: "Action" })).toHaveFocus();
    } finally {
      act(() => root?.unmount());
      container.remove();
    }
  });

  it("provides menu semantics, initial focus, and keyboard navigation", () => {
    const onClose = vi.fn();
    render(
      <ContextMenu
        x={10}
        y={10}
        onClose={onClose}
        items={[
          { label: "First", onClick: vi.fn() },
          { label: "Second", onClick: vi.fn() },
        ]}
      />,
    );

    const menu = screen.getByRole("menu");
    const first = screen.getByRole("menuitem", { name: "First" });
    const second = screen.getByRole("menuitem", { name: "Second" });

    expect(first).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("moves focus into a submenu and restores it to the parent item", async () => {
    const onClose = vi.fn();
    render(
      <ContextMenu
        x={10}
        y={10}
        onClose={onClose}
        items={[
          {
            key: "more",
            label: "More",
            onClick: vi.fn(),
            submenu: (
              <div>
                <button type="button" role="menuitem">
                  Sub action
                </button>
              </div>
            ),
          },
        ]}
      />,
    );

    const parent = screen.getByRole("menuitem", { name: "More" });
    expect(parent).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.keyDown(parent, { key: "ArrowRight" });

    const submenuItem = await screen.findByRole("menuitem", {
      name: "Sub action",
    });
    expect(screen.getAllByRole("menu")).toHaveLength(2);
    await waitFor(() => expect(submenuItem).toHaveFocus());

    fireEvent.keyDown(submenuItem, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("menuitem", { name: "Sub action" }),
    ).not.toBeInTheDocument();
    expect(parent).toHaveFocus();
  });

  it("restores focus to the context-menu opener when the menu closes", () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open menu
          </button>
          {open ? (
            <ContextMenu
              x={10}
              y={10}
              onClose={() => setOpen(false)}
              items={[{ label: "Action", onClick: () => {} }]}
            />
          ) : null}
        </>
      );
    }

    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open menu" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Action" }), {
      key: "Escape",
    });
    expect(opener).toHaveFocus();
  });
});

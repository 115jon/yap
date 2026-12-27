// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const custom = vi.hoisted(() => vi.fn());

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  const realCustom = actual.toast.custom.bind(actual.toast);
  actual.toast.custom = (...args: Parameters<typeof realCustom>) => {
    custom(...args);
    return realCustom(...args);
  };
  return actual;
});

import {
  TOAST_DURATION_MS,
  Toaster,
  copyToClipboard,
  measureToastClearance,
  toast,
} from "../toast";
import { ChatJumpToPresent } from "@/components/chat/ChatJumpToPresent";
import { callControlsRef } from "@/components/chat/floating/call-controls";

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  custom.mockClear();
});

describe("toast", () => {
  it("renders a card in sonner's live region, with a dismiss button in a z-80 stack", async () => {
    const { container } = render(<Toaster />);
    act(() => {
      toast.success("Server ID copied");
    });

    const text = await screen.findByText("Server ID copied");
    // One announcer only: sonner's aria-live section, no nested role=status.
    expect(text.closest("[aria-live]")).not.toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
    const stack = document.querySelector<HTMLElement>("[data-sonner-toaster]");
    expect(stack?.style.zIndex).toBe("80");
    expect(container).toBeTruthy();
  });

  it("lasts 4s for success and info, and errors stay until dismissed", () => {
    render(<Toaster />);
    act(() => {
      toast.success("Copied");
      toast.info("Heads up");
      toast.error("Unable to ban this member.");
    });
    const durations = custom.mock.calls.map((call) => call[1]?.duration);
    expect(durations).toEqual([
      TOAST_DURATION_MS,
      TOAST_DURATION_MS,
      Number.POSITIVE_INFINITY,
    ]);
    expect(TOAST_DURATION_MS).toBe(4000);
  });

  it("dismiss removes the toast", async () => {
    render(<Toaster />);
    act(() => {
      toast.error("Upload failed");
    });
    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    act(() => dismiss.click());
    await waitFor(() =>
      expect(screen.queryByText("Upload failed")).not.toBeInTheDocument(),
    );
  });

  it("measures clearance above the composer / tab bar", () => {
    const composer = document.createElement("div");
    composer.setAttribute("data-floating-avoid", "");
    document.body.appendChild(composer);
    const vh = window.innerHeight;
    composer.getBoundingClientRect = () =>
      ({
        top: vh - 72,
        bottom: vh,
        left: 0,
        right: 390,
        width: 390,
        height: 72,
      }) as DOMRect;

    expect(measureToastClearance()).toBe(72);
    expect(
      document.documentElement.style.getPropertyValue("--rm-toast-clearance"),
    ).toBe("72px");
    composer.remove();
  });

  /** Puts `el` at these heights, as a box 140px wide. */
  function placeAt(el: Element, top: number, bottom: number) {
    el.getBoundingClientRect = () =>
      ({
        top,
        bottom,
        left: 125,
        right: 265,
        width: 140,
        height: bottom - top,
      }) as DOMRect;
  }

  function marked(attribute: string, top: number, bottom: number) {
    const el = document.createElement("div");
    el.setAttribute(attribute, "");
    placeAt(el, top, bottom);
    document.body.appendChild(el);
    onTestFinished(() => {
      el.remove();
    });
  }

  /** The real button's box, placed at these heights. */
  function jumpButton(top: number, bottom: number) {
    const view = render(
      <ChatJumpToPresent isDetached onJumpToPresent={() => {}} />,
    );
    const box = screen.getByRole("button", {
      name: "Jump to present",
    }).parentElement!;
    placeAt(box, top, bottom);
    return { box, ...view };
  }

  it("measures clearance above the jump to present button", () => {
    const vh = window.innerHeight;
    marked("data-floating-avoid", vh - 72, vh);
    expect(measureToastClearance()).toBe(72);

    const { box, unmount } = jumpButton(vh - 112, vh - 80);
    expect(box).toHaveAttribute("data-toast-avoid", "");
    expect(measureToastClearance()).toBe(112);

    unmount();
    expect(measureToastClearance()).toBe(72);
  });

  it("measures clearance above that button however high it sits", () => {
    const vh = window.innerHeight;
    const composer = vh / 2;
    marked("data-floating-avoid", composer, vh);

    jumpButton(composer - 40, composer - 8);

    expect(composer - 8).toBeLessThan(vh * (2 / 3));
    expect(measureToastClearance()).toBe(vh - (composer - 40));
  });

  it("leaves other marked chrome above the bottom third alone", () => {
    const vh = window.innerHeight;
    marked("data-floating-avoid", vh / 2 - 40, vh / 2);

    expect(measureToastClearance()).toBe(0);
  });

  function dock(top: number, bottom: number) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    placeAt(el, top, bottom);
    const remove = callControlsRef(el)!;
    onTestFinished(() => {
      remove();
      el.remove();
    });
    return { el, remove };
  }

  function stack(...heights: number[]) {
    const list = document.createElement("ol");
    list.className = "rm-toaster";
    list.setAttribute("data-sonner-toaster", "");
    placeAt(list, window.innerHeight, window.innerHeight);
    for (const height of heights) {
      const item = document.createElement("li");
      item.setAttribute("data-sonner-toast", "");
      item.dataset.visible = "true";
      const face = document.createElement("div");
      face.dataset.kind = "error";
      Object.defineProperty(face, "offsetHeight", { value: height });
      item.appendChild(face);
      list.appendChild(item);
    }
    document.body.appendChild(list);
    onTestFinished(() => {
      list.remove();
    });
    return list;
  }

  it("measures a dock including its safe area without moving the controls", () => {
    const h = window.innerHeight;
    stack(68);
    const style = document.documentElement.style;
    const old = style.getPropertyValue("--safe-area-bottom");
    onTestFinished(() => {
      style.setProperty("--safe-area-bottom", old);
    });
    dock(h - 165, h - 93);
    expect(measureToastClearance()).toBe(0);
    style.setProperty("--safe-area-bottom", "34px");
    expect(measureToastClearance()).toBe(165);
  });

  it("clears a higher bar when clearing a lower one would land on it", () => {
    const h = window.innerHeight;
    stack(68);
    dock(h - 160, h - 88);
    dock(h - 72, h);
    expect(measureToastClearance()).toBe(160);
    expect(measureToastClearance()).toBe(160);
  });

  it("keeps a clear DM toast by the composer, but clears the lower video dock", () => {
    const h = window.innerHeight;
    stack(68);
    marked("data-floating-avoid", h - 66, h);
    const { el } = dock(h - 276, h - 204);
    expect(measureToastClearance()).toBe(66);
    placeAt(el, h - 195, h - 123);
    expect(measureToastClearance()).toBe(195);
  });

  it("reserves the height of a description and all three expanded cards, including gaps", () => {
    const h = window.innerHeight;
    const list = stack(68, 68, 110);
    dock(h - 330, h - 268);
    expect(measureToastClearance()).toBe(330);
    expect(list.children[1]).not.toHaveAttribute("data-toast-overflow");
    expect(list.children[2]).toHaveAttribute("data-toast-overflow");
    list.lastElementChild!.setAttribute("data-removed", "true");
    expect(measureToastClearance()).toBe(0);
    list.lastElementChild!.removeAttribute("data-removed");
    list.lastElementChild!.setAttribute("data-visible", "false");
    expect(measureToastClearance()).toBe(0);
  });

  it("does not lift a desktop toast for controls in another column", () => {
    const h = window.innerHeight;
    const list = stack(68);
    list.getBoundingClientRect = () =>
      ({ left: 400, right: 760, width: 360 }) as DOMRect;
    dock(h - 72, h);
    expect(measureToastClearance()).toBe(0);
  });

  it("keeps the top of a tall toast reachable if neither side has room", () => {
    const h = window.innerHeight;
    stack(h - 40);
    dock(h - 72, h);
    expect(measureToastClearance()).toBe(28);
  });

  it("keeps the expanded stack below the status bar on a short DM screen", () => {
    vi.stubGlobal("innerHeight", 500);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const h = window.innerHeight;
    const style = document.documentElement.style;
    const old = style.getPropertyValue("--safe-area-top");
    onTestFinished(() => {
      style.setProperty("--safe-area-top", old);
    });
    stack(68, 68, 68);
    marked("data-floating-avoid", h - 66, h);
    dock(h - 276, h - 204);
    style.setProperty("--safe-area-top", "44px");
    expect(measureToastClearance()).toBe(224);
  });

  function showStickyError() {
    const heights = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(68);
    const rects = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        left: 0,
        right: 390,
        width: 390,
        height: 0,
      } as DOMRect);
    onTestFinished(() => {
      heights.mockRestore();
      rects.mockRestore();
    });
    render(<Toaster />);
    act(() => {
      toast.error("Couldn't connect your audio. Leave and join again.");
    });
    return screen.findByText(
      "Couldn't connect your audio. Leave and join again.",
    );
  }

  const clearance = () =>
    document.documentElement.style.getPropertyValue("--rm-toast-clearance");

  it("measures the error once Sonner inserts it over a mounted dock", async () => {
    const h = window.innerHeight;
    dock(h - 72, h);
    await showStickyError();
    await waitFor(() => expect(clearance()).toBe("72px"));
  });

  it("rechecks a sticky error when the dock appears and disappears without resizing", async () => {
    const h = window.innerHeight;
    await showStickyError();
    expect(clearance()).toBe("0px");
    const { remove } = dock(h - 72, h);
    await waitFor(() => expect(clearance()).toBe("72px"));
    remove();
    await waitFor(() => expect(clearance()).toBe("0px"));
  });

  it("follows a mounted DM dock when the stage grows for video and shrinks again", async () => {
    const h = window.innerHeight;
    const stage = document.createElement("section");
    document.body.appendChild(stage);
    onTestFinished(() => {
      stage.remove();
      vi.unstubAllGlobals();
    });
    const observed = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private notify: () => void) {}
        observe(el: Element) {
          observed.set(el, this.notify);
        }
        disconnect() {
          observed.clear();
        }
      },
    );
    marked("data-floating-avoid", h - 66, h);
    const { el } = dock(h - 276, h - 204);
    stage.appendChild(el);
    await showStickyError();
    expect(clearance()).toBe("66px");
    placeAt(el, h - 195, h - 123);
    observed.get(stage)?.();
    expect(clearance()).toBe("195px");
    placeAt(el, h - 276, h - 204);
    observed.get(stage)?.();
    expect(clearance()).toBe("66px");
  });

  it("copyToClipboard confirms success and reports a blocked clipboard", async () => {
    render(<Toaster />);
    const writeText = vi.fn().mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await act(async () => {
      expect(await copyToClipboard("abc", "User ID copied")).toBe(true);
    });
    expect(writeText).toHaveBeenCalledWith("abc");
    expect(await screen.findByText("User ID copied")).toBeInTheDocument();

    writeText.mockRejectedValueOnce(new Error("NotAllowedError"));
    await act(async () => {
      expect(await copyToClipboard("abc")).toBe(false);
    });
    expect(await screen.findByText(/Couldn't copy/)).toBeInTheDocument();
  });
});

describe("join toast", () => {
  it("is a card-wide open target with Join and Dismiss beside it, lasting 6s", async () => {
    const onOpen = vi.fn();
    const onJoin = vi.fn();
    render(<Toaster />);
    act(() => {
      toast.join("Ana joined", {
        id: "voice-join:ch",
        description: "Lounge",
        media: <span data-testid="faces" />,
        openLabel: "Ana joined Lounge",
        onOpen,
        action: { label: "Join", onClick: onJoin },
      });
    });
    expect(custom.mock.calls[0]?.[1]?.duration).toBeGreaterThanOrEqual(6000);
    expect(custom.mock.calls[0]?.[1]?.duration).toBeLessThanOrEqual(6001);
    expect(await screen.findByTestId("faces")).toBeInTheDocument();
    expect(
      document.querySelector('[data-kind="join"] [data-slot="led"]'),
    ).not.toBeNull();

    act(() => screen.getByRole("button", { name: "Join" }).click());
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByText("Ana joined")).not.toBeInTheDocument(),
    );
  });

  it("opens from the card's body and dismisses", async () => {
    const onOpen = vi.fn();
    render(<Toaster />);
    act(() => {
      toast.join("Ana joined", {
        id: "voice-join:ch2",
        description: "Lounge",
        openLabel: "Ana joined Lounge in Ralph HQ",
        onOpen,
      });
    });
    const open = await screen.findByRole("button", {
      name: "Ana joined Lounge in Ralph HQ",
    });
    expect(screen.queryByRole("button", { name: "Join" })).toBeNull();
    act(() => open.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByText("Ana joined")).not.toBeInTheDocument(),
    );
  });

  it("rewrites in place under the same id: no remount, and the time refills", async () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      render(<Toaster />);
      const show = (message: string) =>
        act(() => {
          toast.join(message, {
            id: "voice-join:ch3",
            description: "Lounge",
            media: <span data-testid="faces" />,
            onClose,
          });
        });
      show("Ana joined");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      const faces = screen.getByTestId("faces");
      const bar = () => document.querySelector(".rm-toast-time");
      const firstBar = bar();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      show("Ana and Ben joined");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      // The same card, the same media node, a fresh bar.
      expect(screen.getByText("Ana and Ben joined")).toBeInTheDocument();
      expect(screen.getByTestId("faces")).toBe(faces);
      expect(bar()).not.toBe(firstBar);
      expect(document.querySelectorAll('[data-kind="join"]')).toHaveLength(1);

      // 5s after the rewrite it is still up (6s from the first show is gone).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByText("Ana and Ben joined")).toBeInTheDocument();

      // A second rewrite refills again, even though the duration is the same.
      show("Ana and 2 others joined");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("join toast under the pointer", () => {
  it("refills the time on a rewrite even after a hover paused it", async () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      render(<Toaster />);
      const show = (message: string) =>
        act(() => {
          toast.join(message, {
            id: "voice-join:hover",
            description: "Lounge",
            onClose,
          });
        });
      show("Ana joined");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      const stack = document.querySelector<HTMLElement>(
        "[data-sonner-toaster]",
      )!;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      // Hover holds the timer with 2s left.
      fireEvent.mouseEnter(stack);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(onClose).not.toHaveBeenCalled();

      show("Ana and Ben joined");
      fireEvent.mouseLeave(stack);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      // Without a refill only 2s would have been left.
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("toast for the signed-in account", () => {
  /** The account's toast and an app-level one, with no chat on screen. */
  async function showToasts() {
    const state = await import("@/lib/auth-state");
    localStorage.clear();
    state.resetAuthStateForTests();
    const signedIn = await state.transition(0, {
      state: "signed-in",
      token: "tok_a",
      userId: "user-a",
    });
    expect(signedIn.ok).toBe(true);
    render(<Toaster />);
    act(() => {
      toast.info("A mention only this account may read", { account: true });
      toast.info("A new version of Yap is ready");
    });
    await screen.findByText("A mention only this account may read");
    return state;
  }

  /** Whether the account's toast is on screen. */
  function accountToastShown() {
    const card = screen.queryByText("A mention only this account may read");
    return card !== null && card.closest("[hidden]") === null;
  }

  /** Whether the account's toast is on screen as the event reaches `target`. */
  function shownDuring(target: EventTarget, type: string) {
    let shown: boolean | undefined;
    target.addEventListener(type, () => {
      shown = accountToastShown();
    });
    return () => shown;
  }

  it("goes when the account does, on any route, and leaves the app's", async () => {
    const state = await showToasts();
    const during = shownDuring(state.accountSignal(), "abort");

    await act(async () => {
      await state.transition(state.readAuthState()!.rev, {
        state: "signed-in",
        token: "tok_b",
        userId: "user-b",
      });
    });

    // Gone as the account goes, not after an exit animation.
    expect(during()).toBe(false);
    expect(
      screen.queryByText("A mention only this account may read"),
    ).toBeNull();
    expect(
      screen.getByText("A new version of Yap is ready"),
    ).toBeInTheDocument();
  });

  it("goes when a render finds the account gone, without flushing React inside that render", async () => {
    const state = await showToasts();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // Another tab's write whose storage event hasn't arrived yet: the next
    // read of the record, here in a render, finds the new account.
    const current = state.readAuthState()!;
    localStorage.setItem(
      "yap:auth",
      JSON.stringify({
        state: "signed-in",
        token: "tok_b",
        userId: "user-b",
        rev: current.rev + 1,
        nonce: crypto.randomUUID(),
        epoch: current.rev + 1,
      }),
    );
    let shownInRender: boolean | undefined;
    function ReadsTheRecord() {
      state.readAuthState();
      shownInRender = accountToastShown();
      return null;
    }

    try {
      render(<ReadsTheRecord />);

      // Hidden in the render that found it, not after an exit animation.
      expect(shownInRender).toBe(false);
      await waitFor(() =>
        expect(
          screen.queryByText("A mention only this account may read"),
        ).toBeNull(),
      );
      expect(
        screen.getByText("A new version of Yap is ready"),
      ).toBeInTheDocument();
      expect(
        errors.mock.calls.filter((call) => /flushSync/.test(String(call[0]))),
      ).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  it("keeps a toast shown while the account's end is dispatched", async () => {
    const state = await import("@/lib/auth-state");
    localStorage.clear();
    state.resetAuthStateForTests();
    await state.transition(0, {
      state: "signed-in",
      token: "tok_a",
      userId: "user-a",
    });
    render(<Toaster />);
    // A call bound to the account before any account toast was shown, as a
    // voice socket is: it hears the end first and says the call ended.
    state.accountSignal().addEventListener("abort", () => {
      toast.info("Voice disconnected", { account: true });
    });
    act(() => {
      toast.info("A mention only this account may read", { account: true });
    });
    await screen.findByText("A mention only this account may read");

    await act(async () => {
      await state.transition(state.readAuthState()!.rev, {
        state: "signed-in",
        token: "tok_b",
        userId: "user-b",
      });
    });

    expect(
      screen.queryByText("A mention only this account may read"),
    ).toBeNull();
    const notice = await screen.findByText("Voice disconnected");
    expect(notice.closest("[hidden]")).toBeNull();
    // Still there once React has emptied the old account's cards.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(
      screen.getByText("Voice disconnected").closest("[hidden]"),
    ).toBeNull();
  });

  it("goes before the page is put away in the back/forward cache", async () => {
    await showToasts();
    const during = shownDuring(window, "pagehide");

    act(() => {
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      );
    });

    // Gone as the account goes, not after an exit animation.
    expect(during()).toBe(false);
    expect(
      screen.queryByText("A mention only this account may read"),
    ).toBeNull();
    expect(
      screen.getByText("A new version of Yap is ready"),
    ).toBeInTheDocument();
  });
});

// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { leaveForSignIn, useBackButton } from "../useBackButton";

function Panel({ onBack }: { onBack: () => boolean }) {
  useBackButton(onBack, true);
  return null;
}

async function settle() {
  // releaseHistoryEntry pops after a 10 ms timer. Short steps: on a busy machine
  // one long wait can end before the pop, both being due in the same round.
  for (let i = 0; i < 4; i++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

/** The page change itself, which jsdom does not do. */
function stubPageChange() {
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  return replace;
}
afterEach(() => vi.unstubAllGlobals());

// First in the file: the listener it looks for stays on the window.
it("goes to the sign-in again only when the page left for it is shown from the cache", () => {
  const replace = stubPageChange();
  const show = (persisted: boolean) =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted }));
  show(true);
  expect(replace).not.toHaveBeenCalled();
  // Both redirects of one sign-out.
  leaveForSignIn();
  leaveForSignIn();
  expect(replace.mock.calls).toEqual([["/sign-in"], ["/sign-in"]]);
  replace.mockClear();
  show(false);
  expect(replace).not.toHaveBeenCalled();
  show(true);
  expect(replace.mock.calls).toEqual([["/sign-in"]]);
});

describe("useBackButton", () => {
  it("pops its own history entry when the panel closes", async () => {
    window.history.replaceState(null, "", "/people/u1");
    const go = vi.spyOn(window.history, "go");
    const view = render(<Panel onBack={() => true} />);
    expect(window.history.state).toMatchObject({ backHandlerOpen: true });
    view.unmount();
    await settle();
    expect(go).toHaveBeenCalledWith(-1);
    go.mockRestore();
  });

  it.each(["the panel closes first", "the page change comes first"])(
    "starts no step back during a page change (%s)",
    async (order) => {
      stubPageChange();
      window.history.replaceState(null, "", "/people/u1");
      const go = vi.spyOn(window.history, "go");
      const view = render(<Panel onBack={() => true} />);
      if (order === "the panel closes first") view.unmount();
      leaveForSignIn();
      view.unmount();
      await settle();
      expect(go).not.toHaveBeenCalled();
      go.mockRestore();
    },
  );

  it("gives a later panel its own entry when the page change failed", async () => {
    stubPageChange();
    window.history.replaceState(null, "", "/people/u1");
    const first = render(<Panel onBack={() => true} />);
    leaveForSignIn();
    first.unmount();
    await settle();
    const entries = window.history.length;
    const onBack = vi.fn(() => true);
    const view = render(<Panel onBack={onBack} />);
    expect(window.history.length).toBe(entries + 1);
    act(() => window.history.back());
    await settle();
    expect(onBack).toHaveBeenCalledOnce();
    view.unmount();
    await settle();
  });

  it("does not undo a navigation pushed while the panel was open", async () => {
    // The admin console's bounce: a panel open on /people/u1, a click on
    // Live pushes /live, the panel unmounts, and its cleanup used to run
    // history.go(-1), which popped /live and landed back on the person.
    window.history.replaceState(null, "", "/people/u1");
    const go = vi.spyOn(window.history, "go");
    const view = render(<Panel onBack={() => true} />);
    window.history.pushState({ route: "live" }, "", "/live");
    view.unmount();
    await settle();
    expect(go).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/live");
    go.mockRestore();
  });
});

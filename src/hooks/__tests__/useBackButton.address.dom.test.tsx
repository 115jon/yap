// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carryAddressOnOwnStep, useBackButton } from "../useBackButton";

// The router and its browser history run for real. This one is added first, as
// in src/router.tsx: listeners run in the order they were added.
carryAddressOnOwnStep();

const FIRST = "/chat/server-1/first";
const OPEN = "/chat/@me/open";
const LIVE = "/live";
const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
// In short steps: on a busy machine one long wait can end before the step back
// that it waits for, because both timers are due in the same round.
const settle = async () => {
  for (let i = 0; i < 4; i++) await wait(10);
};

/** Every address the router loaded, and every one its history told it. */
let loaded: string[] = [];
let told: string[] = [];

function startRouter() {
  const root = createRootRoute();
  const note = ({ location }: { location: { pathname: string } }) => {
    loaded.push(decodeURIComponent(location.pathname));
  };
  const at = (path: string) =>
    createRoute({ getParentRoute: () => root, path, loader: note });
  const history = createBrowserHistory();
  const router = createRouter({
    history,
    routeTree: root.addChildren([at("/chat/$server/$channel"), at(LIVE)]),
  });
  history.subscribe(({ location }) => told.push(location.pathname));
  render(<RouterProvider router={router} />);
  return router;
}
let router: ReturnType<typeof startRouter>;
const here = () => decodeURIComponent(window.location.pathname);
const routerAt = () => decodeURIComponent(router.state.location.pathname);
/** As a chat switch does (silentPush): only the address changes. */
const switchChat = () => window.history.replaceState(null, "", OPEN);
const pressBack = async () => {
  act(() => window.history.go(-1));
  await settle();
};

beforeEach(async () => {
  window.history.pushState(null, "", FIRST);
  router = startRouter();
  await settle();
});

afterEach(async () => {
  vi.restoreAllMocks();
  cleanup();
  await settle();
  router.history.destroy();
});

describe("the address once the last back handler goes", () => {
  const panel = () => renderHook(() => useBackButton(() => true));

  it("stays the open chat's, and the router never hears of the first", async () => {
    const key = window.history.state.__TSR_key as string;
    const { unmount } = panel();
    act(switchChat);
    await settle();
    const entries = window.history.length;
    loaded = [];
    told = [];
    unmount();
    await settle();
    expect(here()).toBe(OPEN);
    expect(routerAt()).toBe(OPEN);
    expect(loaded).toEqual([OPEN]);
    expect(told).not.toContain(FIRST);
    expect(window.history.length).toBe(entries);
    expect(key).toEqual(expect.any(String));
    expect(window.history.state.__TSR_key).toBe(key);
  });

  it("stays on a route that replaced the one below the panel", async () => {
    const { unmount } = panel();
    act(() => router.history.replace(LIVE));
    await settle();
    loaded = [];
    unmount();
    await settle();
    expect(here()).toBe(LIVE);
    expect(routerAt()).toBe(LIVE);
    expect(loaded).not.toContain(FIRST);
  });

  it("writes nothing when nothing changed", async () => {
    const { unmount } = panel();
    await settle();
    const replace = vi.spyOn(History.prototype, "replaceState");
    unmount();
    await settle();
    expect(replace).not.toHaveBeenCalled();
    expect(here()).toBe(FIRST);
  });

  it("leaves a page alone that is pushed before the pop arrives", async () => {
    const { unmount } = panel();
    act(switchChat);
    await settle();
    const go = window.history.go.bind(window.history);
    vi.spyOn(window.history, "go").mockImplementationOnce((delta) => {
      go(delta);
      window.history.pushState(null, "", LIVE);
    });
    unmount();
    await settle();
    const landed = here();
    expect([LIVE, OPEN]).toContain(landed);
    // Whatever the browser made of it, each entry still has its own address.
    if (landed === LIVE) await pressBack();
    expect(here()).toBe(OPEN);
    await pressBack();
    expect(here()).toBe(FIRST);
  });

  it("leaves a pushed page alone that the pop lands on", async () => {
    const { unmount } = panel();
    act(switchChat);
    await settle();
    const go = window.history.go.bind(window.history);
    vi.spyOn(window.history, "go").mockImplementationOnce((delta) => {
      // A browser counts from the page that is open when it gets to the go;
      // jsdom would drop the go on a push, so the pushes come first here.
      window.history.pushState(null, "", LIVE);
      window.history.pushState(null, "", `${LIVE}?second`);
      go(delta);
    });
    unmount();
    await settle();
    // One back from the second page, not from our entry.
    expect(here() + window.location.search).toBe(LIVE);
    await pressBack();
    expect(here()).toBe(OPEN);
    await pressBack();
    expect(here()).toBe(FIRST);
  });

  it("is right when another panel opens before the step back arrives", async () => {
    const key = window.history.state.__TSR_key as string;
    const { unmount } = panel();
    act(switchChat);
    await settle();
    const step = vi.spyOn(window.history, "go").mockReturnValueOnce();
    unmount();
    await settle();
    expect(step).toHaveBeenCalledWith(-1);
    panel();
    // Chromium still lands on the entry below the first panel's.
    act(() => window.history.go(-2));
    await settle();
    expect(here()).toBe(OPEN);
    expect(window.history.state.__TSR_key).toBe(key);
  });

  it.each([
    ["throws", 0],
    ["does nothing", 1_050],
  ])("is not kept for a later Back when go %s", async (how, later) => {
    const { unmount } = panel();
    act(switchChat);
    await settle();
    vi.spyOn(window.history, "go").mockImplementationOnce(() => {
      if (how === "throws") throw new Error("refused");
    });
    unmount();
    await settle();
    await wait(later);
    expect(here()).toBe(OPEN);
    await pressBack();
    expect(here()).toBe(FIRST);
  });
});

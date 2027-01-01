// @vitest-environment jsdom

import { createRootRoute } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../routeTree.gen", () => ({ routeTree: createRootRoute() }));
vi.mock("../components/PageState", () => ({
  NotFoundPage: () => null,
  RouteErrorPage: () => null,
}));

const popstateListeners = () => {
  const add = vi.spyOn(window, "addEventListener");
  return () =>
    add.mock.calls.filter(([type]) => String(type) === "popstate").map(String);
};

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("adds the address listener once, before the router's", async () => {
  const { createRouter } = await import("../router");
  const added = popstateListeners();
  const first = createRouter();
  const [ours, routers, ...rest] = added();
  expect(ours).toContain("ownStep");
  expect(routers).not.toContain("ownStep");
  expect(rest).toEqual([]);
  const second = createRouter();
  expect(added().filter((listener) => listener.includes("ownStep"))).toEqual([
    ours,
  ]);
  first.history.destroy();
  second.history.destroy();
});

it("adds no listener on the server", async () => {
  const { carryAddressOnOwnStep } = await import("../hooks/useBackButton");
  const added = popstateListeners();
  vi.stubGlobal("window", undefined);
  carryAddressOnOwnStep();
  expect(added()).toEqual([]);
});

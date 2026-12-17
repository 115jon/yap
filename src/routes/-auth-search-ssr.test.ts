/**
 * The server renders a URL only in the form the router would write it: a
 * route whose `validateSearch` adds a key (a default such as
 * `auth_failed: false`) gets a 307 to that form instead of the page. Each
 * route that validates its search is loaded here as the server loads it.
 */

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { Route as ActivateRoute } from "./activate";
import { Route as SignInRoute } from "./sign-in";
import { Route as SignUpRoute } from "./sign-up";

/** The router as the server runs it for `url`, after its load. */
async function serverLoad(url: string) {
  const root = createRootRoute();
  const routeTree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/sign-in",
      validateSearch: SignInRoute.options.validateSearch,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/sign-up",
      validateSearch: SignUpRoute.options.validateSearch,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/activate",
      validateSearch: ActivateRoute.options.validateSearch,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
    isServer: true,
  });
  await router.load();
  return router.state;
}

describe("auth routes rendered on the server", () => {
  it.each([
    "/sign-in",
    "/sign-in?auth_failed=true",
    "/sign-in?redirect_url=%2Froom%2Fstandup",
    "/sign-in?kova_auth_code=abc123&redirect_url=%2Fchat",
    "/sign-in?ralph_auth_code=abc123",
    "/sign-in?error=oauth",
    "/sign-in?kova_auth_error=access_denied",
    "/sign-up",
    "/sign-up?redirect_url=%2Froom%2Fstandup",
    "/activate",
    "/activate?code=ABCD-EFGH",
  ])("serves %s as asked, with no redirect", async (url) => {
    const state = await serverLoad(url);

    expect(state.redirect).toBeUndefined();
    expect(state.statusCode).toBe(200);
    expect(state.location.href).toBe(url);
  });

  it("reads a failed sign-in and the params it carries", async () => {
    const state = await serverLoad(
      "/sign-in?auth_failed=true&redirect_url=%2Froom%2Fstandup",
    );

    expect(state.location.search).toEqual({
      auth_failed: true,
      redirect_url: "/room/standup",
    });
  });
});

import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { NotFoundPage, RouteErrorPage } from "./components/PageState";
import { carryAddressOnOwnStep } from "./hooks/useBackButton";
import { routeTree } from "./routeTree.gen";

export function createRouter() {
  // Before the router: Chrome calls popstate listeners in the order they were
  // added, and the router must not see the address this one corrects.
  carryAddressOnOwnStep();
  return createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    // Themed boundaries; neither renders error.message to the visitor.
    defaultErrorComponent: RouteErrorPage,
    defaultNotFoundComponent: NotFoundPage,
  });
}

// TanStack Start SSR entry expects getRouter
export const getRouter = createRouter;

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createRouter>;
  }
}

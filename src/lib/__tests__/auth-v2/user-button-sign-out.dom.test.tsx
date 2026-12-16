// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  firstToken,
  inspectFetch,
  loadAuthTab,
  publishableKey,
  readAuthRecord,
} from "./legacy-baseline";
import { installTwoTabs } from "./two-tabs";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: publishableKey,
  getKovaAuthUrl: () => window.location.origin,
  getKovaAuthConfig: () => ({
    authUrl: window.location.origin,
    publishableKey,
  }),
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform")>()),
  apiUrl: (path: string) => path,
}));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("records a sign-out from the SDK's own user menu, for this tab and the others, even when revocation fails", async () => {
  const harness = installTwoTabs();
  const other = await loadAuthTab(harness, "second");
  const tab = await loadAuthTab(harness, "first", async () => ({
    app: await import("../../app-auth-provider"),
    sdk: await import("@kova/react"),
  }));
  expect(
    await harness.run("first", () => tab.signIn(firstToken, "user-first")),
  ).toBe(true);
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      // Like fetch: an aborted signal sends nothing.
      const signal = init?.signal ?? (input instanceof Request && input.signal);
      if (signal && signal.aborted) throw signal.reason;
      const request = inspectFetch(input, init);
      requests.push(request);
      if (request.path === "/auth/revoke-session")
        return new Response(null, { status: 500 });
      if (request.path === "/api/auth/get-session" && request.bearer) {
        return Response.json({
          session: {
            id: "session",
            token: request.bearer,
            userId: "user-first",
          },
          user: {
            id: "user-first",
            name: "First",
            email: "first@example.test",
          },
        });
      }
      return Response.json(null);
    }),
  );
  const { AppAuthProvider } = tab.features!.app;
  const { UserButton } = tab.features!.sdk;
  harness.run("first", () =>
    render(
      <AppAuthProvider>
        <UserButton afterSignOutUrl="#signed-out" />
      </AppAuthProvider>,
    ),
  );

  fireEvent.click(await screen.findByRole("button", { name: "User menu" }));
  await harness.run("first", () =>
    act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    }),
  );

  await vi.waitFor(() => expect(window.location.hash).toBe("#signed-out"));
  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({ state: "signed-out" }),
  );
  expect(readAuthRecord()?.token).toBeUndefined();
  // The SDK ran every step of its sign-out under the record, none cut short.
  expect(
    requests.filter(({ path }) =>
      ["/auth/revoke-session", "/api/auth/sign-out"].includes(path),
    ),
  ).toMatchObject([
    { path: "/auth/revoke-session", bearer: firstToken },
    { path: "/api/auth/sign-out" },
  ]);
  harness.deliverStorage("second");
  expect(
    harness.run("second", () => other.desktop.getStoredKovaAuthSessionToken()),
  ).toBeNull();
  expect(harness.run("second", () => other.recovery.getAppSessionState())).toBe(
    "signed-out",
  );
});

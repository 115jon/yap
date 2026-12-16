import { fireEvent, render, screen } from "@testing-library/react";
import { expect, vi } from "vitest";
import { firstToken, inspectFetch, loadAuthTab } from "./legacy-baseline";
import { installTwoTabs } from "./two-tabs";

/**
 * Two tabs signed in, the first showing the SDK's own user menu. Revocation
 * never answers; with `yapHangs`, neither does the report to Yap.
 */
export async function signedInTabs({ yapHangs = false } = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harness = installTwoTabs();
  const other = await loadAuthTab(
    harness,
    "second",
    () => import("../../auth-code-exchange"),
  );
  const tab = await loadAuthTab(harness, "first", async () => ({
    app: await import("../../app-auth-provider"),
    sdk: await import("@kova/react"),
    exchange: await import("../../auth-code-exchange"),
  }));
  expect(
    await harness.run("first", () => tab.signIn(firstToken, "user-first")),
  ).toBe(true);
  harness.deliverStorage("second");
  const requests: Array<
    ReturnType<typeof inspectFetch> & { aborted(): boolean }
  > = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const signal = init?.signal ?? (input instanceof Request && input.signal);
      if (signal && signal.aborted) throw signal.reason;
      const request = inspectFetch(input, init);
      requests.push({ ...request, aborted: () => !!signal && signal.aborted });
      // Revocation never answers; only an abort ends it.
      if (
        request.path === "/auth/revoke-session" ||
        (yapHangs && request.path === "/api/auth/sign-out" && request.bearer)
      )
        return new Promise<Response>((_, reject) =>
          signal
            ? signal.addEventListener("abort", () => reject(signal.reason))
            : undefined,
        );
      if (request.path === "/api/auth/get-session" && request.bearer)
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
  return { harness, tab, other, requests };
}

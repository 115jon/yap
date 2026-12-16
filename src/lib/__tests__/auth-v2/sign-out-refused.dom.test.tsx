// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { firstToken, publishableKey, readAuthRecord } from "./legacy-baseline";
import { signedInTabs } from "./sdk-user-menu";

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
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("tells the user when the SDK's sign-out could not start", async () => {
  const { harness, requests } = await signedInTabs();
  const { toast } = await import("@/components/ui/toast");
  // Another tab holds the record past the write's wait.
  const release = harness.holdLock("yap:auth");

  await harness.run("first", () =>
    act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  release();

  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("Couldn't sign out. Try again.", {
      id: "rm-sign-out",
    }),
  );
  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: firstToken,
  });
  expect(requests.map(({ path }) => path)).not.toContain(
    "/auth/revoke-session",
  );
});

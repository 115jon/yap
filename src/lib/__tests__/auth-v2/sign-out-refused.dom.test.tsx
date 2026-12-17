// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  firstToken,
  secondToken,
  loadAuthTab,
  publishableKey,
  readAuthRecord,
} from "./legacy-baseline";
import { signedInTabs } from "./sdk-user-menu";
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
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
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

it("tells the user when the app's own sign-out could not start", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harness = installTwoTabs();
  const tab = await loadAuthTab(
    harness,
    "first",
    () => import("../../sign-out-to-sign-in"),
  );
  await harness.run("first", () => tab.signIn(firstToken, "user-first"));
  const { toast } = await import("@/components/ui/toast");
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  const release = harness.holdLock("yap:auth");
  const signOut = vi.fn(async () => {});

  harness.run("first", () => tab.features!.signOutToSignIn(signOut));
  await vi.advanceTimersByTimeAsync(3_000);
  release();

  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("Couldn't sign out. Try again.", {
      id: "rm-sign-out",
    }),
  );
  expect(signOut).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: firstToken,
  });
});

it("says nothing when a sign-in replaced the app's own sign-out", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null)),
  );
  const harness = installTwoTabs();
  const tab = await loadAuthTab(
    harness,
    "first",
    () => import("../../sign-out-to-sign-in"),
  );
  await harness.run("first", () => tab.signIn(firstToken, "user-first"));
  const { toast } = await import("@/components/ui/toast");
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  // The SDK's own sign-out never answers.
  const signOut = vi.fn(() => new Promise<void>(() => {}));

  harness.run("first", () => tab.features!.signOutToSignIn(signOut));
  await vi.waitFor(() => expect(signOut).toHaveBeenCalled());
  expect(
    await harness.run("first", () => tab.signIn(secondToken, "user-second")),
  ).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(toast.error).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: secondToken,
  });
});

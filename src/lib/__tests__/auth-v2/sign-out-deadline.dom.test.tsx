// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  firstToken,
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

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("finishes an SDK sign-out whose revocation never answers within the deadline, in every tab", async () => {
  const { harness, tab, other, requests } = await signedInTabs();

  await harness.run("first", () =>
    act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    }),
  );
  await vi.waitFor(() =>
    expect(requests.map(({ path }) => path)).toContain("/auth/revoke-session"),
  );
  harness.deliverStorage("second");
  expect(readAuthRecord()).toMatchObject({ state: "signing-out" });
  expect(
    await harness.run("second", () =>
      other.features!.beginKovaAttempt("outbound"),
    ),
  ).toBe(false);

  await act(() => vi.advanceTimersByTimeAsync(12_000));
  harness.deliverStorage("second");

  expect(readAuthRecord()).toMatchObject({
    state: "signed-out",
    cause: "signed-out",
  });
  expect(readAuthRecord()?.token).toBeUndefined();
  const revoke = requests.find(({ path }) => path === "/auth/revoke-session");
  expect(revoke?.aborted()).toBe(true);
  for (const [name, target] of [
    ["first", tab],
    ["second", other],
  ] as const) {
    expect(harness.run(name, () => target.recovery.getAppSessionState())).toBe(
      "signed-out",
    );
    for (const kind of ["outbound", "credentials"] as const)
      expect(
        await harness.run(name, () =>
          (name === "first"
            ? tab.features!.exchange
            : other.features!
          ).beginKovaAttempt(kind),
        ),
      ).toBeInstanceOf(AbortSignal);
  }
});

it("lets another tab finish a sign-out whose own tab died", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harness = installTwoTabs();
  const other = await loadAuthTab(
    harness,
    "second",
    () => import("../../auth-code-exchange"),
  );
  const owner = await loadAuthTab(harness, "first", async () => ({
    state: await import("../../auth-state"),
  }));
  await harness.run("first", () => owner.signIn(firstToken, "user-first"));
  const { rev } = readAuthRecord()!;
  await harness.run("first", () =>
    owner.features!.state.transition(rev, {
      state: "signing-out",
      token: firstToken,
    }),
  );
  // The owner tab closes: its own timers never run.
  harness.run("first", () => owner.features!.state.resetAuthStateForTests());
  harness.deliverStorage("second");
  expect(
    await harness.run("second", () =>
      other.features!.beginKovaAttempt("credentials"),
    ),
  ).toBe(false);

  await vi.advanceTimersByTimeAsync(11_999);
  expect(readAuthRecord()?.state).toBe("signing-out");
  await vi.advanceTimersByTimeAsync(1);

  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({ state: "signed-out" }),
  );
  expect(
    await harness.run("second", () =>
      other.features!.beginKovaAttempt("credentials"),
    ),
  ).toBeInstanceOf(AbortSignal);
});

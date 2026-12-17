// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { firstToken, publishableKey } from "./legacy-baseline";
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

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function signOutFromUserMenu(harness: {
  run<T>(tab: "first", work: () => T): T;
}) {
  await harness.run("first", () =>
    act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    }),
  );
}

it("tells Yap of an SDK sign-out where AbortSignal.timeout is missing", async () => {
  const { harness, requests } = await signedInTabs();
  vi.stubGlobal(
    "AbortSignal",
    new Proxy(AbortSignal, {
      get: (target, key) =>
        key === "timeout" ? undefined : target[key as keyof typeof target],
    }),
  );

  await signOutFromUserMenu(harness);

  await vi.waitFor(() =>
    expect(requests.map(({ path }) => path)).toContain("/auth/revoke-session"),
  );
  expect(
    requests.filter(({ path }) => path === "/api/auth/sign-out"),
  ).toMatchObject([{ bearer: firstToken }]);
});

it("stops waiting on a report to Yap that never answers after 2 seconds", async () => {
  const { harness, requests } = await signedInTabs({ yapHangs: true });

  await signOutFromUserMenu(harness);
  await vi.waitFor(() =>
    expect(requests.map(({ path }) => path)).toContain("/api/auth/sign-out"),
  );
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(requests.map(({ path }) => path)).not.toContain(
    "/auth/revoke-session",
  );
  await act(() => vi.advanceTimersByTimeAsync(500));

  await vi.waitFor(() =>
    expect(requests.map(({ path }) => path)).toContain("/auth/revoke-session"),
  );
  const report = requests.find(({ path }) => path === "/api/auth/sign-out");
  expect(report?.aborted()).toBe(true);
});

it("bounds a report to Yap with no caller signal where AbortSignal.timeout is missing", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "AbortSignal",
    new Proxy(AbortSignal, {
      get: (target, key) =>
        key === "timeout" ? undefined : target[key as keyof typeof target],
    }),
  );
  const sent: AbortSignal[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((_input, init) => {
      if (init?.signal) sent.push(init.signal);
      return new Promise<Response>(() => {});
    }),
  );
  const { reportSignOutToYap } = await import("@/lib/yap-sign-out");

  let done = false;
  void reportSignOutToYap(firstToken).then(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(1_999);
  expect(sent).toHaveLength(1);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);

  expect(done).toBe(true);
  expect(sent[0]!.aborted).toBe(true);
});

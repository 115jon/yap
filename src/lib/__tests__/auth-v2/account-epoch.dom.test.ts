// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { deferred, installTwoTabs } from "./two-tabs";
import {
  firstToken,
  inspectFetch,
  loadAuthTab,
  publishableKey,
  secondToken,
} from "./legacy-baseline";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: publishableKey,
  getKovaAuthUrl: () => window.location.origin,
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform")>()),
  apiUrl: (path: string) => path,
  getApiBaseUrl: () => window.location.origin,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The first tab queues two sound-settings PATCHes for user-first; the first
 * is held in flight while the second tab signs out and the same user signs
 * back in with a new bearer. `observe` decides whether the first tab sees
 * each write as it happens or only the final record.
 */
async function sameUserSignOutThenSignIn(observe: boolean) {
  const harness = installTwoTabs();
  const first = await loadAuthTab(
    harness,
    "first",
    () => import("@/stores/useSoundSettingsStore"),
  );
  const second = await loadAuthTab(harness, "second");
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  harness.deliverStorage("second");

  const held = deferred<Response>();
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      requests.push(request);
      if (request.path === "/api/users/me" && requests.length === 1)
        return held.promise;
      return Response.json({});
    }),
  );
  const { useSoundSettingsStore } = first.features!;
  harness.run("first", () => {
    const store = useSoundSettingsStore.getState();
    store.setCurrentUser("user-first");
    store.updateSettings({ soundboardVolume: 25 });
    store.updateSettings({ soundboardVolume: 50 });
  });
  await vi.waitFor(() => expect(requests).toHaveLength(1));

  expect(await harness.run("second", () => second.signOut())).toBe(true);
  if (observe) harness.deliverStorage("first");
  expect(
    await harness.run("second", () => second.signIn(secondToken, "user-first")),
  ).toBe(true);
  if (observe) harness.deliverStorage("first");

  held.resolve(Response.json({}));
  await settle();
  await settle();
  return requests.filter(({ path }) => path === "/api/users/me");
}

it("drops queued work across a same-user sign-out and sign-in the tab observed (see docs/auth.md I2)", async () => {
  expect(await sameUserSignOutThenSignIn(true)).toEqual([
    expect.objectContaining({
      bearer: firstToken,
      body: { sound_settings: { soundboardVolume: 25 } },
    }),
  ]);
});

it("drops queued work across a same-user sign-out and sign-in a frozen tab only sees as one change (see docs/auth.md I2)", async () => {
  expect(await sameUserSignOutThenSignIn(false)).toEqual([
    expect.objectContaining({
      bearer: firstToken,
      body: { sound_settings: { soundboardVolume: 25 } },
    }),
  ]);
});

it("keeps the account signal through a rotation confirmed for the same user (see docs/auth.md I2)", async () => {
  const harness = installTwoTabs();
  const first = await loadAuthTab(harness, "first");
  const second = await loadAuthTab(harness, "second");
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  const state = await harness.run("first", () => import("../../auth-state"));
  const owner = harness.run("first", () => state.accountSignal());

  expect(
    await harness.run("second", () => second.signIn(secondToken, "user-first")),
  ).toBe(true);
  harness.run("first", () => state.readAuthState());
  expect(owner.aborted).toBe(false);

  await harness.run("second", () => second.desktop.markAuthLogoutIntent());
  expect(
    await harness.run("second", () => second.signIn(firstToken, "user-first")),
  ).toBe(true);
  harness.run("first", () => state.readAuthState());
  expect(owner.aborted).toBe(true);
});

it("logs a request dropped by an account change as dropped, not as a network failure", async () => {
  const harness = installTwoTabs();
  const first = await loadAuthTab(
    harness,
    "first",
    () => import("../../api-client"),
  );
  const second = await loadAuthTab(harness, "second");
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  harness.deliverStorage("second");
  const sent = deferred<void>();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input, init) => {
      inspectFetch(input, init);
      sent.resolve();
      return new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      );
    }),
  );
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const infos = vi.spyOn(console, "log").mockImplementation(() => {});
  const request = harness.run("first", () =>
    first.features!.apiPost("/api/media/grant", {}),
  );
  await sent.promise;

  // Another tab signs this browser in as someone else: a new account.
  expect(
    await harness.run("second", () =>
      second.signIn(secondToken, "user-second"),
    ),
  ).toBe(true);
  harness.deliverStorage("first");

  await expect(request).rejects.toThrow();
  const text = (spy: typeof errors) =>
    spy.mock.calls.map((call) => call.join(" ")).join("\n");
  expect(text(errors)).not.toContain("Network request failed");
  expect(text(infos)).toContain("Request dropped");
});

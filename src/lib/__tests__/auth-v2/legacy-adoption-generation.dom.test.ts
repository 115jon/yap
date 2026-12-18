// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { deferred, installTwoTabs } from "./two-tabs";
import {
  firstToken,
  inspectFetch,
  loadAuthTab,
  publishableKey,
  readAuthRecord,
  secondToken,
} from "./legacy-baseline";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: publishableKey,
  getKovaAuthUrl: () => window.location.origin,
  getKovaAuthConfig: () => ({
    publishableKey,
    authUrl: window.location.origin,
  }),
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

const slot = `kova-auth:${publishableKey}:session-token`;

/** A tab of this build booting with only an older build's bearer stored. */
async function legacyBoot(bearer: string) {
  const harness = installTwoTabs();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => Response.json(null)),
  );
  harness.run("first", () => localStorage.setItem(slot, bearer));
  const tab = await loadAuthTab(harness, "first", async () => ({
    state: await import("../../auth-state"),
    api: await import("../../api-client"),
  }));
  return { harness, tab, features: tab.features! };
}

it("keeps work started with an older build's bearer when that bearer is taken over (see docs/auth.md I2)", async () => {
  const { harness, tab, features } = await legacyBoot(firstToken);
  // Boot work reads the bearer before the compat module takes it over.
  const owner = harness.run("first", () => {
    expect(tab.desktop.getStoredKovaAuthSessionToken()).toBe(firstToken);
    return features.state.accountSignal();
  });
  harness.run("first", () => tab.desktop.initializeDesktopAuth());
  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({
      state: "signed-in",
      token: firstToken,
    }),
  );
  expect(owner.aborted).toBe(false);
  // Naming the account keeps it too.
  await harness.run("first", () =>
    tab.recovery.noteVerifiedAppSession(firstToken, "user-first"),
  );
  expect(readAuthRecord()).toMatchObject({ userId: "user-first" });
  expect(owner.aborted).toBe(false);
  expect(
    harness.run("first", () => features.state.accountIsCurrent(owner)),
  ).toBe(true);
});

it("starts a new account when the older build's bearer changed before it was taken over (see docs/auth.md I2)", async () => {
  const { harness, tab, features } = await legacyBoot(firstToken);
  const owner = harness.run("first", () => {
    expect(tab.desktop.getStoredKovaAuthSessionToken()).toBe(firstToken);
    return features.state.accountSignal();
  });
  // An older tab signed in as someone else meanwhile.
  harness.run("first", () => {
    localStorage.setItem(slot, secondToken);
    expect(tab.desktop.getStoredKovaAuthSessionToken()).toBe(secondToken);
  });
  harness.run("first", () => tab.desktop.initializeDesktopAuth());
  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({
      state: "signed-in",
      token: secondToken,
    }),
  );
  expect(owner.aborted).toBe(true);
});

it("keeps the account on a boot with a record when the server names it (see docs/auth.md I2)", async () => {
  const harness = installTwoTabs();
  const first = await loadAuthTab(
    harness,
    "first",
    () => import("../../auth-state"),
  );
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  // A later boot of this build: the record is there from the start.
  const tab = await loadAuthTab(
    harness,
    "second",
    () => import("../../auth-state"),
  );
  const owner = harness.run("second", () => tab.features!.accountSignal());
  await harness.run("second", () =>
    tab.recovery.noteVerifiedAppSession(
      firstToken,
      "user-first",
      Date.now() + 3_600_000,
    ),
  );
  expect(readAuthRecord()).toMatchObject({
    userId: "user-first",
    expiresAt: expect.any(Number),
  });
  expect(owner.aborted).toBe(false);
});

it("logs a request dropped by an account change as dropped, not as a network failure", async () => {
  const { harness, tab, features } = await legacyBoot(firstToken);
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
    features.api.apiPost("/api/media/grant", {}),
  );
  await sent.promise;
  // Another tab signs this browser in as someone else: a new account.
  harness.run("first", () => {
    localStorage.setItem(slot, secondToken);
    tab.desktop.getStoredKovaAuthSessionToken();
  });
  harness.run("first", () => tab.desktop.initializeDesktopAuth());
  await expect(request).rejects.toThrow();
  const text = (spy: typeof errors) =>
    spy.mock.calls.map((call) => call.join(" ")).join("\n");
  expect(text(errors)).not.toContain("Network request failed");
  expect(text(infos)).toContain("Request dropped");
});

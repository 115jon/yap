// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { installTwoTabs } from "./two-tabs";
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
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const slot = `kova-auth:${publishableKey}:session-token`;

/**
 * The third tab runs the build before the auth record: origin/main's own
 * session modules, copied verbatim into ./main-build, with their storage
 * handler (handleOtherTabStorageChange) listening as it does there. The first
 * tab runs this build.
 */
async function withOldBuildTab() {
  const harness = installTwoTabs();
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      requests.push(inspectFetch(input, init));
      // The cookie can still mint: only a request would show the leak.
      if (requests.at(-1)!.path.endsWith("/session-token"))
        return Response.json({ sessionToken: "minted-from-cookie" });
      return Response.json(null);
    }),
  );
  harness.run("third", () => localStorage.setItem(slot, firstToken));
  const old = await harness.load("third", async () => ({
    recovery: await import("./main-build/app-session-recovery"),
    desktop: await import("./main-build/desktop-auth"),
  }));
  const first = await loadAuthTab(harness, "first");
  harness.run("first", () => first.desktop.initializeDesktopAuth());
  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({
      state: "signed-in",
      token: firstToken,
    }),
  );
  await harness.run("first", () =>
    first.recovery.noteVerifiedAppSession(firstToken, "user-first"),
  );
  const oldTab = () =>
    harness.run("third", () => ({
      state: old.recovery.getAppSessionState(),
      token: old.desktop.getDesktopAuthHandoffToken(),
    }));
  expect(oldTab()).toEqual({ state: "active", token: firstToken });
  /** Deliver every pending storage event to the old tab and let it act. */
  async function settleOldTab() {
    harness.deliverStorage("third");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const mints = () =>
    requests.filter(({ path }) => path.endsWith("/session-token"));
  return { harness, first, oldTab, settleOldTab, mints };
}

it("leaves an old-build tab's session alone while the record keeps that token", async () => {
  const { harness, first, oldTab, settleOldTab, mints } =
    await withOldBuildTab();

  // A renewed expiry and a second tab starting both keep the same token.
  await harness.run("first", () =>
    first.recovery.noteVerifiedAppSession(
      firstToken,
      "user-first",
      Date.now() + 3_600_000,
    ),
  );
  const second = await loadAuthTab(harness, "second");
  harness.deliverStorage("second");
  harness.run("second", () => second.desktop.initializeDesktopAuth());
  await settleOldTab();

  expect(oldTab()).toEqual({ state: "active", token: firstToken });
  expect(mints()).toEqual([]);
  // A rollback to the older build still finds the session it left.
  expect(localStorage.getItem(slot)).toBe(firstToken);
});

it("hands an old-build tab the same user's rotated token without a mint", async () => {
  const { harness, first, oldTab, settleOldTab, mints } =
    await withOldBuildTab();

  await harness.run("first", () =>
    first.desktop.acceptExplicitSignIn(secondToken, "user-first"),
  );
  await settleOldTab();

  expect(oldTab()).toEqual({ state: "active", token: secondToken });
  expect(localStorage.getItem(slot)).toBe(secondToken);
  expect(mints()).toEqual([]);
});

it("hands an old-build tab the account that switched in without a mint", async () => {
  const { harness, first, oldTab, settleOldTab, mints } =
    await withOldBuildTab();

  await harness.run("first", () =>
    first.desktop.acceptExplicitSignIn(secondToken, "user-second"),
  );
  await settleOldTab();

  expect(oldTab()).toEqual({ state: "active", token: secondToken });
  expect(localStorage.getItem(slot)).toBe(secondToken);
  expect(mints()).toEqual([]);
});

it("signs an old-build tab out, without a mint, while the cookie step never completes", async () => {
  const { harness, first, oldTab, settleOldTab, mints } =
    await withOldBuildTab();

  void harness.run("first", () => first.signOut(() => new Promise(() => {})));
  await vi.waitFor(() => expect(readAuthRecord()?.state).toBe("signing-out"));
  await settleOldTab();

  expect(oldTab()).toEqual({ state: "signed-out", token: null });
  expect(localStorage.getItem(slot)).toBeNull();
  expect(mints()).toEqual([]);
});

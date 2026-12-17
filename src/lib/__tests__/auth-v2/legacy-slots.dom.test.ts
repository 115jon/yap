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
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const slot = `kova-auth:${publishableKey}:session-token`;
const broadcastKey = "yap:logout-broadcast";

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
  return { harness, first, old, oldTab, settleOldTab, mints };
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

// The old tab's sign-out intent keeps it from minting for 60 seconds (main's
// LOGOUT_INTENT_MS). A wake after that may mint again from a cookie that is
// still live: the older build's own behaviour, as it is on main.
it("signs an old-build tab out, without a mint, while the SDK sign-out callback never completes", async () => {
  const { harness, first, oldTab, settleOldTab, mints } =
    await withOldBuildTab();

  const hung = deferred<void>();
  const signingOut = harness.run("first", () =>
    first.signOut(() => hung.promise),
  );
  await vi.waitFor(() => expect(readAuthRecord()?.state).toBe("signing-out"));
  await settleOldTab();

  expect(oldTab()).toEqual({ state: "signed-out", token: null });
  expect(localStorage.getItem(slot)).toBeNull();
  expect(mints()).toEqual([]);
  // The broadcast the old tab took is tagged as this build's own.
  expect(localStorage.getItem(broadcastKey)).toMatch(/^\d+:auth-record$/);
  // Let it end here: a sign-out left running would act on the next test's
  // storage.
  hung.resolve();
  expect(await signingOut).toBe(true);
});

it("signs this build's tab out, without a mint, when an old-build tab signs out", async () => {
  const { harness, first, old, mints } = await withOldBuildTab();

  // The first two steps of main's signOutToSignIn; its network steps after
  // them have not finished, so the auth-domain cookie is still live.
  harness.run("third", () => {
    old.desktop.markAuthLogoutIntent();
    old.desktop.clearDesktopAuthSession();
  });
  harness.deliverStorage("first");
  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({
      state: "signed-out",
      cause: "signed-out",
    }),
  );

  // A refusal now, before the cookie is ended, must not mint from it.
  expect(
    await harness.run("first", () =>
      first.recovery.recoverAppSession(firstToken),
    ),
  ).toBeNull();
  expect(mints()).toEqual([]);
});

it("ignores its own build's sign-out broadcast once a sign-in replaced it", async () => {
  const { harness, first } = await withOldBuildTab();
  const second = await loadAuthTab(harness, "second");
  harness.deliverStorage("second");
  harness.run("second", () => second.desktop.initializeDesktopAuth());

  await harness.run("first", () => first.signOut());
  await harness.run("first", () =>
    first.desktop.acceptExplicitSignIn(secondToken, "user-second"),
  );
  harness.deliverStorage("second");
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: secondToken,
  });
});

it("leaves older tabs signed in when this build's tab can no longer trust the record", async () => {
  const { harness, oldTab, settleOldTab, mints } = await withOldBuildTab();

  // A record older than the one this tab saw: it fails closed.
  harness.run("second", () =>
    localStorage.setItem(
      "yap:auth",
      JSON.stringify({
        rev: 1,
        nonce: "restored",
        state: "signed-in",
        token: firstToken,
      }),
    ),
  );
  harness.deliverStorage("first");
  await settleOldTab();

  expect(localStorage.getItem(slot)).toBe(firstToken);
  expect(localStorage.getItem(broadcastKey)).toBeNull();
  expect(oldTab()).toEqual({ state: "active", token: firstToken });
  expect(mints()).toEqual([]);
});

it("ignores an older build's sign-out broadcast sent before this account signed in", async () => {
  const { harness, first, mints } = await withOldBuildTab();

  // Sent a minute ago, heard only after the sign-in below.
  harness.run("third", () =>
    localStorage.setItem(broadcastKey, String(Date.now() - 60_000)),
  );
  await harness.run("first", () =>
    first.desktop.acceptExplicitSignIn(secondToken, "user-second"),
  );
  harness.deliverStorage("first");
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: secondToken,
  });
  expect(mints()).toEqual([]);
});

it("signs out as it starts, without a mint, when an older build signed out while no tab of this build heard it", async () => {
  const { harness, old, mints } = await withOldBuildTab();

  // This build's tab is closed: it hears nothing more. main's first two
  // sign-out steps leave their broadcast stored.
  harness.run("third", () => {
    old.desktop.markAuthLogoutIntent();
    old.desktop.clearDesktopAuthSession();
  });
  const next = await loadAuthTab(harness, "second");
  harness.run("second", () => next.desktop.initializeDesktopAuth());

  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({
      state: "signed-out",
      cause: "signed-out",
    }),
  );
  expect(
    await harness.run("second", () =>
      next.recovery.recoverAppSession(firstToken),
    ),
  ).toBeNull();
  expect(mints()).toEqual([]);
  expect(localStorage.getItem(slot)).toBeNull();
});

it("answers an older build's sign-out broadcast with its own once it follows it", async () => {
  const { harness, first, old } = await withOldBuildTab();

  harness.run("third", () => {
    old.desktop.markAuthLogoutIntent();
    old.desktop.clearDesktopAuthSession();
  });
  harness.deliverStorage("first");
  await vi.waitFor(() =>
    expect(localStorage.getItem(broadcastKey)).toMatch(/:auth-record$/),
  );
  expect(readAuthRecord()).toMatchObject({ state: "signed-out" });

  // A tab of this build that starts later finds nothing to follow, and
  // leaves the next sign-in alone.
  await harness.run("first", () =>
    first.desktop.acceptExplicitSignIn(secondToken, "user-second"),
  );
  const next = await loadAuthTab(harness, "second");
  harness.run("second", () => next.desktop.initializeDesktopAuth());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: secondToken,
  });
});

it("still signs this build's tab out when a renewed expiry lands first as it follows an older build's sign-out", async () => {
  const { harness, old, mints } = await withOldBuildTab();
  const second = await loadAuthTab(harness, "second");
  harness.deliverStorage("second");

  // Both writes wait for the record; another tab's renewal of the same
  // account is ahead of the sign-out.
  const release = harness.holdLock("yap:auth");
  const renewed = harness.run("second", () =>
    second.recovery.noteVerifiedAppSession(
      firstToken,
      "user-first",
      Date.now() + 3_600_000,
    ),
  );
  harness.run("third", () => {
    old.desktop.markAuthLogoutIntent();
    old.desktop.clearDesktopAuthSession();
  });
  harness.deliverStorage("first");
  release();
  await renewed;

  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({
      state: "signed-out",
      cause: "signed-out",
    }),
  );
  expect(mints()).toEqual([]);
});

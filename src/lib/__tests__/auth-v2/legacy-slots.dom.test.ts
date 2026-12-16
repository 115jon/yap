// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { installTwoTabs } from "./two-tabs";
import {
  firstToken,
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const slot = `kova-auth:${publishableKey}:session-token`;

/**
 * The third tab runs an older build: it reads the slot and takes a removal as
 * a dead token. The first two tabs run this build.
 */
async function withOldBuildTab() {
  const harness = installTwoTabs();
  harness.run("third", () => localStorage.setItem(slot, firstToken));
  const removals: Array<string | null> = [];
  harness.run("third", () =>
    window.addEventListener("storage", (event) => {
      if (event.key === slot && event.newValue === null)
        removals.push(event.oldValue);
    }),
  );
  const first = await loadAuthTab(harness, "first");
  harness.run("first", () => first.desktop.initializeDesktopAuth());
  await vi.waitFor(() =>
    expect(readAuthRecord()).toMatchObject({
      state: "signed-in",
      token: firstToken,
    }),
  );
  return { harness, first, removals };
}

it("leaves an old-build tab's slot alone while the record holds that same token", async () => {
  const { harness, first, removals } = await withOldBuildTab();

  // A renewed expiry and a second tab starting both keep the same token.
  await harness.run("first", () =>
    first.recovery.noteVerifiedAppSession(firstToken, "user-1", 4_102_444_800),
  );
  const second = await loadAuthTab(harness, "second");
  harness.deliverStorage("second");
  harness.run("second", () => second.desktop.initializeDesktopAuth());
  harness.deliverStorage("first");
  harness.deliverStorage("third");

  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: firstToken,
  });
  expect(removals).toEqual([]);
  // A rollback to the older build still finds the session it left.
  expect(localStorage.getItem(slot)).toBe(firstToken);
});

it("drops the slot once the record holds another token", async () => {
  const { harness, first, removals } = await withOldBuildTab();

  await harness.run("first", () =>
    first.desktop.acceptExplicitSignIn(secondToken, "user-2"),
  );
  harness.deliverStorage("third");

  expect(removals).toEqual([firstToken]);
  expect(localStorage.getItem(slot)).toBeNull();
});

it("drops the slot once the record leaves signed-in", async () => {
  const { harness, first, removals } = await withOldBuildTab();

  await harness.run("first", () => first.signOut());
  harness.deliverStorage("third");

  expect(readAuthRecord()?.state).toBe("signed-out");
  expect(removals).toEqual([firstToken]);
  expect(localStorage.getItem(slot)).toBeNull();
});

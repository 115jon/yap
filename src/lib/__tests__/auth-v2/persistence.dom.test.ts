// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, installTwoTabs } from "./two-tabs";
import {
  firstToken,
  hasLegacyRevision,
  loadAuthTab,
  publishableKey,
  revisionKey,
  secondToken,
  tokenKey,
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
  vi.useRealTimers();
});

it("schedules exclusive lock owners, rechecks storage, and delivers storage events independently", async () => {
  const harness = installTwoTabs();
  const done = deferred<void>();
  const order: string[] = [];
  const listener = vi.fn();
  harness.run("second", () => window.addEventListener("storage", listener));
  const label = "yap:auth";
  const unblock = harness.holdLock(label);
  const first = harness.run("first", () =>
    navigator.locks.request(label, { mode: "exclusive" }, async () => {
      order.push("first");
      localStorage.setItem(label, "first-value");
      sessionStorage.setItem(label, "first-session");
      await done.promise;
      expect(localStorage.getItem(label)).toBe("first-value");
    }),
  );
  const second = harness.run("second", () =>
    navigator.locks.request(label, { mode: "exclusive" }, () => {
      order.push("second");
      expect(sessionStorage.getItem(label)).toBeNull();
      expect(localStorage.getItem(label)).toBe("first-value");
    }),
  );

  expect(order).toEqual([]);
  unblock();
  await vi.waitFor(() => expect(order).toEqual(["first"]));
  expect(listener).not.toHaveBeenCalled();
  harness.deliverStorage("second");
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({ key: label, newValue: "first-value" }),
  );
  done.resolve();
  await Promise.all([first, second]);
  expect(order).toEqual(["first", "second"]);
});

it("injects read, write, and removal failures separately in both storage areas", () => {
  const harness = installTwoTabs();
  harness.run("first", () => {
    for (const [area, storage] of [
      ["local", localStorage],
      ["session", sessionStorage],
    ] as const) {
      storage.setItem("entry", "value");
      for (const operation of ["getItem", "setItem", "removeItem"] as const) {
        harness.failNext({ tab: "first", area, operation, key: "entry" });
        expect(() => storage[operation]("entry", "other")).toThrow(
          "Storage unavailable",
        );
        expect(storage.getItem("entry")).toBe("value");
      }
    }
  });
});

it("can abort a queued lock waiter without releasing the current lock owner", async () => {
  const harness = installTwoTabs();
  const label = "yap:auth";
  const release = harness.holdLock(label);
  const controller = new AbortController();
  const skipped = vi.fn();
  const next = vi.fn();
  const waiting = harness.run("first", () =>
    navigator.locks.request(label, { signal: controller.signal }, skipped),
  );
  const rejected = expect(waiting).rejects.toMatchObject({
    name: "AbortError",
  });
  const following = harness.run("second", () =>
    navigator.locks.request(label, {}, next),
  );
  controller.abort();
  await rejected;
  expect(skipped).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
  release();
  await following;
  expect(skipped).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledOnce();
});

// These scenarios drive the old stack's public acceptance API, so red can
// be verified even before the new transition entry point exists on main.
describe.runIf(hasLegacyRevision)(
  "auth v2 durability against the assembled baseline",
  () => {
    async function signedInTabs() {
      const harness = installTwoTabs();
      const first = await loadAuthTab(harness, "first");
      const second = await loadAuthTab(harness, "second");
      expect(first.desktop).not.toBe(second.desktop);
      expect(
        harness.run("first", () => first.signIn(firstToken, "user-first")),
      ).toBe(true);
      return { harness, first, second };
    }

    it("B1 gives competing sign-in and sign-out distinct revisions and preserves the accepted credential", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(10_000);
      const { harness, first, second } = await signedInTabs();
      const committedDuringPause: number[] = [];
      harness.pauseAt(
        {
          tab: "first",
          area: "local",
          operation: "setItem",
          key: revisionKey,
          edge: "before",
        },
        () =>
          harness.run("second", () => {
            expect(second.signIn(secondToken, "user-second")).toBe(true);
            committedDuringPause.push(second.revision!.capture());
          }),
      );
      harness.run("first", () => first.desktop.markAuthLogoutIntent());

      expect(committedDuringPause).toHaveLength(1);
      expect(
        harness.run("second", () => second.revision!.readRev()),
      ).toMatchObject({
        rev: committedDuringPause[0],
        kind: "signin",
      });
      expect(
        harness.run("second", () =>
          second.desktop.getStoredKovaAuthSessionToken(),
        ),
      ).toBe(secondToken);
    });

    it("B1 rejects an older revision write after a newer revision is published during its pause", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(10_000);
      const { harness, first, second } = await signedInTabs();
      let newerRevision = 0;
      harness.pauseAt(
        {
          tab: "first",
          area: "local",
          operation: "setItem",
          key: revisionKey,
          edge: "before",
        },
        () =>
          harness.run("second", () => {
            vi.setSystemTime(11_000);
            expect(second.signIn(secondToken, "user-second")).toBe(true);
            newerRevision = second.revision!.capture();
          }),
      );
      harness.run("first", () => first.desktop.markAuthLogoutIntent());

      expect(newerRevision).toBeGreaterThan(10_000);
      expect(harness.run("second", () => second.revision!.capture())).toBe(
        newerRevision,
      );
    });

    it("B1 prevents a stale terminal verdict from clearing another tab's newer credential", async () => {
      const { harness, first, second } = await signedInTabs();
      harness.pauseAt(
        {
          tab: "first",
          area: "local",
          operation: "removeItem",
          key: tokenKey,
          edge: "before",
        },
        () =>
          harness.run("second", () => {
            expect(
              second.signIn(secondToken, "user-second", Date.now() + 1),
            ).toBe(true);
          }),
      );
      harness.run("first", () => first.desktop.markAuthLogoutIntent());

      expect(
        harness.run("second", () =>
          second.desktop.getStoredKovaAuthSessionToken(),
        ),
      ).toBe(secondToken);
    });

    it("B1 cannot publish a bearer after another tab wins the revision read-back race", async () => {
      const { harness, first, second } = await signedInTabs();
      harness.pauseAt(
        {
          tab: "first",
          area: "local",
          operation: "setItem",
          key: revisionKey,
          edge: "after",
        },
        () =>
          harness.run("second", () => {
            expect(
              second.signIn(secondToken, "user-second", Date.now() + 1),
            ).toBe(true);
          }),
      );
      harness.run("first", () =>
        first.desktop.acceptDesktopSignIn!(
          "obsolete-credential",
          Date.now() + 1,
        ),
      );

      expect(
        harness.run("second", () =>
          second.desktop.getStoredKovaAuthSessionToken(),
        ),
      ).toBe(secondToken);
    });

    it("B2 keeps the terminal barrier when a revision write fails and storage remains readable", async () => {
      const { harness, first } = await signedInTabs();
      harness.failNext({
        tab: "first",
        area: "local",
        operation: "setItem",
        key: revisionKey,
      });
      harness.run("first", () => first.desktop.markAuthLogoutIntent());

      expect(
        harness.run("first", () =>
          first.desktop.getStoredKovaAuthSessionToken(),
        ),
      ).toBeNull();
      expect(
        harness.run("first", () => first.recovery.getAppSessionState()),
      ).toBe("storage-unavailable");
    });

    it("B2 fails closed when credential persistence fails after the revision changes", async () => {
      const { harness, first } = await signedInTabs();
      harness.failNext({
        tab: "first",
        area: "local",
        operation: "setItem",
        key: tokenKey,
      });
      const accepted = await Promise.resolve()
        .then(() =>
          harness.run("first", () => first.signIn(secondToken, "user-second")),
        )
        .catch(() => false);

      expect(accepted).toBe(false);
      expect(
        harness.run("first", () =>
          first.desktop.getStoredKovaAuthSessionToken(),
        ),
      ).toBeNull();
    });

    it("B2 does not report sign-in acceptance when its durable revision write fails", async () => {
      const { harness, first } = await signedInTabs();
      harness.run("first", () => first.desktop.markAuthLogoutIntent());
      harness.failNext({
        tab: "first",
        area: "local",
        operation: "setItem",
        key: revisionKey,
      });
      const accepted = harness.run("first", () =>
        first.desktop.acceptDesktopSignIn!(secondToken, Date.now() + 1),
      );

      expect(accepted).toBe(false);
      expect(
        harness.run("first", () =>
          first.desktop.getStoredKovaAuthSessionToken(),
        ),
      ).toBeNull();
    });

    it("B2 still finishes sign-out when session storage refuses the intent write", async () => {
      const { harness, first } = await signedInTabs();
      harness.failNext({
        tab: "first",
        area: "session",
        operation: "setItem",
        key: "yap:logout-intent",
      });
      const logout = vi.fn(async () => {});
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({})),
      );
      const signOutModule: {
        finishDesktopSignOut?: (
          signOut: () => Promise<void>,
          target: string,
        ) => Promise<boolean>;
      } & typeof import("../../sign-out-to-sign-in") = await harness.run(
        "first",
        () => import("../../sign-out-to-sign-in"),
      );

      await expect(
        harness.run("first", () =>
          signOutModule.finishDesktopSignOut!(logout, "/sign-in"),
        ),
      ).resolves.toBe(true);
      expect(logout).toHaveBeenCalledOnce();
      expect(
        harness.run("first", () =>
          first.desktop.getStoredKovaAuthSessionToken(),
        ),
      ).toBeNull();
    });
  },
);

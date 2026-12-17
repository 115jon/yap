// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, installTwoTabs } from "./two-tabs";
import {
  firstToken,
  authKey,
  authWriteKey,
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

async function signedInTabs(options?: { locks?: boolean }) {
  const harness = installTwoTabs(options);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
  const first = await loadAuthTab(harness, "first");
  const second = await loadAuthTab(harness, "second");
  expect(first.desktop).not.toBe(second.desktop);
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  return { harness, first, second };
}

async function readFromFreshTab(harness: ReturnType<typeof installTwoTabs>) {
  const fresh = await loadAuthTab(harness, "third");
  return harness.run("third", () => ({
    record: readAuthRecord(),
    bearer: fresh.desktop.getStoredKovaAuthSessionToken(),
    state: fresh.recovery.getAppSessionState(),
  }));
}

describe("durable authentication", () => {
  it("serializes competing sign-in and sign-out and preserves the winning credential (see docs/auth.md I8)", async () => {
    const { harness, first, second } = await signedInTabs();
    const original = readAuthRecord();
    const release = harness.holdLock(authKey);
    const accepted = harness.run("second", () =>
      second.signIn(secondToken, "user-second"),
    );
    const obsolete = harness.run("first", () => first.signOut());
    const whileWaiting = readAuthRecord();
    release();

    expect(await accepted).toBe(true);
    expect(await obsolete).toBe(false);
    expect(whileWaiting).toEqual(original);
    const fresh = await readFromFreshTab(harness);
    expect(fresh).toMatchObject({
      bearer: secondToken,
      state: "active",
      record: { state: "signed-in", token: secondToken, userId: "user-second" },
    });
    expect(fresh.record!.rev).toBeGreaterThan(original!.rev);
    expect(fresh.record!.nonce).not.toBe(original!.nonce);
  });

  it("does not clear a newer sign-in when an older sign-out finishes (see docs/auth.md I8)", async () => {
    const { harness, first, second } = await signedInTabs();
    const started = deferred<void>();
    const response = deferred<Response>();
    const request = vi.fn<typeof fetch>(async () => {
      started.resolve();
      return response.promise;
    });
    vi.stubGlobal("fetch", request);

    const logout = harness.run("first", () => first.signOut());
    try {
      await started.promise;
      const pending = harness.run("second", () => ({
        record: readAuthRecord(),
        bearer: second.desktop.getStoredKovaAuthSessionToken(),
      }));
      const accepted = await harness.run("second", () =>
        second.signIn(secondToken, "user-second"),
      );
      expect(accepted).toBe(true);
      expect(pending.bearer).toBeNull();
      expect(pending.record).toMatchObject({
        state: "signing-out",
        token: firstToken,
      });
    } finally {
      response.resolve(Response.json({}));
      await logout;
    }

    expect(await readFromFreshTab(harness)).toMatchObject({
      state: "active",
      bearer: secondToken,
      record: { state: "signed-in", token: secondToken, userId: "user-second" },
    });
  });

  it("rejects a sign-in whose snapshot loses the read-back race without Web Locks (see docs/auth.md I8)", async () => {
    const { harness, first, second } = await signedInTabs({ locks: false });
    let winner: Promise<boolean> | undefined;
    harness.pauseAt(
      {
        tab: "first",
        area: "local",
        operation: "setItem",
        key: authWriteKey(),
        edge: "after",
      },
      () => {
        winner = harness.run("second", () =>
          second.signIn(secondToken, "user-second"),
        );
      },
    );

    const lost = await harness.run("first", () =>
      first.signIn("obsolete-credential", "user-first"),
    );
    expect(await winner).toBe(true);
    expect(lost).toBe(false);
    expect(await readFromFreshTab(harness)).toMatchObject({
      bearer: secondToken,
      state: "active",
      record: { state: "signed-in", token: secondToken },
    });
  });

  it("fails closed when the durable sign-out write fails and storage remains readable (see docs/auth.md I1)", async () => {
    const { harness, first } = await signedInTabs();
    harness.failNext({
      tab: "first",
      area: "local",
      operation: "setItem",
      key: authWriteKey(),
    });
    const accepted = await harness
      .run("first", () => first.signOut())
      .catch(() => false);
    expect(accepted).toBe(false);
    expect(
      harness.run("first", () => first.desktop.getStoredKovaAuthSessionToken()),
    ).toBeNull();
    expect(
      harness.run("first", () => first.recovery.getAppSessionState()),
    ).toBe("storage-unavailable");
  });

  it("fails closed when credential persistence fails during account replacement (see docs/auth.md I1)", async () => {
    const { harness, first } = await signedInTabs();
    harness.failNext({
      tab: "first",
      area: "local",
      operation: "setItem",
      key: authWriteKey("credential"),
    });
    const accepted = await harness
      .run("first", () => first.signIn(secondToken, "user-second"))
      .catch(() => false);
    expect(accepted).toBe(false);
    expect(
      harness.run("first", () => first.desktop.getStoredKovaAuthSessionToken()),
    ).toBeNull();
    expect(
      harness.run("first", () => first.recovery.getAppSessionState()),
    ).toBe("storage-unavailable");
  });

  it("refuses sign-in acceptance when the terminal snapshot cannot be replaced (see docs/auth.md I1)", async () => {
    const { harness, first } = await signedInTabs();
    await harness.run("first", () => first.signOut());
    harness.failNext({
      tab: "first",
      area: "local",
      operation: "setItem",
      key: authWriteKey(),
    });
    const accepted = await harness
      .run("first", () => first.signIn(secondToken, "user-second"))
      .catch(() => false);
    expect(accepted).toBe(false);
    expect(
      harness.run("first", () => first.desktop.getStoredKovaAuthSessionToken()),
    ).toBeNull();
    expect(await readFromFreshTab(harness)).toMatchObject({
      state: "signed-out",
      bearer: null,
      record: { state: "signed-out" },
    });
  });

  it("completes durable sign-out when session storage refuses the intent write (see docs/auth.md I1)", async () => {
    const { harness, first } = await signedInTabs();
    harness.failNext({
      tab: "first",
      area: "session",
      operation: "setItem",
      key: "yap:logout-intent",
    });
    const sdkLogout = vi.fn(async () => {});
    await expect(
      harness.run("first", () => first.signOut(sdkLogout)),
    ).resolves.toBe(true);
    expect(sdkLogout).toHaveBeenCalledOnce();
    const fresh = await readFromFreshTab(harness);
    expect(fresh).toMatchObject({
      bearer: null,
      state: "signed-out",
      record: { state: "signed-out" },
    });
    expect(fresh.record).not.toHaveProperty("token");
  });
});

// @vitest-environment jsdom

/**
 * The mixed-build compat module (legacy-auth-compat.ts) loads off the boot
 * path. A tab of an older build can open, or sign out, only after this tab
 * started with no older-build state, while the module is still loading, or
 * after it failed to load. Its sign-out must still sign this tab out (docs/auth.md I1),
 * and its slot write must still load the module.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const PK = "pk_live_late";

const chunks = vi.hoisted(() => ({
  calls: 0,
  failNext: false,
  gate: null as Promise<void> | null,
}));

/** What the record and the compat module were asked to do. */
const seen = vi.hoisted(() => ({
  /** Writes that sign the record out. */
  signOuts: 0,
  /** The sign-outs heard before it, as each compat start was handed them. */
  starts: [] as number[],
  /** Listeners subscribed to the record right now. */
  subscribed: new Set<() => void>(),
}));

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_late",
}));
vi.mock("@/lib/auth-state", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../auth-state")>();
  return {
    ...real,
    transition: (...args: Parameters<typeof real.transition>) => {
      if (args[1].state === "signed-out") seen.signOuts++;
      return real.transition(...args);
    },
    subscribeAuthState: (listener: () => void) => {
      seen.subscribed.add(listener);
      const stop = real.subscribeAuthState(listener);
      return () => {
        seen.subscribed.delete(listener);
        return stop();
      };
    },
  };
});
vi.mock("@/lib/legacy-auth-compat", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../legacy-auth-compat")>();
  return {
    ...real,
    startLegacyCompat: (heard?: StorageEvent[]) => {
      seen.starts.push(heard?.length ?? 0);
      return real.startLegacyCompat(heard);
    },
  };
});
vi.mock("@/lib/load-chunk", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../load-chunk")>();
  return {
    ...real,
    loadChunk: async <T>(load: () => Promise<T>): Promise<T> => {
      chunks.calls++;
      if (chunks.gate) await chunks.gate;
      if (chunks.failNext) {
        chunks.failNext = false;
        throw new TypeError("Failed to fetch dynamically imported module");
      }
      return real.loadChunk(load);
    },
  };
});

const BROADCAST = "yap:logout-broadcast";
const SLOT = `kova-auth:${PK}:session-token`;

let openGate = () => {};
function closeGate() {
  chunks.gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
}

const listeners: Array<[string, EventListenerOrEventListenerObject]> = [];
/** The window's `online` listeners attached right now. */
const online = new Set<EventListenerOrEventListenerObject>();
const stops: Array<() => void> = [];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  chunks.calls = 0;
  chunks.failNext = false;
  chunks.gate = null;
  seen.signOuts = 0;
  seen.starts = [];
  seen.subscribed.clear();
  online.clear();
  vi.resetModules();
  // Each test boots a fresh desktop-auth: keep earlier boots' listeners out.
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options) => {
      if (type === "storage" || type === "online")
        listeners.push([type, listener]);
      if (type === "online") online.add(listener);
      add(type, listener, options);
    },
  );
  vi.spyOn(window, "removeEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options) => {
      if (type === "online") online.delete(listener);
      remove(type, listener, options);
    },
  );
});

afterEach(() => {
  openGate();
  for (const stop of stops.splice(0)) stop();
  for (const [type, listener] of listeners.splice(0))
    window.removeEventListener(type, listener);
  vi.restoreAllMocks();
});

/** A fresh page load of this build. */
async function boot() {
  const state = await import("../../auth-state");
  state.resetAuthStateForTests();
  const desktop = await import("../../desktop-auth");
  return {
    state,
    desktop,
    /** The provider's effect, after the first paint. */
    paint() {
      const stop = desktop.initializeDesktopAuth();
      if (stop) stops.push(stop);
    },
  };
}

/** What another tab's write looks like here: stored, then announced. */
function otherTabWrites(key: string, value: string) {
  const oldValue = localStorage.getItem(key);
  localStorage.setItem(key, value);
  window.dispatchEvent(
    new StorageEvent("storage", {
      key,
      oldValue,
      newValue: value,
      storageArea: localStorage,
    }),
  );
}

/** An older build's tab signs out: it writes the time, after this sign-in. */
function olderTabSignsOut() {
  otherTabWrites(BROADCAST, String(Date.now() + 1));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

it("loads the module when an older tab signs out before the first paint, and signs out", async () => {
  const { desktop, state, paint } = await boot();
  expect(await desktop.acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
  closeGate();
  expect(chunks.calls).toBe(0);

  olderTabSignsOut();
  expect(chunks.calls).toBe(1);
  paint();
  openGate();

  await vi.waitFor(() =>
    expect(state.readAuthState()).toMatchObject({ state: "signed-out" }),
  );
  await vi.waitFor(() =>
    expect(localStorage.getItem(BROADCAST)).toMatch(/:auth-record$/),
  );
});

it("signs out after an older tab's sign-out that lands while the module is still loading", async () => {
  const { desktop, state, paint } = await boot();
  expect(await desktop.acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
  closeGate();
  paint();

  olderTabSignsOut();
  await flush();
  expect(state.readAuthState()).toMatchObject({ state: "signed-in" });
  openGate();

  await vi.waitFor(() =>
    expect(state.readAuthState()).toMatchObject({ state: "signed-out" }),
  );
});

it("loads the module again when an older tab signs out after it failed to load, and signs out", async () => {
  const { desktop, state, paint } = await boot();
  expect(await desktop.acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
  chunks.failNext = true;
  paint();
  await flush();
  expect(chunks.calls).toBe(1);

  olderTabSignsOut();

  await vi.waitFor(() =>
    expect(state.readAuthState()).toMatchObject({ state: "signed-out" }),
  );
  expect(chunks.calls).toBe(2);
});

it("answers older tabs' sign-outs heard while the module loads once, keeping only the latest (see docs/auth.md I1)", async () => {
  const { desktop, state } = await boot();
  expect(await desktop.acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
  closeGate();

  // Before the first paint nothing waits for the module: what it hears is
  // held for it, and only the latest sign-out is kept.
  olderTabSignsOut();
  olderTabSignsOut();
  olderTabSignsOut();
  expect(chunks.calls).toBe(1);
  const stop = desktop.initializeDesktopAuth();
  if (stop) stops.push(stop);
  openGate();

  await vi.waitFor(() =>
    expect(state.readAuthState()).toMatchObject({ state: "signed-out" }),
  );
  await flush();
  await flush();
  expect(seen.starts).toEqual([1]);
  // The stored broadcast is the latest sign-out: one write answers all.
  expect(seen.signOuts).toBe(1);
});

it("loads the module when an older tab writes its slot before the first paint, and takes the bearer over", async () => {
  const { state, paint } = await boot();
  closeGate();

  otherTabWrites(SLOT, "tok_legacy");
  expect(chunks.calls).toBe(1);
  paint();
  openGate();

  await vi.waitFor(() =>
    expect(state.readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_legacy",
    }),
  );
});

it("leaves an older tab's sign-out from before this account signed in alone", async () => {
  const { desktop, state, paint } = await boot();
  closeGate();
  otherTabWrites(BROADCAST, String(Date.now() - 60_000));
  expect(await desktop.acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
  paint();
  openGate();
  await flush();
  await flush();

  expect(state.readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_a",
  });
});

/** Boots with an older tab's slot, signed in, and the module's load failing once. */
async function bootWithFailedLoad(slot: string) {
  localStorage.setItem(SLOT, slot);
  closeGate();
  const tab = await boot();
  expect(chunks.calls).toBe(1);
  expect(await tab.desktop.acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
  tab.paint();
  chunks.failNext = true;
  openGate();
  await flush();
  await flush();
  expect(chunks.calls).toBe(1);
  return tab;
}

it("loads the module again when this tab signs out after it failed to load, so older tabs sign out too", async () => {
  const { desktop, state } = await bootWithFailedLoad("tok_a");
  expect(localStorage.getItem(SLOT)).toBe("tok_a");

  const record = state.readAuthState()!;
  expect(
    (
      await state.transition(record.rev, {
        state: "signed-out",
        cause: "signed-out",
      })
    ).ok,
  ).toBe(true);

  await vi.waitFor(() => expect(localStorage.getItem(SLOT)).toBeNull());
  expect(localStorage.getItem(BROADCAST)).toMatch(/:auth-record$/);
  expect(chunks.calls).toBe(2);

  // Loaded: later changes don't load it again.
  expect(await desktop.acceptExplicitSignIn("tok_b", "user-2")).toBe(true);
  await flush();
  expect(chunks.calls).toBe(2);
});

it("loads the module again when the network comes back after it failed to load", async () => {
  await bootWithFailedLoad("tok_old");

  window.dispatchEvent(new Event("online"));

  // Running, the module brings the older tab's slot to this record's token.
  await vi.waitFor(() => expect(localStorage.getItem(SLOT)).toBe("tok_a"));
  expect(chunks.calls).toBe(2);
});

it("stops listening for a retry once the module has loaded some other way", async () => {
  await bootWithFailedLoad("tok_old");
  // The retry listens for the network's return and for the record's changes.
  const [retry, ...others] = [...online];
  expect(others).toEqual([]);
  expect(seen.subscribed.has(retry as () => void)).toBe(true);

  // An older tab's write loads it, not the retry.
  otherTabWrites(SLOT, "tok_older");
  await vi.waitFor(() => expect(seen.starts).toHaveLength(1));
  expect(chunks.calls).toBe(2);

  expect(online.size).toBe(0);
  expect(seen.subscribed.has(retry as () => void)).toBe(false);
});

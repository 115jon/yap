// @vitest-environment jsdom

/**
 * The mixed-build compat module (legacy-auth-compat.ts) loads off the boot
 * path. A tab of an older build can open, or sign out, only after this tab
 * started with no older-build state, while the module is still loading, or
 * after it failed to load. Its sign-out must still sign this tab out (I1),
 * and its slot write must still load the module.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const PK = "pk_live_late";

const chunks = vi.hoisted(() => ({
  calls: 0,
  failNext: false,
  gate: null as Promise<void> | null,
}));

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_late",
}));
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

const listeners: EventListenerOrEventListenerObject[] = [];
const stops: Array<() => void> = [];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  chunks.calls = 0;
  chunks.failNext = false;
  chunks.gate = null;
  vi.resetModules();
  // Each test boots a fresh desktop-auth: keep earlier boots' listeners out.
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options) => {
      if (type === "storage") listeners.push(listener);
      add(type, listener, options);
    },
  );
});

afterEach(() => {
  openGate();
  for (const stop of stops.splice(0)) stop();
  for (const listener of listeners.splice(0))
    window.removeEventListener("storage", listener);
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

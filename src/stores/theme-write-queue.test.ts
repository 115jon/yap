// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Outcome = "verified" | "failed" | "lost";

const mocks = vi.hoisted(() => {
  const reverifies: Array<(outcome: "verified" | "failed" | "lost") => void> =
    [];
  const patches: Array<() => void> = [];
  return {
    reverifies,
    patches,
    reverifyThemeSession: vi.fn(
      () =>
        new Promise<"verified" | "failed" | "lost">((resolve) => {
          reverifies.push(resolve);
        }),
    ),
    apiPatch: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          patches.push(resolve);
        }),
    ),
  };
});

vi.mock("@/lib/api-client", () => ({ apiPatch: mocks.apiPatch }));
vi.mock("@/lib/app-session-recovery", () => ({
  getAppSessionState: () => "active",
  subscribeAppSessionState: () => () => undefined,
}));
vi.mock("@/stores/chat-store", () => ({
  useChatStore: {
    getState: () => ({
      user: { id: "user-1" },
      dispatch: vi.fn(),
      actions: {
        reverifyThemeSession: mocks.reverifyThemeSession,
        getVerifiedBootstrapSession: () => undefined,
        subscribeVerifiedBootstrap: () => () => undefined,
        loadCurrentUser: vi.fn(),
      },
    }),
    subscribe: () => () => undefined,
  },
}));

import {
  dropThemeWrite,
  hasHeldThemeWrite,
  holdThemeWrite,
  resetThemeWriteQueueForTests,
  sendThemeWrite,
  THEME_REVERIFY_RETRY_MS,
} from "./theme-write-queue";
import type { VerifiedBootstrapSession } from "./chat-actions";

const write = (themePreference: "dark" | "light") => ({
  userId: "user-1",
  themePreference,
  themeSyncEnabled: true,
  look: { family: "default" as const, mode: themePreference },
});

async function settle(outcome: Outcome, index: number) {
  mocks.reverifies[index]?.(outcome);
  for (let step = 0; step < 4; step += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  resetThemeWriteQueueForTests();
  mocks.reverifies.length = 0;
  mocks.patches.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  resetThemeWriteQueueForTests();
  vi.useRealTimers();
});

it("a stale reverify does not drop a newer held choice", async () => {
  holdThemeWrite(write("dark"));
  vi.advanceTimersByTime(THEME_REVERIFY_RETRY_MS);
  expect(mocks.reverifyThemeSession).toHaveBeenCalledOnce();

  // The first wait ends (its account moved on) and a newer choice waits.
  dropThemeWrite();
  holdThemeWrite(write("light"));

  await settle("lost", 0);

  expect(hasHeldThemeWrite()).toBe(true);
});

it("a stale reverify leaves no retry timer behind", async () => {
  holdThemeWrite(write("dark"));
  vi.advanceTimersByTime(THEME_REVERIFY_RETRY_MS);
  dropThemeWrite();
  holdThemeWrite(write("light"));

  await settle("failed", 0);
  // Only the newer wait's own first attempt runs.
  vi.advanceTimersByTime(THEME_REVERIFY_RETRY_MS * 4);

  expect(mocks.reverifyThemeSession).toHaveBeenCalledTimes(2);
});

it("still counts a write in flight after an earlier overlapping one ends", async () => {
  const verified = {
    signal: new AbortController().signal,
  } as unknown as VerifiedBootstrapSession;
  const first = sendThemeWrite(write("dark"), verified);
  const second = sendThemeWrite(write("light"), verified);
  expect(hasHeldThemeWrite()).toBe(true);

  mocks.patches[0]?.();
  await first;
  expect(hasHeldThemeWrite()).toBe(true);

  mocks.patches[1]?.();
  await second;
  expect(hasHeldThemeWrite()).toBe(false);
});

it("a reset mid-write never miscounts the writes still in flight", async () => {
  const verified = {
    signal: new AbortController().signal,
  } as unknown as VerifiedBootstrapSession;
  void sendThemeWrite(write("dark"), verified);
  resetThemeWriteQueueForTests();
  void sendThemeWrite(write("light"), verified);
  expect(hasHeldThemeWrite()).toBe(true);

  // The write from before the reset ends: the later one is still in flight.
  mocks.patches[0]?.();
  for (let step = 0; step < 4; step += 1) await Promise.resolve();
  expect(hasHeldThemeWrite()).toBe(true);

  mocks.patches[1]?.();
  for (let step = 0; step < 4; step += 1) await Promise.resolve();
  expect(hasHeldThemeWrite()).toBe(false);
});

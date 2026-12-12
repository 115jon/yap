import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatReducer,
  initialState,
  type ChatAction,
  type ChatState,
} from "@/lib/chat-reducer";

const warn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/console-logger", () => ({
  clog: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));

import { createChatSeed, isChatSeedOpen } from "./chat-seed";

const setConnected = (connected: boolean): ChatAction => ({
  type: "SET_CONNECTED",
  connected,
});
const setStep = (step: ChatState["connectStep"]): ChatAction => ({
  type: "SET_CONNECT_STEP",
  step,
});

function setup() {
  let state: ChatState = { ...initialState };
  const dispatched: ChatAction[] = [];
  const seed = createChatSeed(
    () => state,
    (action) => {
      dispatched.push(action);
      state = chatReducer(state, action);
    },
  );
  return { seed, dispatched, state: () => state };
}

beforeEach(() => {
  vi.useFakeTimers();
  warn.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("chat seed", () => {
  it("applies a seed that settles at once as one update, with no warning", async () => {
    const { seed, dispatched, state } = setup();
    await seed.seedInOneUpdate(async () => {
      seed.dispatch(setConnected(true));
      // Later parts read what the earlier ones wrote.
      expect(seed.get().connected).toBe(true);
      expect(state().connected).toBe(false);
      await Promise.resolve();
      seed.dispatch(setStep(2));
    });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.type).toBe("BOOTSTRAP_SEED");
    expect(state().connected).toBe(true);
    expect(isChatSeedOpen()).toBe(false);
    // The valve's timer was cleared on close.
    await vi.advanceTimersByTimeAsync(10);
    expect(warn).not.toHaveBeenCalled();
    expect(dispatched).toHaveLength(1);
  });

  it("flushes early when a loader waits on a task, then passes through", async () => {
    const { seed, dispatched, state } = setup();
    let release: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });

    const done = seed.seedInOneUpdate(async () => {
      seed.dispatch(setConnected(true));
      await waiting;
      // After the valve: straight to the store, reading the store.
      expect(seed.get()).toBe(state());
      seed.dispatch({ type: "SET_RECONNECT_ATTEMPT", attempt: 3 });
    });

    expect(dispatched).toHaveLength(0);
    expect(isChatSeedOpen()).toBe(true);

    await vi.advanceTimersByTimeAsync(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({
      type: "BOOTSTRAP_SEED",
      actions: [setConnected(true)],
    });
    expect(state().connected).toBe(true);
    expect(isChatSeedOpen()).toBe(false);

    release();
    await done;

    expect(dispatched.map((action) => action.type)).toEqual([
      "BOOTSTRAP_SEED",
      "SET_RECONNECT_ATTEMPT",
    ]);
    expect(state().reconnectAttempt).toBe(3);
    // Nothing was applied twice.
    const seeded = dispatched[0];
    if (seeded?.type !== "BOOTSTRAP_SEED") throw new Error("no seed");
    expect(seeded.actions).toHaveLength(1);
  });

  it("opens a new seed after the valve closed one", async () => {
    const { seed, dispatched } = setup();
    const slow = seed.seedInOneUpdate(async () => {
      seed.dispatch(setConnected(true));
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await vi.advanceTimersByTimeAsync(10);
    await slow;
    await seed.seedInOneUpdate(async () => {
      seed.dispatch(setConnected(false));
      seed.dispatch(setStep(2));
    });
    expect(dispatched.map((action) => action.type)).toEqual([
      "BOOTSTRAP_SEED",
      "BOOTSTRAP_SEED",
    ]);
  });
});

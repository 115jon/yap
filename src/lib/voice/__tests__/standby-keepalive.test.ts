import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPublicationLiveness,
  PUBLICATION_STALE_AFTER_MS,
  type PublicationLiveness,
} from "@ralph/voice-media";
import {
  startStandbyKeepAlive,
  STANDBY_KEEPALIVE_FIRST_PULSE_MS,
  STANDBY_KEEPALIVE_INTERVAL_MS,
  STANDBY_KEEPALIVE_PULSE_MS,
  type StandbyKeepAliveGate,
} from "../standby-keepalive";

function setup() {
  const calls: string[] = [];
  const real = createPublicationLiveness();
  const markFlowing = vi.fn(() => {
    calls.push("markFlowing");
    real.markFlowing();
  });
  const markIdle = vi.fn(() => {
    real.markIdle();
  });
  const liveness: PublicationLiveness = { ...real, markFlowing, markIdle };
  const resumeResult = { running: true };
  const silence = {
    resume: vi.fn(async () => {
      calls.push("resume");
      return resumeResult.running;
    }),
    pause: vi.fn(() => {
      calls.push("pause");
    }),
  };
  const state = { held: true, silence: silence as typeof silence | null };
  const gateListeners = new Set<() => void>();
  const gateState = { open: true };
  const gate: StandbyKeepAliveGate = {
    isOpen: () => gateState.open,
    subscribe: (listener) => {
      gateListeners.add(listener);
      return () => gateListeners.delete(listener);
    },
  };
  const setGate = (open: boolean) => {
    gateState.open = open;
    for (const listener of [...gateListeners]) listener();
  };
  const target = {
    liveness,
    silence: () => state.silence,
    isHeld: () => state.held,
  };
  return {
    calls,
    liveness,
    markFlowing,
    markIdle,
    resumeResult,
    silence,
    state,
    target,
    gate,
    setGate,
    gateListeners,
  };
}

const settle = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("standby keep-alive pulses", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The standby just went idle, as warm() leaves it. */
  function startIdle(t = setup()) {
    t.liveness.markIdle();
    const stop = startStandbyKeepAlive(t.target, t.gate);
    return { ...t, stop };
  }

  it("pulses at 16 s then every 20 s, resuming then pausing after 150 ms", async () => {
    const t = startIdle();

    await settle(STANDBY_KEEPALIVE_FIRST_PULSE_MS - 1);
    expect(t.silence.resume).not.toHaveBeenCalled();
    await settle(1);
    expect(t.silence.resume).toHaveBeenCalledTimes(1);
    expect(t.silence.pause).not.toHaveBeenCalled();
    await settle(STANDBY_KEEPALIVE_PULSE_MS);
    expect(t.silence.pause).toHaveBeenCalledTimes(1);
    expect(t.calls).toEqual(["resume", "markFlowing", "pause"]);
    expect(t.markIdle).toHaveBeenCalledTimes(2);

    // 20 s after the first pulse ended (16 s + 150 ms), i.e. at 36.15 s.
    await settle(STANDBY_KEEPALIVE_INTERVAL_MS - 1);
    expect(t.silence.resume).toHaveBeenCalledTimes(1);
    await settle(1);
    expect(t.silence.resume).toHaveBeenCalledTimes(2);
    await settle(STANDBY_KEEPALIVE_PULSE_MS);
    expect(t.silence.pause).toHaveBeenCalledTimes(2);
    expect(t.calls.slice(3)).toEqual(["resume", "markFlowing", "pause"]);
    t.stop();
  });

  it("keeps the track out of the stale state, which it would reach without pulses", async () => {
    const quiet = startIdle();
    quiet.stop();
    await settle(56_000);
    expect(quiet.liveness.isStale()).toBe(true);

    const t = startIdle();
    await settle(56_000);
    expect(t.silence.resume).toHaveBeenCalledTimes(2);
    expect(t.liveness.isStale()).toBe(false);
    expect(t.liveness.idleMs()).toBeLessThan(PUBLICATION_STALE_AFTER_MS);
    t.stop();
  });

  it("closes the pulse without liveness when the audio context will not run", async () => {
    const t = startIdle();
    t.resumeResult.running = false;

    await settle(STANDBY_KEEPALIVE_FIRST_PULSE_MS);

    expect(t.silence.resume).toHaveBeenCalledTimes(1);
    expect(t.markFlowing).not.toHaveBeenCalled();
    expect(t.silence.pause).toHaveBeenCalledTimes(1);
    // Only the idle clock from warming ran; the pulse never restarted it.
    expect(t.liveness.idleMs()).toBeGreaterThanOrEqual(
      STANDBY_KEEPALIVE_FIRST_PULSE_MS,
    );
    t.stop();
  });

  it("stops pulsing once the track is stale", async () => {
    const t = startIdle();
    t.resumeResult.running = false;

    await settle(120_000);

    expect(t.liveness.isStale()).toBe(true);
    expect(t.silence.resume.mock.calls.length).toBeLessThanOrEqual(2);
    t.stop();
  });

  describe("gate", () => {
    it("pulses nothing while the gate is closed", async () => {
      const t = setup();
      t.setGate(false);
      t.liveness.markIdle();
      const stop = startStandbyKeepAlive(t.target, t.gate);

      await settle(60_000);

      expect(t.silence.resume).not.toHaveBeenCalled();
      stop();
    });

    it("cancels the next pulse when the gate closes", async () => {
      const t = startIdle();
      await settle(
        STANDBY_KEEPALIVE_FIRST_PULSE_MS + STANDBY_KEEPALIVE_PULSE_MS,
      );
      expect(t.silence.resume).toHaveBeenCalledTimes(1);

      t.setGate(false);
      await settle(60_000);

      expect(t.silence.resume).toHaveBeenCalledTimes(1);
      t.stop();
    });

    it("pauses an in-flight pulse at once when the gate closes", async () => {
      const t = startIdle();
      await settle(STANDBY_KEEPALIVE_FIRST_PULSE_MS + 50);
      expect(t.calls).toEqual(["resume", "markFlowing"]);

      t.setGate(false);

      expect(t.calls).toEqual(["resume", "markFlowing", "pause"]);
      expect(t.markIdle).toHaveBeenCalledTimes(2);
      await settle(STANDBY_KEEPALIVE_PULSE_MS);
      expect(t.silence.pause).toHaveBeenCalledTimes(1);
      t.stop();
    });

    it("resumes pulsing when the gate reopens on a still-live standby", async () => {
      const t = startIdle();
      await settle(5_000);
      t.setGate(false);
      await settle(5_000);
      t.setGate(true);
      // Idle for 10 s: the first pulse is due at 16 s idle, 6 s from now.
      await settle(5_999);
      expect(t.silence.resume).not.toHaveBeenCalled();
      await settle(1);
      expect(t.silence.resume).toHaveBeenCalledTimes(1);
      t.stop();
    });

    it("pulses at once on reopen when the idle clock is past 16 s but not stale", async () => {
      const t = startIdle();
      await settle(5_000);
      t.setGate(false);
      await settle(18_000);
      expect(t.silence.resume).not.toHaveBeenCalled();
      t.setGate(true);
      await settle(0);
      expect(t.silence.resume).toHaveBeenCalledTimes(1);
      t.stop();
    });

    it("does not pulse a track that went stale while the gate was closed", async () => {
      const t = startIdle();
      t.setGate(false);
      await settle(PUBLICATION_STALE_AFTER_MS + 1_000);
      t.setGate(true);
      await settle(60_000);
      expect(t.silence.resume).not.toHaveBeenCalled();
      t.stop();
    });
  });

  describe("claim and dispose", () => {
    it("pulses nothing after the standby is claimed", async () => {
      const t = startIdle();
      await settle(
        STANDBY_KEEPALIVE_FIRST_PULSE_MS + STANDBY_KEEPALIVE_PULSE_MS,
      );
      t.state.held = false;
      t.stop();

      await settle(120_000);

      expect(t.silence.resume).toHaveBeenCalledTimes(1);
      expect(t.gateListeners.size).toBe(0);
    });

    it("never pauses the claimed silence, even when the claim lands mid-pulse", async () => {
      const t = startIdle();
      await settle(STANDBY_KEEPALIVE_FIRST_PULSE_MS + 50);
      expect(t.calls).toEqual(["resume", "markFlowing"]);

      t.state.held = false;
      t.stop();
      await settle(STANDBY_KEEPALIVE_PULSE_MS * 4);

      expect(t.silence.pause).not.toHaveBeenCalled();
      expect(t.markIdle).toHaveBeenCalledTimes(1);
    });

    it("never pauses nor marks anything when the claim lands before resume settles", async () => {
      const t = setup();
      let settleResume: (running: boolean) => void = () => undefined;
      t.silence.resume.mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            settleResume = resolve;
          }),
      );
      t.liveness.markIdle();
      const stop = startStandbyKeepAlive(t.target, t.gate);
      await settle(STANDBY_KEEPALIVE_FIRST_PULSE_MS);

      t.state.held = false;
      stop();
      settleResume(true);
      await settle(STANDBY_KEEPALIVE_PULSE_MS * 4);

      expect(t.silence.pause).not.toHaveBeenCalled();
      expect(t.markFlowing).not.toHaveBeenCalled();
    });

    it("pulses nothing after the standby is disposed", async () => {
      const t = startIdle();
      t.state.held = false;
      t.state.silence = null;
      t.stop();

      await settle(120_000);

      expect(t.silence.resume).not.toHaveBeenCalled();
    });

    it("skips a pulse that finds the standby no longer held, even before stop", async () => {
      const t = startIdle();
      t.state.held = false;

      await settle(STANDBY_KEEPALIVE_FIRST_PULSE_MS + 1_000);

      expect(t.silence.resume).not.toHaveBeenCalled();
      t.stop();
    });
  });
});

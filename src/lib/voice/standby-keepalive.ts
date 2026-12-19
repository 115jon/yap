import type { PublicationLiveness } from "@ralph/voice-media";
import {
  isStandbyGateOpen,
  subscribeStandbyGate,
} from "@/lib/voice/standby-gate";

/**
 * A paused standby sends no media, and the SFU drops a track after 30 s
 * without any (see publication-liveness). Resuming the silence for a moment
 * now and then keeps the track alive, so a claim finds it fresh instead of
 * pushing it again. Only the audio context resumes and suspends: no new
 * track, no signaling, never the microphone.
 */

/**
 * When the first pulse lands after the standby went idle. Well inside the
 * SFU's 30 s even when the browser throttles timers of a background tab.
 */
export const STANDBY_KEEPALIVE_FIRST_PULSE_MS = 16_000;
/** Time from the end of one pulse to the start of the next. */
export const STANDBY_KEEPALIVE_INTERVAL_MS = 20_000;
/** How long the silence runs in a pulse: enough for a few RTP packets. */
export const STANDBY_KEEPALIVE_PULSE_MS = 150;

export interface StandbyKeepAliveSilence {
  /** Resolves with whether the audio context is running afterwards. */
  resume: () => Promise<boolean>;
  pause: () => void;
}

export interface StandbyKeepAliveTarget {
  readonly liveness: PublicationLiveness;
  /** The paused silence, while the standby still owns it. */
  silence: () => StandbyKeepAliveSilence | null;
  /** Held, unclaimed and not disposed: the only time a pulse may run. */
  isHeld: () => boolean;
}

export interface StandbyKeepAliveGate {
  isOpen: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

const standbyGate: StandbyKeepAliveGate = {
  isOpen: isStandbyGateOpen,
  subscribe: subscribeStandbyGate,
};

interface Pulse {
  readonly silence: StandbyKeepAliveSilence;
  /** Media flows for this pulse (liveness was told). */
  flowing: boolean;
  /** The gate closed while the pulse was starting: pause once it has. */
  gateClosed: boolean;
  endTimer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Pulses the idle standby silence while the gate is open. Returns the stop
 * for good: call it when the standby is claimed (the call owns the silence
 * from then on, so a stop never pauses it) or disposed. A closing gate only
 * pauses; the pulses resume when it reopens.
 */
export function startStandbyKeepAlive(
  target: StandbyKeepAliveTarget,
  gate: StandbyKeepAliveGate = standbyGate,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pulse: Pulse | null = null;

  const live = () => !stopped && target.isHeld();

  const schedule = (delayMs: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void runPulse(), Math.max(0, delayMs));
  };

  /**
   * The first pulse after warming or after the gate reopens: relative to the
   * idle clock, so it lands before the track can count as stale. A track
   * already stale is gone from the SFU, and the claim pushes it again.
   */
  const scheduleFirst = () => {
    if (target.liveness.isStale()) return;
    schedule(STANDBY_KEEPALIVE_FIRST_PULSE_MS - target.liveness.idleMs());
  };

  /** The silence goes back to sleep; the idle clock restarts if media flowed. */
  const endPulse = (current: Pulse) => {
    clearTimeout(current.endTimer);
    current.endTimer = undefined;
    if (pulse === current) pulse = null;
    current.silence.pause();
    if (current.flowing) target.liveness.markIdle();
  };

  async function runPulse(): Promise<void> {
    timer = undefined;
    if (pulse || !live() || !gate.isOpen()) return;
    if (target.liveness.isStale()) return;
    const silence = target.silence();
    if (!silence) return;
    const current: Pulse = {
      silence,
      flowing: false,
      gateClosed: false,
      endTimer: undefined,
    };
    pulse = current;
    const running = await silence.resume();
    // Claimed or disposed meanwhile: the silence is not this timer's to touch.
    if (!live()) return;
    if (current.gateClosed) {
      pulse = null;
      silence.pause();
      return;
    }
    if (!running) {
      // The context would not start: say nothing about the track, so it
      // stays stale-able and a claim pushes it again.
      pulse = null;
      silence.pause();
      schedule(STANDBY_KEEPALIVE_INTERVAL_MS);
      return;
    }
    target.liveness.markFlowing();
    current.flowing = true;
    current.endTimer = setTimeout(() => {
      current.endTimer = undefined;
      if (!live() || pulse !== current) return;
      endPulse(current);
      schedule(STANDBY_KEEPALIVE_INTERVAL_MS);
    }, STANDBY_KEEPALIVE_PULSE_MS);
  }

  const onGateChange = () => {
    if (!live()) return;
    if (gate.isOpen()) {
      if (pulse) pulse.gateClosed = false;
      else if (timer === undefined) scheduleFirst();
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    if (!pulse) return;
    if (pulse.flowing) endPulse(pulse);
    else pulse.gateClosed = true;
  };

  const unsubscribe = gate.subscribe(onGateChange);
  if (gate.isOpen()) scheduleFirst();

  return () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    clearTimeout(timer);
    timer = undefined;
    if (pulse) clearTimeout(pulse.endTimer);
    pulse = null;
  };
}

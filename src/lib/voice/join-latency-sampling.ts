/**
 * Whether a join times its first inbound audio with the short stats poll
 * (`first-rtp-probe`). That poll is main-thread work during the join window,
 * so production runs it for a small random sample of joins only.
 * `localStorage["ralph:voice-latency"] = "on"` forces it on for this browser,
 * which is how `scripts/voice-latency` measures every join.
 */
export const JOIN_LATENCY_SAMPLE_RATE = 0.05;
export const JOIN_LATENCY_STORAGE_KEY = "ralph:voice-latency";

interface JoinLatencySamplingOptions {
  /** Defaults to `localStorage`, when the browser allows it. */
  storage?: Pick<Storage, "getItem"> | null;
  /** Defaults to `Math.random`; returns a number in [0, 1). */
  random?: () => number;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Decided once per join: the flag forces sampling on, else 5% of joins. */
export function shouldSampleJoinLatency(
  options: JoinLatencySamplingOptions = {},
): boolean {
  const storage =
    options.storage === undefined ? safeLocalStorage() : options.storage;
  try {
    if (storage?.getItem(JOIN_LATENCY_STORAGE_KEY) === "on") return true;
  } catch {
    // Blocked storage falls through to the random sample.
  }
  return (options.random ?? Math.random)() < JOIN_LATENCY_SAMPLE_RATE;
}

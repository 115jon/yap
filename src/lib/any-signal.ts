/**
 * `AbortSignal.any`: aborted as soon as any of `signals` is, with its reason.
 * Browsers before Safari 17.4, Chrome 116 and Firefox 124 lack it, and
 * calling it there throws on every request, so this falls back to a
 * controller that listens on each signal. A long-lived one (the account's)
 * would keep a listener per request, so the caller calls `release` once the
 * work settles; the fallback also lets go as soon as one fires.
 */
export type LinkedSignal = {
  signal: AbortSignal;
  /** Stops following the signals; the combined one then never aborts. */
  release: () => void;
};

export function anySignal(signals: AbortSignal[]): LinkedSignal {
  if (typeof AbortSignal.any === "function")
    return { signal: AbortSignal.any(signals), release: () => {} };
  const controller = new AbortController();
  const fired = signals.find((signal) => signal.aborted);
  if (fired) {
    controller.abort(fired.reason);
    return { signal: controller.signal, release: () => {} };
  }
  function release() {
    for (const signal of signals) signal.removeEventListener("abort", onAbort);
  }
  function onAbort(this: AbortSignal) {
    release();
    controller.abort(this.reason);
  }
  for (const signal of signals) signal.addEventListener("abort", onAbort);
  return { signal: controller.signal, release };
}
